import express, { NextFunction, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import cors from "cors";
import multer from "multer";

import { logAuditEvent } from "./audit.js";
import { initializeAuthData, login, refreshAccessToken, requireAuth, requireRole, revokeRefreshToken } from "./auth.js";
import { initializeDatabase, pool } from "./db.js";
import { AnalysisResult, CreateJobRequest, JobRecord } from "./types.js";

const app = express();
app.use(express.json());
app.use(
  cors({
    origin: "http://localhost:5173",
    credentials: true
  })
);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

const port = Number(process.env.WORKER_PORT ?? 8080);
const mlApiBase = process.env.ML_API_URL ?? "http://localhost:8000";
const authRateLimitWindowMs = Number(process.env.AUTH_RATE_LIMIT_WINDOW_MS ?? 60000);
const authRateLimitMaxRequests = Number(process.env.AUTH_RATE_LIMIT_MAX ?? 20);

type RateLimitEntry = {
  count: number;
  resetAt: number;
};

type DependencyStatus = "up" | "down";

type ServiceStatusPayload = {
  status: "ok" | "degraded";
  service: "worker";
  uptimeSeconds: number;
  now: string;
  dependencies: {
    postgres: DependencyStatus;
    mlApi: DependencyStatus;
  };
  memory: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
  };
};

const authRateLimitStore = new Map<string, RateLimitEntry>();

const serverStartedAt = Date.now();

function getRequestId(req: Request): string {
  const existingHeader = req.header("x-request-id");
  if (existingHeader && existingHeader.trim().length > 0) {
    return existingHeader.trim();
  }

  return randomUUID();
}

function logRequestLifecycle(req: Request, res: Response, startedAtMs: number): void {
  const durationMs = Date.now() - startedAtMs;
  const payload = {
    event: "http.request",
    requestId: res.getHeader("x-request-id"),
    method: req.method,
    path: req.originalUrl,
    statusCode: res.statusCode,
    durationMs,
    ip: req.ip,
    userId: req.user?.id ?? null,
    role: req.user?.role ?? null
  };

  console.log(JSON.stringify(payload));
}

async function checkDatabaseStatus(): Promise<DependencyStatus> {
  try {
    await pool.query("SELECT 1");
    return "up";
  } catch {
    return "down";
  }
}

async function checkMlApiStatus(): Promise<DependencyStatus> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);

  try {
    const response = await fetch(`${mlApiBase}/health`, {
      method: "GET",
      signal: controller.signal
    });

    return response.ok ? "up" : "down";
  } catch {
    return "down";
  } finally {
    clearTimeout(timeout);
  }
}

app.use((req: Request, res: Response, next: NextFunction) => {
  const requestId = getRequestId(req);
  const startedAtMs = Date.now();

  res.setHeader("x-request-id", requestId);

  res.on("finish", () => {
    logRequestLifecycle(req, res, startedAtMs);
  });

  next();
});

function trackAudit(event: Parameters<typeof logAuditEvent>[0]): void {
  void logAuditEvent(event).catch(() => undefined);
}

function toAuditDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed;
}

