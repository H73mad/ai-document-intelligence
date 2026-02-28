# AI Document Intelligence Platform

Production-style ML web project for CV/portfolio:
- Web app for document upload, async job polling, and persisted document history
- FastAPI ML service for OCR/classification/extraction endpoints
- Worker service for async document processing
- Docker Compose for local multi-service orchestration

## Purpose
This platform demonstrates how to build a real-world AI document workflow with:
- secure auth and role-based access,
- async processing and job tracking,
- audit logging and analytics,
- OCR-enabled file understanding.

It is intended as a hiring-ready portfolio project that showcases end-to-end engineering skills.

## Tech Stack
- Frontend: React + TypeScript + Vite
- ML/API: Python + FastAPI + Pydantic
- Worker: Node.js + TypeScript
- Infra: Docker Compose, PostgreSQL, Redis

## Quick Start
1. Copy environment config:
   - `cp .env.example .env` (PowerShell: `Copy-Item .env.example .env`)
2. Run with Docker:
   - `docker compose up --build`
   - production-style profile: `docker compose -f docker-compose.prod.yml up --build -d`
3. Open services:
   - Web: `http://localhost:5173`
   - ML API docs: `http://localhost:8000/docs`
   - Worker health: `http://localhost:8080/health`
   - Worker status: `http://localhost:8080/status`

## Example File to Run
- Sample input file: `examples/sample-invoice.txt`
- In the web app, upload this file in the "Upload File" field and run:
   - `Analyze Document` for direct analysis, or
   - `Create Async Job` for queue + tracker flow.

## Demo Script
- Quick end-to-end smoke flow (health, login, async job, polling, analytics):
   - PowerShell: `./scripts/demo-run.ps1`
   - Optional params: `./scripts/demo-run.ps1 -WorkerBase http://localhost:8080 -MlApiBase http://localhost:8000`

## Current Endpoints
### ML API
- `GET /health`
- `POST /v1/documents/analyze` (MVP mock analysis)
- `POST /v1/documents/analyze-upload` (file upload + OCR/text extraction)

### Worker
- `GET /health`
- `GET /status` (service/dependency status, uptime, memory)
- `POST /auth/login` (JWT login)
- `POST /auth/refresh` (rotate refresh token + issue new access token)
- `POST /auth/logout` (revoke refresh token)
- `GET /auth/me` (current authenticated user)
- `POST /jobs/process` (creates async analysis job, returns `jobId`)
- `POST /jobs/process-upload` (creates async file analysis job, returns `jobId`)
- `GET /jobs/:jobId` (poll job status and result)
- `GET /jobs?limit=20` (reviewer only: recent jobs for dashboard)
- `POST /jobs/:jobId/retry` (reviewer only: requeue failed text job)
- `GET /documents` (reviewer only: latest persisted analyzed documents)
- `GET /analytics` (reviewer only: job and model performance summary)
- `GET /audit-logs?limit=50` (reviewer only: security and admin audit trail)
   - supports filters: `action`, `status`, `from`, `to`
   - supports export: `format=csv`

## Auth & RBAC
- Roles: `user`, `reviewer`
- `user` can create and track async jobs
- `reviewer` gets analytics, persisted history, and retry actions
- Passwords are hashed with `bcrypt` in PostgreSQL `users` table
- Access tokens are short-lived JWTs, refreshed via rotating refresh tokens
- Auth endpoints are rate-limited per IP (`AUTH_RATE_LIMIT_WINDOW_MS`, `AUTH_RATE_LIMIT_MAX`)
- Accounts are temporarily locked after repeated failed login attempts (`MAX_FAILED_LOGINS`, `LOCKOUT_MINUTES`)
- Demo credentials:
   - Reviewer: `reviewer@demo.local` / `reviewer123`
   - User: `user@demo.local` / `user123`

## Async Job Flow
1. Submit content to `POST /jobs/process` or file to `POST /jobs/process-upload`
2. Receive `202 Accepted` and a `jobId`
3. Poll `GET /jobs/:jobId` until status is `completed` or `failed`
4. Read persisted outputs from `GET /documents`

## Testing
- ML API tests (`pytest` + `fastapi.testclient`):
   - `cd services/ml-api`
   - `pip install -r requirements.txt -r requirements-dev.txt`
   - `pytest -q`
- Worker integration smoke test (requires Docker services):
   - `docker compose up -d --build postgres redis ml-api worker`
   - `node scripts/worker-integration.mjs`
   - `docker compose down -v`

## CI
- GitHub Actions workflow: `.github/workflows/ci.yml`
- Runs on push/PR:
   - `apps/web` build (`npm ci && npm run build`)
   - `services/worker` build (`npm ci && npm run build`)
   - `services/ml-api` tests (`pytest -q`)
   - worker Docker integration smoke test (`node scripts/worker-integration.mjs`)

## Architecture
- Service/dataflow diagram and component responsibilities: `docs/architecture.md`

## Roadmap (Hire-Me Version)
1. Expand OCR coverage and layout extraction quality
2. Add document classifiers + NER extraction (`LayoutLM`/`Donut`)
3. Add PostgreSQL persistence and audit logs
4. Add auth + RBAC + tenant isolation
5. Add explainability and model monitoring (drift metrics)
6. Add CI/CD and cloud deployment (Azure/AWS/GCP)

See `docs/roadmap.md` for an 8-week execution plan.
