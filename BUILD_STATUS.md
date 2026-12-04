# Line Test build status

Updated 2026-12-04. Local checkpoint `0.2.0-dev.0`.

## Split Pages and EC2 deployment

The operator reported the GitHub Pages frontend and EC2 backend deployed at [VoiceOpsBench](https://praful-vats.github.io/VoiceOpsBench/) and [the EC2 endpoint](https://3.105.249.225.sslip.io). The repository now copies the SQL migrations into the app image, reads the Pages backend origin from one generated module, and shares the optional Pages origin between Caddy and the Node API through Compose. See the [deployment guide](docs/operations/live-voice.md).

Verified `npm.cmd run check`, `npm.cmd test` (49 tests), the three Python live session tests, and `npm.cmd run build:pages` with the production backend origin. Docker and Caddy are unavailable in this workspace. The updated containers and public preflight response still need verification after deployment.

## Live browser calls

Implemented a separate FastAPI worker for real browser audio, local speech recognition, streamed model output, and speech synthesis. Line Test proxies the audio socket and retains the benchmark viewer. Live calls support interruption, a one-shot primary synthesis timeout before playback, eSpeak NG fallback, browser-render timing, report export, and a saved-input comparison. Docker Compose and Caddy support loopback testing and an HTTPS EC2 deployment with private inference endpoints.

| Check | Result |
|---|---|
| `npm.cmd run check` and `npm.cmd test` | Passed. 48 tests cover the existing benchmark, same-origin WebSocket audio proxy, and interruption in the playback worklet. |
| `python -m unittest discover -s test -p live_session_test.py` | Three tests passed with engine test doubles, using the available embedded CPython 3.13 with the workspace added to its module path. Covered interruption, same-call fallback, and the timed fault. Python sources compiled. |
| Local HTTP preview | Live page and audio assets returned 200. Readiness returned 503 with the voice worker absent. The benchmark archive returned 200. |
| Real models, microphone walkthrough, and AWS | At this checkpoint, Docker was unavailable here, WSL access was denied, and the workspace could not download the inference dependencies. The browser automation connection was unavailable. |

The [live voice operations guide](docs/operations/live-voice.md) includes model setup, HTTPS configuration, a two-turn PCM smoke test, and the browser playback verification. First audio for live calls uses the browser clock. The benchmark continues to report modeled timing for its synthetic workload.

## Line Test naming

Renamed the product to Line Test in the run viewer, package, startup message, and project documentation. The dashboard uses Run diagram, Details, Run metadata, Compare runs, No repair, and Score. The existing workspace path, runtime settings, and JSON field names remain compatible with saved runs and local scripts.

`npm.cmd run check` passed. The first `npm.cmd test` run flagged one assertion for the old source-revision wording. Updated the assertion and reran the suite with all 46 tests passing. In the browser on port `18791`, the VOICE-001 replay showed the updated score label, the `gradeIncident` source link, and the reference versus no-repair scores of 1 and 0.2.

## Run viewer

The topology, source references, tool and configuration history, timeline, and independent evaluation share one event index. The browser can follow a single sampled synthetic turn through the recorded voice stages, see an observed provider attempt fail, show the revision created by the repair tool, and follow fresh output to the verifier. The chosen visual encoding uses sampled provider retries and recorded queue counts. See [execution evidence and limits](README.md#reading-the-execution-evidence).

| Check | Observed result |
|---|---|
| `npm.cmd run check` and `npm.cmd test` | Syntax check passed. All 46 tests passed, including authenticated live event streaming, expanded trace validation, and the allowlisted source endpoint. |
| `npm.cmd run test-integration` | Passed the isolated PostgreSQL and Redis integration, with concurrent reference and noop VOICE-001 attempts. |
| `node scripts/capture-execution.mjs` | Produced six sanitized seed-11 recordings for the outage, retry, and queue incidents. All three reference controls passed, and the matched noops failed as expected. |
| Browser replay on port `18791` | Clicked the fault, the provider and its source function, the repair and its state difference, and the independent grader. Checked keyboard replay and no page-level horizontal overflow at 390, 768, 1024, and 1440 px. |
| VOICE-001 reference versus noop | Both started at 0/100 completions. The reference committed routing revision 2, moved TTS traffic from South to North, and completed 100/100 in both fresh windows at modeled p95s of 273 and 274 ms. The noop completed 0/100 in both windows. Rewards were 1.00 and 0.20. |

The packaged VOICE-001 reference has run ID `2d314d4a-f99f-46fd-86de-d24e69b4c05e`. The matched noop has run ID `6f71bf44-2fbd-45d7-91a7-846ff05ef032`. Existing legacy trajectories retain their original granularity.

## Schematic dashboard

Applied the reference images to the local dashboard through a near-black schematic with solid voice-path connectors and dashed control connectors, off-white controls, and an editorial paper section for the methodology. The first-audio chart plots actual recorded probe times on the horizontal axis. The trace adds separate lifecycle, tool, and probe lanes built from the events at the current replay position.

| Check | Observed result |
|---|---|
| `npm.cmd run check` and `npm.cmd test` | Exit 0. All 46 tests passed. |
| Fresh ZIP extraction and `node --test test/api.test.mjs` | All source hashes matched. Exit 0 with five tests passed. |
| Read-only browser preview on port `18790` | The opening VOICE-001 repair rendered 19 events (7 lifecycle, 7 tool, 5 probe). Recorded p95 points were 2,200 ms at +681 ms, 273 ms at +992 ms, and 274 ms at +1,177 ms. The faulted noop showed 2,200 ms in all three windows. |
| Keyboard replay and responsive browser measurements | Both plots hid at replay position zero and the exact event counts returned at the end. No horizontal overflow at 390, 768, 1024, 1440 or 1920 px. Inspected 390 and 1440 px screenshots. |

## Evidence console

The redesigned explorer opens on the stored VOICE-001 reference repair and its matching faulted noop. It exposes 40 sanitized seed-11 recordings from the development export, with identical task instance, runtime and grader within each pair. The outcome strip, interactive signal path, workload plot, trace replay and independent verdict use actual records. Stages without telemetry display an unavailable state. The operator run lifecycle remains separate. See [ADR 0003](docs/decisions/0003-evidence-first-console.md).

| Check | Observed result |
|---|---|
| `npm.cmd run check` and `npm.cmd test` | Exit 0. All 46 tests passed. The new archive coverage checks trace checksums, paired instance and environment identity, recorded-only access and separation from token-protected local runs. |
| Fresh ZIP extraction, `npm.cmd ci --offline --ignore-scripts --cache ..\..\npm-cache`, `npm.cmd run check`, and `node --test test/api.test.mjs` | Exit 0. All five API tests passed, including archive validation and authorization. |
| Browser, read-only preview and operator test server | VOICE-001 baseline, routing change and fresh result matched the trace. Paired noop stayed failed. VOICE-015 noop displayed a safety violation. Replay withheld future events and the verdict, then restored run provenance on reaching the end. Tool filters and incident search worked. |
| Browser, operator-enabled start and cancel | Wrong token rejected. VOICE-015 live run `ff7f84c7-f6ff-4f13-bad7-68c8cbc21b48` showed pending, then strict pass with reward 1. A separate run `77700cca-29e7-4c85-b097-f09978a13c6e` reached canceled with null grade. |
| Responsive browser measurements | No horizontal overflow at 390, 768, 1024, 1440 or 1920 px. Inspected both 390 and 1440 px visually. |

The comparison switches between the two bundled controls for one incident and seed. Free-form live run comparison, the Next.js port and committed browser automation remain open.

### Stale local server

Port `8787` was running the three-incident API from an earlier startup and serving edited frontend files. HTTP checks returned 404 for `/assets/inspection.js` and `/v1/recordings`. The read-only API still listed 50 manifests matching `results/local/runs`. Windows denied `Stop-Process -Id 4660`, so the original port needs a restart from its owning terminal. The dashboard and API now load together at startup, and missing JavaScript shows a visible recovery message.

`npm.cmd run check` and `node --test test/api.test.mjs` exited 0 with five API tests passing. A browser check showed the recovery message on port 8787. On port 18789 it showed 20 incidents and 19 events for the opening case, with 0/100 baseline and 100/100 after the routing change. The recordings endpoint confirmed 40 controls.

## Current checkpoint

Merged `VoiceOpsBench-catalog-v0.2.zip` into the existing Windows project after applying its source-checked extension to a staging copy. The original catalog archive SHA-256 is `74eb16b9a2245272de7127f380182201722e2f309ec3e99b1268eb391e900278`. The integrated project retains the dashboard, the pinned HUD workspace and the previous run history. The catalog adds VOICE-004 through VOICE-020, with five development seeds for each of the 20 templates. See the [catalog](docs/catalog.md) and [runtime decision](docs/decisions/0002-catalog-and-console.md).

| Command or check | Observed result |
|---|---|
| `git status --short --branch` | Exit 128. The folder has no Git checkout. |
| Before merging, `npm.cmd run check` and `npm.cmd test` | Exit 0. All 16 existing tests passed. |
| In staging, `npm.cmd ci --offline --ignore-scripts --cache ..\..\npm-cache`, `npm.cmd run check` and `npm.cmd test` | Exit 0. All 45 merged tests passed. |
| With the PostgreSQL 17 and Redis executable paths set, `npm.cmd run test-integration` | Exit 0. The isolated PostgreSQL/Redis test passed with two simultaneous VOICE-001 attempts. The harness took 42.33 s while the catalog sweep was running. |
| In staging with a fresh SQLite artifact root, `npm.cmd run benchmark-all`, `npm.cmd run export` and `npm.cmd run report` | Exit 0. The sweep produced 400 valid grades and 400 exported trajectories. Healthy, reference and oracle controls each passed 100/100. Faulted noops passed 0/100, with 95 task failures and five safety violations. Zero quarantines. |
| After adding replay, `npm.cmd run check` and `node --test test/api.test.mjs` | Exit 0. JavaScript syntax and all four HTTP tests passed. |
| From a fresh ZIP extraction, `npm.cmd ci --offline --ignore-scripts --cache ..\..\npm-cache`, `npm.cmd run check`, `npm.cmd test`, and a VOICE-020 seed 11 reference run through `runIncident` | Exit 0. All 45 tests passed. Demo run `c5d9d448-8487-41b8-822b-4f53cb09c38b` earned reward 1 and strict pass in 703 ms wall clock. |
| Browser against `npm.cmd start` on a fresh loopback test port | Verified operator rejection/acceptance, VOICE-020 live strict pass and pending grade, cancellation with null grade, ungraded history filter, keyboard scrub and step, timed replay with one record per event, and empty model results. At 390, 768, 1024, 1440 and 1920 px, the page had no horizontal overflow. Inspected screenshots at 390 and 1440 px. |
| `uv lock --check --offline --project integrations\hud --cache-dir .local\hud-uv-cache` | Windows denied starting the managed Python 3.12 interpreter. Direct venv execution also returned OS error 5. The bundled PostgreSQL Python 3.13 parsed five adapter files with Python 3.12 grammar. |

The [catalog evidence](results/catalog-evidence/) contains the Windows control batch, sanitized export, lineage and machine-generated report. The export SHA-256 is `a6b4f084545afd83deecb39bccc170769e248b427d48253ddc215b5686d621f3`. All 400 exported run IDs were reconciled with the batch. Controller wall times were 395–5,628 ms, with a 787.5 ms median. The batch shared the machine with other development checks. Voice timings are modeled. The [report](research/report.md) records the scope and denominators.

### Remaining acceptance work

| Gate | Current state |
|---|---|
| A and J — setup and release | Offline Node setup is verified. Git clone, the prescribed FastAPI runtime, Docker/Compose, image checks and release CI execution remain open. Docker was unavailable; WSL reported access denied. |
| B and C — incidents | All 20 incidents calibrated on SQLite. PostgreSQL/Redis integration executed for VOICE-001. Private held-out seed manifests remain open. |
| D and E — verifier and runtime | Independent grading, negative controls, scoped operations and parallel runs exercised. Full adversarial coverage, OS/account isolation, process restart and container cleanup remain open. |
| F and I — data and research | Batch, sanitized export, checksums and report verified. Held-out and model evaluation remain unrun. |
| G - dashboard | Evidence console, signal path, matched recorded controls, live grading and synchronized replay verified in-browser. Next.js, checked-in Playwright coverage, arbitrary local-run comparison and remaining UI requirements stay open. |
| H — HUD | The workspace contains a HUD 0.6.24 lock and a prior `0.1.0-dev.0` native reference run with reward 1. The paired native reconciliation receipt was absent. Native reference, noop and cancellation on the integrated checkpoint remain unrun because Python 3.12 could not start. |

## Historical checkpoint from 2026-11-29

## Resume point

The current workspace contains the supplied specifications and working source. All seven normative files were read completely before implementation. The earlier evaluator folder was empty. In the current VoiceOpsBench folder, `git status --short --branch` reported no Git checkout. The source and checked evidence were preserved in the development archive.

Three incidents now run through seeded workloads, real state changes through the public tool gateway, independent verification and append-only artifacts. VOICE-001 passed the PostgreSQL/Redis integration test. The local API exercised authenticated streaming and cancellation. HUD 0.6.24 is source-reviewed and pinned in the adapter, with a verified Node-side bridge. Its Python SDK transport is the next unresolved integration gate.

| Phase | State | Working slice and remaining scope |
|---|---|---|
| 0 · Foundation | Partial | Node pin and lock, validation, syntax checks, CI configuration, migrations, health, license and HUD proof source. Python 3.12, uv lock and installed SDK execution remain pending. |
| 1 · VOICE-001 | Local execution verified | Synthetic pipeline, provider outage and failover, protected sessions, native PostgreSQL/Redis, independent workload and SSE. Native HUD transport and production containment remain pending. |
| 2 · Catalog | Partial | VOICE-001 through VOICE-003, five development seeds each. VOICE-004 through VOICE-020 and private held-out manifests remain pending. |
| 3 · Trust and trajectories | Partial | Guarded tool surface, separate verifier, reward counterexample, checksum validation, lineage, duplicate markings, export and quarantine. Container isolation, crash recovery and the full adversarial matrix remain pending. |
| 4 · Evaluation | Offline development controls verified | 60 development attempts and isolated verifier experiment executed. No model cohort, training, or held-out experiment executed. |
| 5 · Console | API verified | Read-only-by-default loopback API, operator runs, SSE replay and cancellation. Next.js/Playwright console remains pending. |
| 6 · Release | Current handoff documented | Setup, task cards, threat model, HUD notes, control report and demo script. Compose, release CI, public deployment and full release audit remain pending. |

## Environment and decisions

- Windows NT 10.0.22621, x64, observed RAM 8,485,097,472 bytes. Git 2.45.2.windows.1, Node 25.9.0, npm 11.12.1, built-in SQLite 3.51.3.
- `py -0p` found no registered runtimes. The pgAdmin bundle exposes Python 3.13.2. It lacks HUD, FastMCP, FastAPI and Pydantic. No Python 3.12, uv, Docker/Compose or compatible WSL execution was found. `wsl.exe --list --quiet` returned `Wsl/EnumerateDistros/Service/E_ACCESSDENIED`.
- `curl.exe -fsSI --max-time 8` could not reach PyPI, raw GitHub, npm registry or python.org. Public documentation and release pages were accessible separately. The HUD documentation walkthrough, release, source README and example were reviewed. Direct pinned-vendor source files, test suite and cookbook listing failed to retrieve. The installed SDK test was deferred.
- HUD SDK release `0.6.24`, commit `29529e155591297d86ee233fdfe7e764b096abdf`. See [HUD verification notes](docs/operations/hud.md). The documented v6 runtime supports local Docker Compose placement and independent verifier handoff. Neither was executed.
- Local PostgreSQL 17.4 and Redis 3.0.504 started on dedicated loopback ports. The Redis version was used to measure compatibility on this host. Default SQLite and the Node service implementation are temporary stack decisions. [ADR](docs/decisions/0001-local-runtime.md) and [trust model](SECURITY.md).

## Executed checks

| Command | Observed result |
|---|---|
| `npm.cmd ci --offline --ignore-scripts --cache .local/npm-cache` | Exit 0. Installed from the dependency-free Node lock. |
| Fresh ZIP extraction, then `npm.cmd ci --offline --ignore-scripts --cache .local/npm-cache`, `npm.cmd run check`, `npm.cmd test` and `node src/cli.mjs run VOICE-001 11 reference` | Exit 0. All 15 tests passed. Demo strict pass, reward 1, run `dd24b6ee-8801-45d7-a08d-18f236c2a312` in 436 measured ms. |
| `npm.cmd run check` | Exit 0. JavaScript syntax checks passed. Ruff, mypy or equivalent typed lint remain pending. |
| `npm.cmd test` | 15 passed, 0 failed. Includes actual loopback API, development bridge, three faulted and reference pairs, cancellation and timeout, scope and replay, two valid alternative repairs, generation and evidence checks, redaction/quarantine and the weak-vs-independent verifier fixture. |
| `npm.cmd run test-integration` | Final isolated retry passed, 1 test with 2 simultaneous reference/noop runs, total harness duration 14.35 s. Each run had 300 durable PostgreSQL turns and three Redis continuity checks. Write through verifier login was denied. Scoped Redis keys were cleared. |
| `npm.cmd run health` | Fresh SQLite worker ready. Health run `9a71f76b-f18c-4d8f-a9de-2f30b55fc16e`. |
| `npm.cmd run benchmark-smoke` | 60 initiated, 60 gradeable, 45 strict passes and 15 expected noop failures. Each of the three tasks had 5/5 healthy, 5/5 reference, 5/5 oracle, 0/5 noop strict passes. Measured run durations 275–604 ms, median 414.5 ms, on this Windows host. |
| `npm.cmd run export` | 61 traces exported and 0 quarantined in the clean experiment directory, including one health run. SHA-256 `02080e42a4259881388b612a9192412b4bdb4135607692c47bc9fa1dd4c49e71`. A separate unit test exercised quarantine on incomplete prior attempts. |
| `npm.cmd run report` | Reproduced the control counts from recorded results. Model table empty. |
| pgAdmin Python 3.13 `ast.parse(..., feature_version=(3,12))` across `integrations/hud/*.py` | Four files parsed; SDK and Python 3.12 execution unrun. |

CLI tasks above can use `VOICEOPSBENCH_ARTIFACT_ROOT=results/local/release-check` to use that run group. Start a fresh group to avoid mixing repeated attempts in the export. The exact raw batch is `results/local/release-check/batches/controls-37ccc829-c686-41bc-9d3c-e6377aecc9b7.json`. The corresponding export is `results/local/release-check/exports/35b903c6-6919-4712-9e8b-62f699d6d586/`. The portable [evidence directory](results/dev-evidence/) includes both plus the verifier comparison and native summary. Native reference seed 11 had 100/100 completed turns and modeled first-audio p95s of 273 and 274 ms on verification and sustain. The native faulted noop completed 0/100 in both windows. These figures describe this synthetic workload.

## Failures seen and corrected

- An initial generated edit corrupted two JavaScript modules. They were restored and syntax checks passed. The first executable Windows runs reached grading but lacked terminal manifests because the IPC `close` event failed to resolve. The controller now waits on child process exit. One partial CLI run is retained at `results/local/runs/e05e6113-3dc0-46fa-b312-a8a385f200e3/`.
- The first bridge test used underscores in its request IDs, outside the gateway allowlist. Corrected the test to exercise valid IDs and reran.
- Native service startup via Windows `pg_ctl start` failed with restricted-token errors. Direct `postgres.exe` start worked. The harness now creates its data directory before `initdb` and bounds initialization at 60 s after a 15 s deadline expired during concurrent checks. The rerun passed.
- The original local export summary recorded an absolute output directory. The saved manifest now omits the path. A fresh batch, checksummed export and report were regenerated.

## Acceptance checkpoint

| Gate | Current evidence |
|---|---|
| A · Clean setup | Partial. Fresh ZIP bootstrap, tests and demo verified. Fresh Git clone, Python/uv lock, Docker and Compose remain unrun. |
| B · First incident | Local pass. PostgreSQL/Redis VOICE-001 reference and noop, independent evidence, two workloads and protected state verified. |
| C · Catalog | Incomplete. 3/20 templates and tested seed screening for those three. |
| D · Reward trust | Partial. Weak grader falsely passed 5/5 controlled traffic-drop fixtures; corrected grader passed 0/5 of those and 5/5 reference repairs. Remaining full adversarial matrix and runtime integrity work are open. |
| E · Runtime/security | Partial. Scoped tools, parallel local runs, revision gates, read-only verifier database role, cancellation and budgets exercised. Independent OS and network containment, modern Redis ACLs, crash recovery and Compose cleanup unrun. |
| F · Dataset | Development export verified. Controls, lineage, matching, redaction, checksums and quarantine exercised. Model trajectories, private split and training-consumer validation unavailable. |
| G · Dashboard | Browser gate not run. HTTP API tests passed. |
| H · HUD | Native SDK gate not run. Exact pin documented, smoke and incident adapter added, Node bridge passed. |
| I · Research | Offline development controls executed. No authorized model evaluation, statistical model comparison or training. |
| J · Hygiene | Documentation and evidence prepared. Pinned full-stack CI, security scan and public release remain pending. |

## Next steps

1. Use a host with Python 3.12, uv and registry access. Download the exact HUD wheel/source, verify checksum and pinned source against the release, generate `uv.lock`, and exercise the smoke environment through the native `tasks.start`, MCP and `tasks.grade` lifecycle. Record tool listing, pass, noop and canceled traces. Then run `incident_env.py` via the same SDK protocol and reconcile the grade with the independent controller manifest.
2. Validate the prescribed FastAPI/Pydantic and Compose deployment with supported PostgreSQL and Redis. Exercise separate process/account/network and filesystem restrictions, per-run secrets, cleanup and service health. Preserve the existing Node control evidence as the development reference.
3. Extend the behavior-based workload and verifier suite to VOICE-004 through VOICE-020. Rerun controls and adversarial tests per task. Define evaluator-held seed manifests separately.
4. Build and verify the Next.js dashboard and browser tests, then rerun all feasible release gates. Preserve the measured results and the exact commands. Paid evaluation, publication and deployment remain separately authorized actions.