function csvEscape(value: unknown): string {
  const text = String(value ?? "").replace(/"/g, '""');
  return `"${text}"`;
}

function authRateLimiter(req: Request, res: Response, next: () => void): void {
  const key = req.ip || "unknown";
  const now = Date.now();
  const existing = authRateLimitStore.get(key);

  if (!existing || now > existing.resetAt) {
    authRateLimitStore.set(key, { count: 1, resetAt: now + authRateLimitWindowMs });
    next();
    return;
  }

  if (existing.count >= authRateLimitMaxRequests) {
    const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    trackAudit({
      req,
      action: "auth.rate_limit",
      status: "failure",
      resourceType: "auth",
      details: { retryAfterSeconds: retryAfter }
    });
    res.setHeader("Retry-After", String(retryAfter));
    res.status(429).json({ error: "too many requests", retryAfterSeconds: retryAfter });
    return;
  }

  existing.count += 1;
  authRateLimitStore.set(key, existing);
  next();
}

async function processJob(jobId: string, content: string): Promise<void> {
  await pool.query(
    `
      UPDATE jobs
      SET status = 'processing', updated_at = NOW()
      WHERE id = $1
    `,
    [jobId]
  );

  try {
    const response = await fetch(`${mlApiBase}/v1/documents/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content })
    });

    if (!response.ok) {
      throw new Error(`ml-api call failed with status ${response.status}`);
    }

    const result = (await response.json()) as AnalysisResult;

    await pool.query(
      `
        UPDATE jobs
        SET status = 'completed', result = $2::jsonb, updated_at = NOW()
        WHERE id = $1
      `,
      [jobId, JSON.stringify(result)]
    );

    const documentId = randomUUID();
    await pool.query(
      `
        INSERT INTO documents (id, job_id, document_type, confidence, extracted_fields, risk_flags)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
      `,
      [
        documentId,
        jobId,
        result.documentType,
        result.confidence,
        JSON.stringify(result.extractedFields),
        JSON.stringify(result.riskFlags)
      ]
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "worker failed to process job";

    await pool.query(
      `
        UPDATE jobs
        SET status = 'failed', error = $2, updated_at = NOW()
        WHERE id = $1
      `,
      [jobId, message]
    );
  }
}

async function processUploadJob(
  jobId: string,
  fileBuffer: Buffer,
  fileName: string,
  mimetype: string
): Promise<void> {
  await pool.query(
    `
      UPDATE jobs
      SET status = 'processing', updated_at = NOW()
      WHERE id = $1
    `,
    [jobId]
  );

  try {
    const formData = new FormData();
    const blob = new Blob([new Uint8Array(fileBuffer)], {
      type: mimetype || "application/octet-stream"
    });
    formData.append("file", blob, fileName);

    const response = await fetch(`${mlApiBase}/v1/documents/analyze-upload`, {
      method: "POST",
      body: formData
    });

    if (!response.ok) {
      throw new Error(`ml-api upload call failed with status ${response.status}`);
    }

    const result = (await response.json()) as AnalysisResult;

    await pool.query(
      `
        UPDATE jobs
        SET status = 'completed', result = $2::jsonb, updated_at = NOW()
        WHERE id = $1
      `,
      [jobId, JSON.stringify(result)]
    );

    const documentId = randomUUID();
    await pool.query(
      `
        INSERT INTO documents (id, job_id, document_type, confidence, extracted_fields, risk_flags)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
      `,
      [
        documentId,
        jobId,
        result.documentType,
        result.confidence,
        JSON.stringify(result.extractedFields),
        JSON.stringify(result.riskFlags)
      ]
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "worker failed to process uploaded file";

    await pool.query(
      `
        UPDATE jobs
        SET status = 'failed', error = $2, updated_at = NOW()
        WHERE id = $1
      `,
      [jobId, message]
    );
  }
}

app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", service: "worker" });
});

app.get("/status", async (_req: Request, res: Response) => {
  const [postgresStatus, mlApiStatus] = await Promise.all([checkDatabaseStatus(), checkMlApiStatus()]);
  const isHealthy = postgresStatus === "up" && mlApiStatus === "up";
  const memoryUsage = process.memoryUsage();

  const payload: ServiceStatusPayload = {
    status: isHealthy ? "ok" : "degraded",
    service: "worker",
    uptimeSeconds: Math.floor((Date.now() - serverStartedAt) / 1000),
    now: new Date().toISOString(),
    dependencies: {
      postgres: postgresStatus,
      mlApi: mlApiStatus
    },
    memory: {
      rss: memoryUsage.rss,
      heapUsed: memoryUsage.heapUsed,
      heapTotal: memoryUsage.heapTotal
    }
  };

  res.status(isHealthy ? 200 : 503).json(payload);
});

app.post("/auth/login", authRateLimiter, async (req: Request, res: Response) => {
  const { email, password } = req.body as { email?: string; password?: string };

  if (!email || !password) {
    trackAudit({
      req,
      action: "auth.login",
      status: "failure",
      resourceType: "auth",
      details: { reason: "missing_credentials" }
    });
    res.status(400).json({ error: "email and password are required" });
    return;
  }

  try {
    const authResult = await login(email, password);
    if (!authResult.success) {
      if (authResult.failure.error === "account_locked") {
        trackAudit({
          req,
          userEmail: email,
          action: "auth.login",
          status: "failure",
          resourceType: "auth",
          details: {
            reason: "account_locked",
            retryAfterSeconds: authResult.failure.retryAfterSeconds ?? 60
          }
        });
        if (authResult.failure.retryAfterSeconds) {
          res.setHeader("Retry-After", String(authResult.failure.retryAfterSeconds));
        }
        res.status(423).json({
          error: "account locked",
          retryAfterSeconds: authResult.failure.retryAfterSeconds ?? 60
        });
        return;
      }

      trackAudit({
        req,
        userEmail: email,
        action: "auth.login",
        status: "failure",
        resourceType: "auth",
        details: { reason: "invalid_credentials" }
      });

      res.status(401).json({ error: "invalid credentials" });
      return;
    }

    trackAudit({
      req,
      userId: authResult.data.user.id,
      userEmail: authResult.data.user.email,
      userRole: authResult.data.user.role,
      action: "auth.login",
      status: "success",
      resourceType: "auth"
    });

    res.json(authResult.data);
  } catch {
    trackAudit({
      req,
      userEmail: email,
      action: "auth.login",
      status: "failure",
      resourceType: "auth",
      details: { reason: "server_error" }
    });
    res.status(500).json({ error: "failed to login" });
  }
});

app.post("/auth/refresh", authRateLimiter, async (req: Request, res: Response) => {
  const { refreshToken } = req.body as { refreshToken?: string };

  if (!refreshToken) {
    trackAudit({
      req,
      action: "auth.refresh",
      status: "failure",
      resourceType: "auth",
      details: { reason: "missing_refresh_token" }
    });
    res.status(400).json({ error: "refreshToken is required" });
    return;
  }

  try {
    const refreshed = await refreshAccessToken(refreshToken);
    if (!refreshed) {
      trackAudit({
        req,
        action: "auth.refresh",
        status: "failure",
        resourceType: "auth",
        details: { reason: "invalid_refresh_token" }
      });
      res.status(401).json({ error: "invalid refresh token" });
      return;
    }

    trackAudit({
      req,
      userId: refreshed.user.id,
      userEmail: refreshed.user.email,
      userRole: refreshed.user.role,
      action: "auth.refresh",
      status: "success",
      resourceType: "auth"
    });

    res.json(refreshed);
  } catch {
    trackAudit({
      req,
      action: "auth.refresh",
      status: "failure",
      resourceType: "auth",
      details: { reason: "server_error" }
    });
    res.status(500).json({ error: "failed to refresh token" });
  }
});

app.post("/auth/logout", authRateLimiter, async (req: Request, res: Response) => {
  const { refreshToken } = req.body as { refreshToken?: string };

  if (!refreshToken) {
    trackAudit({
      req,
      action: "auth.logout",
      status: "failure",
      resourceType: "auth",
      details: { reason: "missing_refresh_token" }
    });
    res.status(400).json({ error: "refreshToken is required" });
    return;
  }

  try {
    await revokeRefreshToken(refreshToken);
    trackAudit({
      req,
      action: "auth.logout",
      status: "success",
      resourceType: "auth"
    });
    res.json({ status: "ok" });
  } catch {
    trackAudit({
      req,
      action: "auth.logout",
      status: "failure",
      resourceType: "auth",
      details: { reason: "server_error" }
    });
    res.status(500).json({ error: "failed to logout" });
  }
});

app.get("/auth/me", requireAuth, (req: Request, res: Response) => {
  res.json({ user: req.user });
});

app.post("/jobs/process", requireAuth, async (req: Request, res: Response) => {
  const { content } = req.body as CreateJobRequest;

  if (!content || content.trim().length === 0) {
    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "job.create_text",
      status: "failure",
      resourceType: "job",
      details: { reason: "missing_content" }
    });
    res.status(400).json({ error: "content is required" });
    return;
  }

  const jobId = randomUUID();

  try {
    await pool.query(
      `
        INSERT INTO jobs (id, user_id, status, input_content, input_type, file_name)
        VALUES ($1, $2, 'queued', $3, 'text', NULL)
      `,
      [jobId, req.user?.id ?? null, content]
    );

    void processJob(jobId, content);

    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "job.create_text",
      status: "success",
      resourceType: "job",
      resourceId: jobId,
      details: { contentLength: content.length }
    });

    res.status(202).json({
      jobId,
      status: "queued",
      message: "Job accepted. Poll GET /jobs/:jobId for status."
    });
  } catch {
    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "job.create_text",
      status: "failure",
      resourceType: "job",
      details: { reason: "server_error" }
    });
    res.status(500).json({ error: "worker failed to create job" });
  }
});

app.post("/jobs/process-upload", requireAuth, upload.single("file"), async (req: Request, res: Response) => {
  const uploadedFile = req.file;

  if (!uploadedFile) {
    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "job.create_upload",
      status: "failure",
      resourceType: "job",
      details: { reason: "missing_file" }
    });
    res.status(400).json({ error: "file is required" });
    return;
  }

  const jobId = randomUUID();

  try {
    await pool.query(
      `
        INSERT INTO jobs (id, user_id, status, input_content, input_type, file_name)
        VALUES ($1, $2, 'queued', $3, 'file', $4)
      `,
      [jobId, req.user?.id ?? null, `[uploaded file] ${uploadedFile.originalname}`, uploadedFile.originalname]
    );

    void processUploadJob(jobId, uploadedFile.buffer, uploadedFile.originalname, uploadedFile.mimetype);

    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "job.create_upload",
      status: "success",
      resourceType: "job",
      resourceId: jobId,
      details: { fileName: uploadedFile.originalname, mimeType: uploadedFile.mimetype }
    });

    res.status(202).json({
      jobId,
      status: "queued",
      message: "Upload job accepted. Poll GET /jobs/:jobId for status."
    });
  } catch {
    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "job.create_upload",
      status: "failure",
      resourceType: "job",
      details: { reason: "server_error" }
    });
    res.status(500).json({ error: "worker failed to create upload job" });
  }
});

app.get("/jobs/:jobId", requireAuth, async (req: Request, res: Response) => {
  const { jobId } = req.params;

  try {
    const result = await pool.query<JobRecord>(
      `
        SELECT id, user_id, status, input_content, input_type, file_name, result, error, created_at, updated_at
        FROM jobs
        WHERE id = $1
      `,
      [jobId]
    );

    if (result.rowCount === 0) {
      res.status(404).json({ error: "job not found" });
      return;
    }

    const row = result.rows[0];
    const requester = req.user;
    if (!requester) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }

    if (requester.role !== "reviewer" && row.user_id !== requester.id) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    res.json({
      id: row.id,
      status: row.status,
      inputType: row.input_type,
      fileName: row.file_name,
      result: row.result,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    });
  } catch {
    res.status(500).json({ error: "failed to fetch job" });
  }
});

app.get("/jobs", requireAuth, requireRole(["reviewer"]), async (req: Request, res: Response) => {
  const rawLimit = Number(req.query.limit ?? 25);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 25;

  try {
    const result = await pool.query(
      `
        SELECT id, status, input_type, file_name, error, created_at, updated_at
        FROM jobs
        ORDER BY created_at DESC
        LIMIT $1
      `,
      [limit]
    );

    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "admin.read_jobs",
      status: "success",
      resourceType: "job",
      details: { limit }
    });

    res.json({ items: result.rows });
  } catch {
    res.status(500).json({ error: "failed to fetch jobs" });
  }
});

app.post("/jobs/:jobId/retry", requireAuth, requireRole(["reviewer"]), async (req: Request, res: Response) => {
  const rawJobId = req.params.jobId;
  const jobId = Array.isArray(rawJobId) ? rawJobId[0] : rawJobId;

  try {
    const existing = await pool.query<JobRecord>(
      `
        SELECT id, user_id, status, input_content, input_type, file_name, result, error, created_at, updated_at
        FROM jobs
        WHERE id = $1
      `,
      [jobId]
    );

    if (existing.rowCount === 0) {
      res.status(404).json({ error: "job not found" });
      return;
    }

    const job = existing.rows[0];

    if (job.input_type !== "text") {
      res.status(400).json({ error: "retry is currently supported for text jobs only" });
      return;
    }

    const retriedJobId = randomUUID();
    await pool.query(
      `
        INSERT INTO jobs (id, user_id, status, input_content, input_type, file_name)
        VALUES ($1, $2, 'queued', $3, 'text', NULL)
      `,
      [retriedJobId, job.user_id, job.input_content]
    );

    void processJob(retriedJobId, job.input_content);

    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "job.retry",
      status: "success",
      resourceType: "job",
      resourceId: retriedJobId,
      details: { sourceJobId: jobId }
    });

    res.status(202).json({
      jobId: retriedJobId,
      status: "queued",
      message: "Retry job accepted. Poll GET /jobs/:jobId for status."
    });
  } catch {
    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "job.retry",
      status: "failure",
      resourceType: "job",
      resourceId: jobId,
      details: { reason: "server_error" }
    });
    res.status(500).json({ error: "failed to retry job" });
  }
});

app.get("/documents", requireAuth, requireRole(["reviewer"]), async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(
      `
        SELECT
          d.id,
          d.job_id,
          d.document_type,
          d.confidence,
          d.extracted_fields,
          d.risk_flags,
          d.created_at,
          j.status,
          j.input_type,
          j.file_name
        FROM documents d
        INNER JOIN jobs j ON j.id = d.job_id
        ORDER BY d.created_at DESC
        LIMIT 50
      `
    );

    trackAudit({
      userId: _req.user?.id,
      userEmail: _req.user?.email,
      userRole: _req.user?.role,
      req: _req,
      action: "admin.read_documents",
      status: "success",
      resourceType: "document"
    });

    res.json({ items: result.rows });
  } catch {
    res.status(500).json({ error: "failed to fetch documents" });
  }
});

app.get("/analytics", requireAuth, requireRole(["reviewer"]), async (_req: Request, res: Response) => {
  try {
    const [jobsSummary, docsSummary] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)::INT AS total_jobs,
          COUNT(*) FILTER (WHERE status = 'completed')::INT AS completed_jobs,
          COUNT(*) FILTER (WHERE status = 'failed')::INT AS failed_jobs,
          COUNT(*) FILTER (WHERE status = 'queued')::INT AS queued_jobs,
          COUNT(*) FILTER (WHERE status = 'processing')::INT AS processing_jobs,
          COUNT(*) FILTER (WHERE input_type = 'text')::INT AS text_jobs,
          COUNT(*) FILTER (WHERE input_type = 'file')::INT AS file_jobs
        FROM jobs
      `),
      pool.query(`
        SELECT
          COALESCE(AVG(confidence), 0)::FLOAT AS avg_confidence,
          COUNT(DISTINCT document_type)::INT AS distinct_doc_types
        FROM documents
      `)
    ]);

    const jobsRow = jobsSummary.rows[0];
    const docsRow = docsSummary.rows[0];
    const totalJobs = Number(jobsRow.total_jobs ?? 0);
    const completedJobs = Number(jobsRow.completed_jobs ?? 0);
    const successRate = totalJobs > 0 ? completedJobs / totalJobs : 0;

    res.json({
      totalJobs,
      completedJobs,
      failedJobs: Number(jobsRow.failed_jobs ?? 0),
      queuedJobs: Number(jobsRow.queued_jobs ?? 0),
      processingJobs: Number(jobsRow.processing_jobs ?? 0),
      textJobs: Number(jobsRow.text_jobs ?? 0),
      fileJobs: Number(jobsRow.file_jobs ?? 0),
      avgConfidence: Number(docsRow.avg_confidence ?? 0),
      distinctDocumentTypes: Number(docsRow.distinct_doc_types ?? 0),
      successRate
    });

    trackAudit({
      userId: _req.user?.id,
      userEmail: _req.user?.email,
      userRole: _req.user?.role,
      req: _req,
      action: "admin.read_analytics",
      status: "success",
      resourceType: "analytics"
    });
  } catch {
    res.status(500).json({ error: "failed to fetch analytics" });
  }
});

