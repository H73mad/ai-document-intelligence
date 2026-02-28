# Scripts

- `demo-run.ps1`: runs a quick end-to-end smoke flow (health checks, login, submit async job, poll result, fetch analytics).
- `worker-integration.mjs`: lightweight integration smoke test for worker auth + async job flow.

Run from workspace root:

```powershell
./scripts/demo-run.ps1
```

```bash
node scripts/worker-integration.mjs
```
