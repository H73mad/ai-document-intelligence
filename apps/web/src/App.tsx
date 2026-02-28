import { ChangeEvent, useEffect, useMemo, useState } from "react";

type AnalysisResult = {
  documentType: string;
  confidence: number;
  extractedFields: Record<string, string>;
  riskFlags: string[];
};

type JobStatus = "queued" | "processing" | "completed" | "failed";

type JobStatusResponse = {
  id: string;
  status: JobStatus;
  inputType?: "text" | "file";
  fileName?: string | null;
  result: AnalysisResult | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

type DocumentRecord = {
  id: string;
  job_id: string;
  document_type: string;
  confidence: number;
  extracted_fields: Record<string, string>;
  risk_flags: string[];
  created_at: string;
  status: JobStatus;
  input_type: "text" | "file";
  file_name: string | null;
};

type AnalyticsSummary = {
  totalJobs: number;
  completedJobs: number;
  failedJobs: number;
  queuedJobs: number;
  processingJobs: number;
  textJobs: number;
  fileJobs: number;
  avgConfidence: number;
  distinctDocumentTypes: number;
  successRate: number;
};

type JobListItem = {
  id: string;
  status: JobStatus;
  input_type: "text" | "file";
  file_name: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

type AuthUser = {
  email: string;
  role: "user" | "reviewer";
  name: string;
};

type AuditLogItem = {
  id: string;
  user_email: string | null;
  user_role: string | null;
  action: string;
  status: "success" | "failure";
  resource_type: string | null;
  resource_id: string | null;
  ip_address: string | null;
  details: Record<string, unknown>;
  created_at: string;
};

type WorkerSystemStatus = {
  status: "ok" | "degraded";
  service: "worker";
  uptimeSeconds: number;
  now: string;
  dependencies: {
    postgres: "up" | "down";
    mlApi: "up" | "down";
  };
  memory: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
  };
};

type MlHealthStatus = {
  status: string;
};

const ML_API_BASE = "http://localhost:8000";
const WORKER_API_BASE = "http://localhost:8080";

export default function App() {
  const [email, setEmail] = useState("reviewer@demo.local");
  const [password, setPassword] = useState("reviewer123");
  const [authLoading, setAuthLoading] = useState(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [jobSubmitting, setJobSubmitting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus | null>(null);
  const [jobInputType, setJobInputType] = useState<"text" | "file" | null>(null);
  const [jobFileName, setJobFileName] = useState<string | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const [jobUpdatedAt, setJobUpdatedAt] = useState<string | null>(null);

  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [recentJobs, setRecentJobs] = useState<JobListItem[]>([]);
  const [loadingDocuments, setLoadingDocuments] = useState(false);
  const [loadingRecentJobs, setLoadingRecentJobs] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [loadingAuditLogs, setLoadingAuditLogs] = useState(false);
  const [auditActionFilter, setAuditActionFilter] = useState("all");
  const [auditStatusFilter, setAuditStatusFilter] = useState<"all" | "success" | "failure">("all");
  const [auditFrom, setAuditFrom] = useState("");
  const [auditTo, setAuditTo] = useState("");
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [historyStatusFilter, setHistoryStatusFilter] = useState<"all" | JobStatus>("all");
  const [historyInputFilter, setHistoryInputFilter] = useState<"all" | "text" | "file">("all");
  const [systemLoading, setSystemLoading] = useState(false);
  const [workerSystemStatus, setWorkerSystemStatus] = useState<WorkerSystemStatus | null>(null);
  const [mlSystemStatus, setMlSystemStatus] = useState<"up" | "down" | "unknown">("unknown");
  const [systemLastCheckedAt, setSystemLastCheckedAt] = useState<string | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isReviewer = authUser?.role === "reviewer";

  const isTerminalJobState = useMemo(() => {
    return jobStatus === "completed" || jobStatus === "failed";
  }, [jobStatus]);

  const filteredDocuments = useMemo(() => {
    return documents.filter((document) => {
      const statusMatches = historyStatusFilter === "all" || document.status === historyStatusFilter;
      const inputMatches = historyInputFilter === "all" || document.input_type === historyInputFilter;
      return statusMatches && inputMatches;
    });
  }, [documents, historyInputFilter, historyStatusFilter]);

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selectedFile = event.target.files?.[0] ?? null;
    setFile(selectedFile);
  }

  function handleTextChange(event: ChangeEvent<HTMLTextAreaElement>) {
    setText(event.target.value);
  }

  function clearSession() {
    setAuthToken(null);
    setRefreshToken(null);
    setAuthUser(null);
    localStorage.removeItem("docintel_access_token");
    localStorage.removeItem("docintel_refresh_token");
  }

  async function refreshSession(currentRefreshToken: string): Promise<boolean> {
    try {
      const response = await fetch(`${WORKER_API_BASE}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: currentRefreshToken })
      });

      if (!response.ok) {
        return false;
      }

      const payload = (await response.json()) as {
        accessToken: string;
        refreshToken: string;
        user: AuthUser;
      };

      setAuthToken(payload.accessToken);
      setRefreshToken(payload.refreshToken);
      setAuthUser(payload.user);
      localStorage.setItem("docintel_access_token", payload.accessToken);
      localStorage.setItem("docintel_refresh_token", payload.refreshToken);
      return true;
    } catch {
      return false;
    }
  }

  async function fetchWorker(path: string, init?: RequestInit, retryOnUnauthorized = true): Promise<Response> {
    const headers = new Headers(init?.headers ?? {});
    if (authToken) {
      headers.set("Authorization", `Bearer ${authToken}`);
    }

    const response = await fetch(`${WORKER_API_BASE}${path}`, {
      ...init,
      headers
    });

    if (response.status === 401 && retryOnUnauthorized && refreshToken) {
      const refreshed = await refreshSession(refreshToken);
      if (refreshed) {
        return fetchWorker(path, init, false);
      }
    }

    if (response.status === 401) {
      clearSession();
    }

    return response;
  }

  async function loginUser() {
    setAuthLoading(true);
    setError(null);

    try {
      const response = await fetch(`${WORKER_API_BASE}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
          retryAfterSeconds?: number;
        };

        if (payload.error === "account locked") {
          const retryAfter = payload.retryAfterSeconds ?? 60;
          throw new Error(`Account locked. Try again in ${retryAfter} seconds.`);
        }

        if (payload.error === "too many requests") {
          const retryAfter = payload.retryAfterSeconds ?? 60;
          throw new Error(`Too many attempts. Try again in ${retryAfter} seconds.`);
        }

        throw new Error(payload.error ?? "Invalid credentials");
      }

      const payload = (await response.json()) as {
        accessToken: string;
        refreshToken: string;
        user: AuthUser;
      };
      setAuthToken(payload.accessToken);
      setRefreshToken(payload.refreshToken);
      setAuthUser(payload.user);
      localStorage.setItem("docintel_access_token", payload.accessToken);
      localStorage.setItem("docintel_refresh_token", payload.refreshToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setAuthLoading(false);
    }
  }

  async function logoutUser() {
    if (refreshToken) {
      await fetch(`${WORKER_API_BASE}/auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken })
      }).catch(() => undefined);
    }

    clearSession();
  }

  async function analyzeDocument() {
    setLoading(true);
    setError(null);
    setResult(null);

    try {
      let response: Response;

      if (file) {
        const formData = new FormData();
        formData.append("file", file);

        response = await fetch(`${ML_API_BASE}/v1/documents/analyze-upload`, {
          method: "POST",
          body: formData
        });
      } else {
        response = await fetch(`${ML_API_BASE}/v1/documents/analyze`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: text })
        });
      }

      if (!response.ok) {
        throw new Error("Analysis failed. Check ML API service.");
      }

      const data = (await response.json()) as AnalysisResult;
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }

  async function fetchDocuments() {
    setLoadingDocuments(true);
    try {
      const response = await fetchWorker("/documents");
      if (!response.ok) {
        throw new Error("Failed to fetch documents");
      }

      const payload = (await response.json()) as { items: DocumentRecord[] };
      setDocuments(payload.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load documents");
    } finally {
      setLoadingDocuments(false);
    }
  }

  async function fetchRecentJobs() {
    setLoadingRecentJobs(true);
    try {
      const response = await fetchWorker("/jobs?limit=20");
      if (!response.ok) {
        throw new Error("Failed to fetch recent jobs");
      }

      const payload = (await response.json()) as { items: JobListItem[] };
      setRecentJobs(payload.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load recent jobs");
    } finally {
      setLoadingRecentJobs(false);
    }
  }

  async function fetchAnalytics() {
    setLoadingAnalytics(true);
    try {
      const response = await fetchWorker("/analytics");
      if (!response.ok) {
        throw new Error("Failed to fetch analytics");
      }

      const payload = (await response.json()) as AnalyticsSummary;
      setAnalytics(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load analytics");
    } finally {
      setLoadingAnalytics(false);
    }
  }

  async function fetchAuditLogs() {
    const params = new URLSearchParams();
    params.set("limit", "50");
    if (auditActionFilter !== "all") {
      params.set("action", auditActionFilter);
    }
    if (auditStatusFilter !== "all") {
      params.set("status", auditStatusFilter);
    }
    if (auditFrom) {
      params.set("from", new Date(auditFrom).toISOString());
    }
    if (auditTo) {
      params.set("to", new Date(auditTo).toISOString());
    }

    setLoadingAuditLogs(true);
    try {
      const response = await fetchWorker(`/audit-logs?${params.toString()}`);
      if (!response.ok) {
        throw new Error("Failed to fetch audit logs");
      }

      const payload = (await response.json()) as { items: AuditLogItem[] };
      setAuditLogs(payload.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load audit logs");
    } finally {
      setLoadingAuditLogs(false);
    }
  }

  async function fetchSystemStatus() {
    setSystemLoading(true);

    try {
      const [workerResponse, mlResponse] = await Promise.all([
        fetch(`${WORKER_API_BASE}/status`),
        fetch(`${ML_API_BASE}/health`)
      ]);

      if (workerResponse.headers.get("content-type")?.includes("application/json")) {
        const workerPayload = (await workerResponse.json()) as WorkerSystemStatus;
        setWorkerSystemStatus(workerPayload);
      } else {
        setWorkerSystemStatus(null);
      }

      if (mlResponse.ok) {
        const mlPayload = (await mlResponse.json()) as MlHealthStatus;
        setMlSystemStatus(mlPayload.status === "ok" ? "up" : "down");
      } else {
        setMlSystemStatus("down");
      }

      setSystemLastCheckedAt(new Date().toISOString());
    } catch {
      setMlSystemStatus("down");
      setWorkerSystemStatus(null);
      setSystemLastCheckedAt(new Date().toISOString());
    } finally {
      setSystemLoading(false);
    }
  }

  async function exportAuditLogsCsv() {
    const params = new URLSearchParams();
    params.set("limit", "500");
    params.set("format", "csv");
    if (auditActionFilter !== "all") {
      params.set("action", auditActionFilter);
    }
    if (auditStatusFilter !== "all") {
      params.set("status", auditStatusFilter);
    }
    if (auditFrom) {
      params.set("from", new Date(auditFrom).toISOString());
    }
    if (auditTo) {
      params.set("to", new Date(auditTo).toISOString());
    }

    try {
      const response = await fetchWorker(`/audit-logs?${params.toString()}`);
      if (!response.ok) {
        throw new Error("Failed to export audit logs");
      }

      const csv = await response.text();
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "audit-logs.csv";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to export audit logs");
    }
  }

  async function fetchJobStatus(activeJobId: string) {
    const response = await fetchWorker(`/jobs/${activeJobId}`);
    if (!response.ok) {
      throw new Error("Failed to fetch job status");
    }

    const payload = (await response.json()) as JobStatusResponse;
    setJobStatus(payload.status);
    setJobInputType(payload.inputType ?? null);
    setJobFileName(payload.fileName ?? null);
    setJobError(payload.error);
    setJobUpdatedAt(payload.updatedAt);

    if (payload.result) {
      setResult(payload.result);
    }

    if (payload.status === "completed" && isReviewer) {
      void Promise.all([fetchDocuments(), fetchRecentJobs(), fetchAnalytics(), fetchAuditLogs()]);
    }
  }

  async function retryJob(existingJobId: string) {
    setRetryingJobId(existingJobId);
    setError(null);

    try {
      const response = await fetchWorker(`/jobs/${existingJobId}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? "Failed to retry job");
      }

      const payload = (await response.json()) as { jobId: string; status: JobStatus };
      setJobId(payload.jobId);
      setJobStatus(payload.status);
      setJobInputType("text");
      setJobFileName(null);
      setJobError(null);
      setJobUpdatedAt(null);
      await fetchJobStatus(payload.jobId);
      await Promise.all([fetchRecentJobs(), fetchAnalytics(), fetchAuditLogs()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to retry job");
    } finally {
      setRetryingJobId(null);
    }
  }

  async function submitAsyncJob() {
    if (!authUser) {
      setError("Please login first to create async jobs.");
      return;
    }

    if (!file && text.trim().length === 0) {
      setError("Please upload a file or enter document text before creating a job.");
      return;
    }

    setJobSubmitting(true);
    setError(null);
    setResult(null);
    setJobError(null);
    setJobId(null);
    setJobStatus(null);
    setJobInputType(null);
    setJobFileName(null);
    setJobUpdatedAt(null);

    try {
      let response: Response;

      if (file) {
        const formData = new FormData();
        formData.append("file", file);
        response = await fetchWorker("/jobs/process-upload", {
          method: "POST",
          body: formData
        });
      } else {
        response = await fetchWorker("/jobs/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: text })
        });
      }

      if (!response.ok) {
        throw new Error("Failed to create async job");
      }

      const payload = (await response.json()) as { jobId: string; status: JobStatus };
      setJobId(payload.jobId);
      setJobStatus(payload.status);
      await fetchJobStatus(payload.jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create job");
    } finally {
      setJobSubmitting(false);
    }
  }

  useEffect(() => {
    void fetchSystemStatus();
  }, []);

  useEffect(() => {
    const savedAccessToken = localStorage.getItem("docintel_access_token");
    const savedRefreshToken = localStorage.getItem("docintel_refresh_token");
    if (!savedAccessToken || !savedRefreshToken) {
      return;
    }

    setAuthToken(savedAccessToken);
    setRefreshToken(savedRefreshToken);

    void (async () => {
      try {
        const response = await fetch(`${WORKER_API_BASE}/auth/me`, {
          headers: { Authorization: `Bearer ${savedAccessToken}` }
        });

        if (!response.ok) {
          const refreshed = await refreshSession(savedRefreshToken);
          if (!refreshed) {
            throw new Error("Session expired");
          }
          return;
        }

        const payload = (await response.json()) as { user: AuthUser };
        setAuthUser(payload.user);
      } catch {
        clearSession();
      }
    })();
  }, []);

  useEffect(() => {
    if (!jobId || !jobStatus || isTerminalJobState || !authUser) {
      return;
    }

    const intervalId = setInterval(() => {
      void fetchJobStatus(jobId);
    }, 2000);

    return () => clearInterval(intervalId);
  }, [authUser, jobId, jobStatus, isTerminalJobState]);

  useEffect(() => {
    if (!authUser || !authToken) {
      return;
    }

    if (isReviewer) {
      void Promise.all([fetchDocuments(), fetchRecentJobs(), fetchAnalytics(), fetchAuditLogs()]);
    }
  }, [authToken, authUser, isReviewer]);

  return (
    <main className="container">
      <h1>AI Document Intelligence Platform</h1>
      <p className="subtitle">Analyze documents, submit async jobs, and track persisted outcomes.</p>

      <section className="card">
        <h2>Purpose</h2>
        <p>
          This project demonstrates a production-style AI document workflow with authentication, async jobs, audit logging,
          and analytics. It is designed to showcase full-stack, backend, and ML-integration skills for hiring portfolios.
        </p>
        <p className="hint">
          Quick demo: upload or paste sample content, click "Analyze Document" for direct analysis, or "Create Async Job"
          for queued processing and tracking.
        </p>
        <p className="hint">Sample file: examples/sample-invoice.txt</p>
      </section>

      <section className="card">
        <div className="header-row">
          <h2>System Status</h2>
          <button type="button" className="secondary" onClick={() => void fetchSystemStatus()} disabled={systemLoading}>
            {systemLoading ? "Checking..." : "Refresh"}
          </button>
        </div>

        <div className="stats-grid">
          <div className="stat-card">
            <p>Worker API</p>
            <strong>
              <span className={`badge ${workerSystemStatus?.status === "ok" ? "success" : "failure"}`}>
                {workerSystemStatus?.status ?? "unknown"}
              </span>
            </strong>
          </div>
          <div className="stat-card">
            <p>PostgreSQL</p>
            <strong>
              <span className={`badge ${workerSystemStatus?.dependencies.postgres === "up" ? "success" : "failure"}`}>
                {workerSystemStatus?.dependencies.postgres ?? "unknown"}
              </span>
            </strong>
          </div>
          <div className="stat-card">
            <p>ML API (Worker Dependency)</p>
            <strong>
              <span className={`badge ${workerSystemStatus?.dependencies.mlApi === "up" ? "success" : "failure"}`}>
                {workerSystemStatus?.dependencies.mlApi ?? "unknown"}
              </span>
            </strong>
          </div>
          <div className="stat-card">
            <p>ML API Health</p>
            <strong>
              <span className={`badge ${mlSystemStatus === "up" ? "success" : "failure"}`}>{mlSystemStatus}</span>
            </strong>
          </div>
        </div>

        {workerSystemStatus && (
          <p className="hint">
            Worker uptime: {Math.floor(workerSystemStatus.uptimeSeconds / 60)}m {workerSystemStatus.uptimeSeconds % 60}s | Heap used: {(
              workerSystemStatus.memory.heapUsed /
              1024 /
              1024
            ).toFixed(1)}
            MB
          </p>
        )}
        {systemLastCheckedAt && <p className="hint">Last checked: {new Date(systemLastCheckedAt).toLocaleString()}</p>}
      </section>

      <section className="card">
        {!authUser ? (
          <>
            <h2>Login</h2>
            <p className="hint">Demo: reviewer@demo.local / reviewer123, user@demo.local / user123</p>
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              value={email}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setEmail(event.target.value)}
            />
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              value={password}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setPassword(event.target.value)}
            />
            <button type="button" onClick={() => void loginUser()} disabled={authLoading}>
              {authLoading ? "Signing in..." : "Sign In"}
            </button>
          </>
        ) : (
          <div className="header-row">
            <p>
              Signed in as <strong>{authUser.name}</strong> ({authUser.role})
            </p>
            <button type="button" className="secondary" onClick={logoutUser}>
              Logout
            </button>
          </div>
        )}
      </section>

      <section className="card">
        <label htmlFor="doc-file">Upload File (txt, pdf, png, jpg)</label>
        <input
          id="doc-file"
          type="file"
          accept=".txt,.pdf,.png,.jpg,.jpeg,.webp,.bmp,.tiff"
          onChange={handleFileChange}
        />

        <p className="hint">If a file is uploaded, file analysis is used. Otherwise text analysis runs.</p>

        <label htmlFor="doc-input">Document Content</label>
        <textarea
          id="doc-input"
          value={text}
          onChange={handleTextChange}
          placeholder="Paste invoice, contract, or form text here..."
          rows={10}
        />

        <button onClick={analyzeDocument} disabled={loading || (!file && text.trim().length === 0)}>
          {loading ? "Analyzing..." : "Analyze Document"}
        </button>

        <button
          className="secondary"
          onClick={submitAsyncJob}
          disabled={jobSubmitting || !authUser || (!file && text.trim().length === 0)}
        >
          {jobSubmitting ? "Creating Job..." : "Create Async Job"}
        </button>
      </section>

      {error && <p className="error">{error}</p>}

      <section className="card">
        <h2>Job Tracker</h2>
        {jobId ? (
          <>
            <p>
              <strong>Job ID:</strong> {jobId}
            </p>
            <p>
              <strong>Input:</strong> {jobInputType === "file" ? `File (${jobFileName ?? "unknown"})` : "Text"}
            </p>
            <p>
              <strong>Status:</strong> <span className={`badge ${jobStatus}`}>{jobStatus}</span>
            </p>
            {jobUpdatedAt && (
              <p>
                <strong>Last Update:</strong> {new Date(jobUpdatedAt).toLocaleString()}
              </p>
            )}
            {jobError && <p className="error">{jobError}</p>}
          </>
        ) : (
          <p>No active job yet. Submit text or file with "Create Async Job".</p>
        )}
      </section>

      {result && (
        <section className="card">
          <h2>Analysis Result</h2>
          <p>
            <strong>Document Type:</strong> {result.documentType}
          </p>
          <p>
            <strong>Confidence:</strong> {(result.confidence * 100).toFixed(1)}%
          </p>

          <h3>Extracted Fields</h3>
          <ul>
            {Object.entries(result.extractedFields).map(([key, value]) => (
              <li key={key}>
                <strong>{key}:</strong> {value}
              </li>
            ))}
          </ul>

          <h3>Risk Flags</h3>
          {result.riskFlags.length > 0 ? (
            <ul>
              {result.riskFlags.map((flag: string) => (
                <li key={flag}>{flag}</li>
              ))}
            </ul>
          ) : (
            <p>No risk flags detected.</p>
          )}
        </section>
      )}

      {isReviewer && (
        <>
          <section className="card">
            <div className="header-row">
              <h2>Analytics</h2>
              <button type="button" className="secondary" onClick={() => void fetchAnalytics()}>
                Refresh
              </button>
            </div>

            {loadingAnalytics || !analytics ? (
              <p>Loading analytics...</p>
            ) : (
              <div className="stats-grid">
                <div className="stat-card">
                  <p>Total Jobs</p>
                  <strong>{analytics.totalJobs}</strong>
                </div>
                <div className="stat-card">
                  <p>Success Rate</p>
                  <strong>{(analytics.successRate * 100).toFixed(1)}%</strong>
                </div>
                <div className="stat-card">
                  <p>Avg Confidence</p>
                  <strong>{(analytics.avgConfidence * 100).toFixed(1)}%</strong>
                </div>
                <div className="stat-card">
                  <p>Distinct Doc Types</p>
                  <strong>{analytics.distinctDocumentTypes}</strong>
                </div>
                <div className="stat-card">
                  <p>Text Jobs</p>
                  <strong>{analytics.textJobs}</strong>
                </div>
                <div className="stat-card">
                  <p>File Jobs</p>
                  <strong>{analytics.fileJobs}</strong>
                </div>
              </div>
            )}
          </section>

          <section className="card">
            <div className="header-row">
              <h2>Recent Jobs</h2>
              <button type="button" className="secondary" onClick={() => void fetchRecentJobs()}>
                Refresh
              </button>
            </div>

            {loadingRecentJobs ? (
              <p>Loading recent jobs...</p>
            ) : recentJobs.length === 0 ? (
              <p>No jobs yet.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Input</th>
                    <th>Status</th>
                    <th>Error</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {recentJobs.map((job) => (
                    <tr key={job.id}>
                      <td>{new Date(job.created_at).toLocaleString()}</td>
                      <td>{job.input_type === "file" ? `File (${job.file_name ?? "unknown"})` : "Text"}</td>
                      <td>
                        <span className={`badge ${job.status}`}>{job.status}</span>
                      </td>
                      <td>{job.error ?? "-"}</td>
                      <td>
                        <button
                          type="button"
                          className="secondary"
                          disabled={job.status !== "failed" || job.input_type !== "text" || retryingJobId === job.id}
                          onClick={() => void retryJob(job.id)}
                        >
                          {retryingJobId === job.id ? "Retrying..." : "Retry"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="card">
            <div className="header-row">
              <h2>Persisted Documents</h2>
              <button type="button" className="secondary" onClick={() => void fetchDocuments()}>
                Refresh
              </button>
            </div>
            <div className="filters">
              <label>
                Status
                <select
                  value={historyStatusFilter}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                    setHistoryStatusFilter(event.target.value as "all" | JobStatus)
                  }
                >
                  <option value="all">All</option>
                  <option value="queued">Queued</option>
                  <option value="processing">Processing</option>
                  <option value="completed">Completed</option>
                  <option value="failed">Failed</option>
                </select>
              </label>

              <label>
                Input
                <select
                  value={historyInputFilter}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                    setHistoryInputFilter(event.target.value as "all" | "text" | "file")
                  }
                >
                  <option value="all">All</option>
                  <option value="text">Text</option>
                  <option value="file">File</option>
                </select>
              </label>

              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setHistoryStatusFilter("all");
                  setHistoryInputFilter("all");
                }}
              >
                Reset Filters
              </button>
            </div>

            {loadingDocuments ? (
              <p>Loading documents...</p>
            ) : filteredDocuments.length === 0 ? (
              <p>No documents stored yet.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Input</th>
                    <th>Status</th>
                    <th>Type</th>
                    <th>Confidence</th>
                    <th>Risk Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDocuments.map((document) => (
                    <tr key={document.id}>
                      <td>{new Date(document.created_at).toLocaleString()}</td>
                      <td>{document.input_type === "file" ? `File (${document.file_name ?? "unknown"})` : "Text"}</td>
                      <td>
                        <span className={`badge ${document.status}`}>{document.status}</span>
                      </td>
                      <td>{document.document_type}</td>
                      <td>{(document.confidence * 100).toFixed(1)}%</td>
                      <td>{document.risk_flags.length > 0 ? document.risk_flags.join(", ") : "None"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="card">
            <div className="header-row">
              <h2>Audit Logs</h2>
              <div>
                <button type="button" className="secondary" onClick={() => void fetchAuditLogs()}>
                  Refresh
                </button>
                <button type="button" className="secondary" onClick={() => void exportAuditLogsCsv()}>
                  Export CSV
                </button>
              </div>
            </div>

            <div className="filters">
              <label>
                Action
                <input
                  type="text"
                  placeholder="all or e.g. auth.login"
                  value={auditActionFilter === "all" ? "" : auditActionFilter}
                  onChange={(event: ChangeEvent<HTMLInputElement>) =>
                    setAuditActionFilter(event.target.value.trim().length === 0 ? "all" : event.target.value.trim())
                  }
                />
              </label>

              <label>
                Status
                <select
                  value={auditStatusFilter}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                    setAuditStatusFilter(event.target.value as "all" | "success" | "failure")
                  }
                >
                  <option value="all">All</option>
                  <option value="success">Success</option>
                  <option value="failure">Failure</option>
                </select>
              </label>

              <label>
                From
                <input
                  type="datetime-local"
                  value={auditFrom}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => setAuditFrom(event.target.value)}
                />
              </label>

              <label>
                To
                <input
                  type="datetime-local"
                  value={auditTo}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => setAuditTo(event.target.value)}
                />
              </label>

              <button type="button" className="secondary" onClick={() => void fetchAuditLogs()}>
                Apply Filters
              </button>

              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setAuditActionFilter("all");
                  setAuditStatusFilter("all");
                  setAuditFrom("");
                  setAuditTo("");
                }}
              >
                Reset Filters
              </button>
            </div>

            {loadingAuditLogs ? (
              <p>Loading audit logs...</p>
            ) : auditLogs.length === 0 ? (
              <p>No audit events recorded yet.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>User</th>
                    <th>Action</th>
                    <th>Status</th>
                    <th>Resource</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((event) => (
                    <tr key={event.id}>
                      <td>{new Date(event.created_at).toLocaleString()}</td>
                      <td>{event.user_email ?? "anonymous"}</td>
                      <td>{event.action}</td>
                      <td>
                        <span className={`badge ${event.status}`}>{event.status}</span>
                      </td>
                      <td>
                        {event.resource_type ?? "-"}
                        {event.resource_id ? ` (${event.resource_id})` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </main>
  );
}
