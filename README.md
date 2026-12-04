# Line Test

Line Test is a reliability benchmark for simulated voice pipelines. It injects faults, runs repairs through a limited set of tools, and checks whether new calls complete after the repair. The dashboard lets you replay those tests and inspect the recorded events, source code, and configuration changes. The pipeline models speech recognition, model responses, and speech synthesis using generated input frames.

This checkpoint implements all 20 incidents, a local runner, a browser console, a PostgreSQL/Redis integration test, and a development HUD adapter. The [build status](BUILD_STATUS.md) tracks the tests and release work remaining.

## Quick start

Use Node 25.9.0 and npm 11.12.1. The default profile uses packaged Node modules and creates one SQLite database per run. Run these commands in PowerShell or Bash. Use `npm.cmd` if PowerShell blocks the `npm.ps1` wrapper.

```text
npm ci --offline --ignore-scripts
npm run check
npm test
npm run health
npm run demo
npm run benchmark-smoke
npm run benchmark-all
npm run export
npm run report
```

The demo runs a deterministic **reference control** through the public tool surface. The printed manifest includes the run ID, reward, strict-pass result, workload counts, simulated latency and artifact hashes. Runs and exports go under `results/local`, or the path set by `VOICEOPSBENCH_ARTIFACT_ROOT`. Keep raw `operator/` folders private. Use a fresh artifact directory for clean experiments and keep their checksummed exports with the batch manifest.

`npm run benchmark-smoke` runs the first three incidents. `npm run benchmark-all` runs 400 SQLite control attempts across all 20 incidents, five development seeds and four control modes. Use a fresh artifact directory for the full sweep and its export.

To run another incident or a negative control:

```text
node src/cli.mjs run VOICE-002 23 reference
node src/cli.mjs run VOICE-003 37 negative_control
node src/cli.mjs run VOICE-020 11 reference
```

## Live browser calls

The **Live calls** page captures microphone audio, transcribes it, runs a local model, and streams speech back to the browser. The caller can interrupt a reply or arm a primary speech-engine timeout. The call trace shows routing and measured browser playback, and saved inputs can be replayed with or without the timeout. See the [local and AWS setup guide](docs/operations/live-voice.md) to start the keyless model stack. The incident catalog uses seeded workloads and modeled latency.

