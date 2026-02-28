import { randomUUID } from "node:crypto";

import { Request } from "express";

import { pool } from "./db.js";

type AuditStatus = "success" | "failure";

type AuditEventInput = {
  req?: Request;
  ipAddress?: string | null;
  userAgent?: string | null;
  userId?: string | null;
  userEmail?: string | null;
  userRole?: string | null;
  action: string;
  status: AuditStatus;
  resourceType?: string | null;
  resourceId?: string | null;
  details?: Record<string, unknown> | null;
};

export async function logAuditEvent(input: AuditEventInput): Promise<void> {
  const ipAddress = input.ipAddress ?? input.req?.ip ?? null;
  const userAgent = input.userAgent ?? input.req?.headers["user-agent"] ?? null;

  await pool.query(
    `
      INSERT INTO audit_logs (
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
        details
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
    `,
    [
      randomUUID(),
      input.userId ?? null,
      input.userEmail ?? null,
      input.userRole ?? null,
      input.action,
      input.status,
      input.resourceType ?? null,
      input.resourceId ?? null,
      ipAddress,
      userAgent,
      JSON.stringify(input.details ?? {})
    ]
  );
}
