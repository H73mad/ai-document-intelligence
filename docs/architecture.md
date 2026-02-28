# Architecture

```mermaid
flowchart LR
  User[Web Client\nReact + Vite] -->|Direct analyze| ML[ML API\nFastAPI]
  User -->|Auth + async jobs| Worker[Worker API\nNode + Express]
  Worker -->|Create/process job| DB[(PostgreSQL)]
  Worker -->|Analyze text/upload| ML
  ML -->|OCR/text extraction| Worker
  Worker -->|Audit events| DB
  Worker -->|Queue/cache hooks| Redis[(Redis)]
```

## Service Responsibilities
- Web (`apps/web`): login/session handling, direct analysis UI, async job tracker, reviewer analytics + audit panel.
- ML API (`services/ml-api`): inference-style endpoints for text and file upload analysis, OCR extraction pipeline.
- Worker (`services/worker`): async orchestration, persistence, auth/RBAC, rate limiting/lockout, audit logs, status checks.

## Data Model Summary
- `users`: account identities, roles, lockout counters.
- `refresh_tokens`: hashed rotating refresh-token records.
- `jobs`: async processing lifecycle for text/file jobs.
- `documents`: persisted completed analysis outputs.
- `audit_logs`: security/administrative event timeline.