- Frontend on [GitHub Pages](https://praful-vats.github.io/VoiceOpsBench/)
- API and WebSocket backend on [AWS EC2](https://3.105.249.225.sslip.io)

For the split deployment, build Pages with `LINE_TEST_BACKEND_ORIGIN` set to the EC2 HTTPS origin. On EC2, point `LINE_TEST_SITE` at the Elastic IP's `sslip.io` hostname and set `LINE_TEST_CORS_ORIGIN` to the Pages origin. Local Compose runs use a single origin by default.

Start with at least 4 GB of EC2 RAM for the 1.1 GB GGUF and the rest of the voice stack. On a smaller host, add a 4 GB swapfile as a fallback to reduce the chance of an out-of-memory kill. See the [EC2 deployment and memory setup](docs/operations/live-voice.md#deploy-the-backend-on-ec2) for the full procedure.

## PostgreSQL and Redis

`npm run test-integration` starts a fresh PostgreSQL cluster and Redis process on loopback, provisions isolated test credentials, runs simultaneous reference and noop VOICE-001 attempts, then shuts down the two processes it started. It never connects to or reconfigures the existing Windows services. The test expects `initdb`, `postgres`, `psql` and `redis-server`; use `VOICEOPSBENCH_PG_BIN` and `VOICEOPSBENCH_REDIS_SERVER` to point to their installed locations. The harness keeps the synthetic PostgreSQL data and run artifacts in its test directory for operator review. Use a supported Redis release for new environments.

VOICE-004 through VOICE-020 require the SQLite profile. Use the default storage configuration for the full catalog.

On a dedicated operator-managed development cluster, set `VOICEOPSBENCH_STORAGE=postgres-redis`, ports `VOICEOPSBENCH_PG_PORT` and `VOICEOPSBENCH_REDIS_PORT`, and set credentials for `vob_owner`, `vob_target`, `vob_verifier` and Redis using the corresponding `VOICEOPSBENCH_PG_OWNER_PASSWORD`, `VOICEOPSBENCH_PG_TARGET_PASSWORD`, `VOICEOPSBENCH_PG_VERIFIER_PASSWORD` and `VOICEOPSBENCH_REDIS_PASSWORD` variables. A PostgreSQL owner with schema creation and grant permission is required. Use one dedicated cluster for this development profile. See the [threat model](SECURITY.md) for its trust assumptions.

## Local console and API

`npm start` binds to `127.0.0.1:8787`. The [run viewer](http://127.0.0.1:8787/) opens the saved VOICE-001 reference repair. Use **Jump to fault**, select the failed TTS provider, and open **Source** to see the provider function and find related events. **Jump to repair** and **State** show the routing update. **Jump to verification** moves to the independent checks. Select **Score** in the run diagram to see the grader's inputs and weights. **Compare runs** aligns the reference repair with the matching **No repair** run. Pin the current state to compare configuration at two points in the same run.

The packaged development export provides paired reference and faulted noop recordings for all 20 incidents. The pairs for VOICE-001, VOICE-004, and VOICE-012 have the newer execution events. The other archived runs retain their original probe, tool, and verdict evidence. New local runs record the expanded trace, which the operator stream delivers through the existing API. Regenerate the six bundled recordings with `node scripts/capture-execution.mjs` from the project root.

### Reading the execution evidence

| Lifecycle | Recorded evidence and implementation |
|---|---|
| Scenario and worker | Seed, scenario, controller initialization, and worker IPC acknowledgment from `src/controller.mjs` |
| Voice workload | Seeded workload generation and dispatch, one deterministic turn per probe window, frame counts, stage outcomes, and provider attempts from `src/controller.mjs` and `src/pipeline.mjs` |
| Agent tools and repair | Tool inputs and results, recorded observations, and exact before/after configuration at the committed revision from `src/tools.mjs` and `src/target.mjs` |
| Independent verification and reward | Prescribed turn IDs checked against durable storage, measurements, continuity and safety checks, and the actual grade inputs and weights from `src/verifier.mjs` |

The turn sample is derived from the worker's existing observations and delivered after its batch returns. Its stage durations and audio markers are synthetic. Event timestamps describe the controller recording, and stage durations describe the voice model. The workload plot uses recorded elapsed run time and modeled first-audio p95. Full per-turn traces, raw audio, individual queue entries, database queries, external network packets, and line-level execution are outside the recorded evidence. Dashed infrastructure links show implementation dependencies. The inspector separately labels parent spans, recorded references, and time order. A static relationship or temporal neighbor does not establish cause.

The source endpoint serves a fixed allowlist of functions. The microscope shows whether an operation boundary was instrumented or associated with code through its implementation, and whether the recording's source revision matches the installed excerpt. Tool and evidence payloads use bounded projections. The verifier continues to grade the persisted results using its existing rules. The measurements shown in the canvas include no estimate of observer overhead.

Restart `npm start` after updating project files. The server serves the dashboard and API from the same startup.

Existing installations use the `VoiceOpsBench` workspace path and `VOICEOPSBENCH_*` environment variables. The verifier's JSON field for the displayed **Score** is `reward`.

To start or cancel runs from the console, set a 32-128 character random `VOICEOPSBENCH_OPERATOR_TOKEN` before starting the server, then enter it under **Operator access**. API calls can send the same token in the `Authorization: Bearer` header. [Setup and API commands](docs/operations/demo.md).

## Research and integration

- [Full incident catalog](docs/catalog.md) and [first three task cards](tasks/README.md)
- [Development control report](research/report.md)
- [HUD SDK pin and verification steps](docs/operations/hud.md)
- [Architecture specification](ARCHITECTURE.md) and [local architecture decisions](docs/decisions/0001-local-runtime.md)
- [Research protocol](RESEARCH_PROTOCOL.md) and [release criteria](ACCEPTANCE_TESTS.md)

