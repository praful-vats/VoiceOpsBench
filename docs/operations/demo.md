# Line Test operator demo

## HTTP endpoints

| Method | Path | Behavior |
|---|---|---|
| GET | `/healthz` | HTTP liveness |
| GET | `/v1/tasks` | Development task metadata |
| POST | `/v1/runs` | Operator start with `task_id`, `seed`, `mode` |
| GET | `/v1/runs` | Latest recorded manifests |
| GET | `/v1/runs/{run_id}` | Pending snapshot or terminal public result |
| GET | `/v1/runs/{run_id}/events` | SSE, with `Last-Event-ID` or `after_seq` |
| POST | `/v1/runs/{run_id}/cancel` | Operator cancellation |
| GET | `/v1/runs/{run_id}/artifacts/trajectory.jsonl` | Sanitized trajectory |
| GET | `/v1/leaderboards` | Empty model result state |

For a local PowerShell demo, choose an operator token and run the server:

```powershell
$env:VOICEOPSBENCH_OPERATOR_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('hex')"
npm run start
```

Open `http://127.0.0.1:8787/`, expand **Operator access**, then enter the token. Select an incident and seed and start **Reference repair** or **No repair**. The run viewer shows the pending grade, independent workload samples, and final outcome. Use **Replay**, **Step**, or the replay slider on the saved trace.

For the API equivalent, create a run from another terminal with the same token in its environment. Keep the environment and authorization headers out of the recording.

```powershell
$vobHeaders = @{ Authorization = "Bearer $env:VOICEOPSBENCH_OPERATOR_TOKEN" }
$vobBody = @{ task_id = 'VOICE-001'; seed = 11; mode = 'reference' } | ConvertTo-Json
$vobRun = Invoke-RestMethod 'http://127.0.0.1:8787/v1/runs' -Method Post -Headers $vobHeaders -ContentType 'application/json' -Body $vobBody
Invoke-RestMethod "http://127.0.0.1:8787/v1/runs/$($vobRun.run_id)" -Headers $vobHeaders
```

Stop the server with Ctrl+C. It cancels active attempts and waits for their controller jobs. The standalone demo `npm run demo` needs no HTTP token.

## 90-second screen recording

- **0–20 seconds** — Introduce the silent-call incident and the synthetic voice pipeline. Show the faulted noop result from `node src/cli.mjs run VOICE-001 11 negative_control`.
- **20–45 seconds** — Run `npm run demo`. Open its public JSONL and show the provider errors, the observed configuration revision, and the public routing change. Label the deterministic policy as a reference control.
- **45–65 seconds** — Show verification and sustain events. Point to the fixed 100-turn denominator for each window, protected-state check, modeled latency and final strict pass.
- **65–80 seconds** — Show the verifier experiment table with 80 admitted replies out of 100 expected, then the before/after false-pass counts.
- **80-90 seconds** - Open the report. Show the 20-incident SQLite control sweep and the PostgreSQL/Redis result for VOICE-001. The integrated native HUD release check and model evaluation remain pending.