app.get("/audit-logs", requireAuth, requireRole(["reviewer"]), async (req: Request, res: Response) => {
  const rawLimit = Number(req.query.limit ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 100;
  const action = typeof req.query.action === "string" ? req.query.action : null;
  const status = req.query.status === "success" || req.query.status === "failure" ? req.query.status : null;
  const fromDate = toAuditDate(req.query.from);
  const toDate = toAuditDate(req.query.to);
  const format = req.query.format === "csv" ? "csv" : "json";

  if ((req.query.from && !fromDate) || (req.query.to && !toDate)) {
    res.status(400).json({ error: "invalid from/to date format" });
    return;
  }

  try {
    const result = await pool.query(
      `
        SELECT
          id,
          user_id,
          user_email,
          user_role,
          action,
          status,
          resource_type,
          resource_id,
          ip_address,
          user_agent,
          details,
          created_at
        FROM audit_logs
        WHERE ($1::text IS NULL OR action = $1)
          AND ($2::text IS NULL OR status = $2)
          AND ($3::timestamptz IS NULL OR created_at >= $3)
          AND ($4::timestamptz IS NULL OR created_at <= $4)
        ORDER BY created_at DESC
        LIMIT $5
      `,
      [action, status, fromDate?.toISOString() ?? null, toDate?.toISOString() ?? null, limit]
    );

    trackAudit({
      req,
      userId: req.user?.id,
      userEmail: req.user?.email,
      userRole: req.user?.role,
      action: "admin.read_audit_logs",
      status: "success",
      resourceType: "audit_log",
      details: {
        limit,
        actionFilter: action,
        statusFilter: status,
        from: fromDate?.toISOString() ?? null,
        to: toDate?.toISOString() ?? null,
        format
      }
    });

    if (format === "csv") {
      const headers = ["created_at", "user_email", "user_role", "action", "status", "resource_type", "resource_id", "ip_address", "details"];
      const lines = [headers.join(",")];

      for (const row of result.rows) {
        lines.push(
          [
            csvEscape(row.created_at),
            csvEscape(row.user_email),
            csvEscape(row.user_role),
            csvEscape(row.action),
            csvEscape(row.status),
            csvEscape(row.resource_type),
            csvEscape(row.resource_id),
            csvEscape(row.ip_address),
            csvEscape(JSON.stringify(row.details ?? {}))
          ].join(",")
        );
      }

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", "attachment; filename=audit-logs.csv");
      res.send(lines.join("\n"));
      return;
    }

    res.json({ items: result.rows });
  } catch {
    res.status(500).json({ error: "failed to fetch audit logs" });
  }
});

initializeDatabase()
  .then(async () => {
    await initializeAuthData();
    app.listen(port, () => {
      console.log(`worker listening on ${port}`);
    });
  })
  .catch((error) => {
    console.error("failed to initialize database", error);
    process.exit(1);
  });
