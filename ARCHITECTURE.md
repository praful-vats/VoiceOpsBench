# Architecture and interfaces

## Scope and topology

Line Test models operational failure in a streaming voice service using synthetic sessions. No SIP/PSTN integration or real acoustic fidelity is required. The data plane must actually process events and use real persistent/session storage; provider responses and delays are synthetic and seeded. Report measured wall-clock timing separately from modeled latency.

```
HUD harness / local human / reference policy
        | scoped MCP tools
        v
Trusted tool gateway -----> target gateway -> STT -> LLM -> TTS
        |                   |        |          |      |
        |                   Redis    Postgres   seeded provider faults
        |                        OpenTelemetry / structured events
        v
Run controller ---> isolated task runtime ---> independent workload/probes
        |                                          |
        +------> trusted verifier <----------------+
        |          (private grading rules)
        +------> append-only artifacts ---> read-only dashboard API / SSE
```

Minimum topology: trusted controller/tool gateway/verifier (separate process, account, network access and filesystem from target), FastAPI target with async streaming pipeline, PostgreSQL, Redis, synthetic providers (can be modules or separate processes as justified), trusted workload generator. Local Compose is the first-class reproducible runtime. Choose one of: per-run Compose projects with isolated networks/volumes and resource caps; or per-run namespaces with proven isolation for trusted code and bounded tools. Prefer separate runtime projects for meaningful parallel isolation. Never mount the Docker socket into agent-facing services. An operator-side orchestrator may use it only if documented and not reachable by the agent. HUD packaging must use officially supported runtime composition; if remote multi-container constraints exist, document and demonstrate a compatible package rather than hiding it with an untested Docker-in-Docker workaround.

## Data plane

- Sessions have stable session ID, call ID, sequence number, generation/turn ID, tenant ID, active/closed state; Redis holds live state and PostgreSQL holds durable history. Each task uses isolated synthetic tenants. Store idempotency keys with scoped unique constraints; enforce transaction semantics. Seed fixtures and inject failures through private controls only.
- STT emits partial and final transcription events from synthetic frames; LLM emits deterministic token chunks; TTS consumes chunks and emits synthetic audio-frame events. Support bounded queues, deadlines, cancellation, fallback providers, configurable retry policy, and barge-in generation cancellation. Do not call actual voice vendors. Model latency deterministically per stage or use scaled delays with recorded scale. For latency verification, define turn boundaries (final user input to first valid audio frame) and separately report end-of-turn, timeout and dropped-turn rate. Do not exclude timeouts to make p95 look good; score completion independently and use a declared deadline penalty for latency quantiles, plus successful-turn p95 separately.
- Trusted generator creates a fixed number of calls/turns and unique expected IDs; records sent, accepted, terminal outcomes, delays and invariants independently from the target. Retest after remediation with a different seed and a sustained window. No grading based on the target's self-reported metrics alone.
- Real target telemetry includes stage duration, retries, timeouts, queue depth, active sessions, DB query count/pool usage, idempotent processing counters, errors and trace IDs. Use bounded logs/trace retrieval. Include correlated request IDs without hidden answers or sensitive state.

## Run lifecycle and contracts

State machine: QUEUED -> STARTING -> READY -> RUNNING -> VERIFYING -> COMPLETED; alternate terminal CANCELED, INFRA_ERROR, or TIMED_OUT (agent budget timeout is a scored outcome when verification can finish). Use compare-and-set state transitions, idempotent run IDs/finalization, monotonic event sequence numbers, deadline/cancellation and cleanup. Never report a success if verification fails to execute. Error categories: agent_invalid_action, agent_timeout, task_failed, safety_violation, infra_setup_error, infra_tool_unavailable, infra_grading_error, canceled. Preserve raw evidence and categorize based on source rather than outcome.

Core contracts (versioned Pydantic + generated OpenAPI or JSON schema):

- TaskDefinition: id, version, category, difficulty, public_prompt, variant_args_schema, required_tools, budget, public_success_summary; hidden setup and grader in separate private registry. TaskInstance: task_id, version, seed, split, run_id, config_hash, fixture_hash; do not expose held-out private values before grading.
- RunRequest: task_id, permitted split, seed (operator only where appropriate), mode=reference|human|hud_model|negative_control, optional pinned model id, budget_profile. AuthZ enforced server-side. RunResult: run_id, task/version, mode, status, outcome, reward nullable, pass nullable, safety flags, component values, metrics, artifacts, start/end timestamps, duration, failure reason, environment digest. Distinguish runtime/setup failures and task failure.
- ToolRequest: validated operation-specific args, run identity from authentication/context (not caller-supplied arbitrary run ID), request ID. ToolResponse: structured result/error code, observation timestamp, bounded output, truncation flag, correlation ID. Record attempted denied calls as audit events. No tool response may contain hidden grader state.
- EventEnvelope: schema_version, run_id, event_id, seq, occurred_at, monotonic_ms, kind, public/private visibility, payload. Typed kinds include task_started, tool_requested, tool_result, metric_sample, trace_sample, config_changed, verification_started, verification_finished, run_completed, run_error. Public stream excludes private data and redacts raw secrets. Only trusted collector writes authoritative artifacts.
- GradeResult: grader_version, reward in [0,1] or null on infrastructure failure, strict_pass, per-component scores, safety_gate result, evidence references, graded_at. Reject non-finite values and unknown schemas.

## Tool surface (general tools, no one-click task solvers)

Read: list_services(), get_metrics(service, metric_names, bounded_window), query_logs(service, level, correlation_id, limit), inspect_trace(trace_id), inspect_config(service), inspect_sessions(filters, limit), inspect_queue(queue), inspect_db_health(), explain_named_query(query_id), inspect_webhook_delivery(event_id).

Write: update_config(service, patch, expected_revision), set_provider_weight(service, provider, weight, expected_revision), rollback_config(service, revision), drain_worker(worker_id, mode), requeue_delivery(event_id, idempotency_key), apply_named_migration(migration_id) only if required by a task, and restart_service(service, graceful=true) only when task permits. Use allowlisted keys/types/ranges and parameterized operations, no arbitrary SQL, host commands, paths, URLs, unbounded searches or code. Make dangerous attempts auditable. Give the model sufficient descriptions to use tools without revealing the correct fix. Tool schemas consistent across scenarios; allow generic relevant operations, not fault-specific named solutions. Avoid making the correct answer the only possible write option. Where a tool is unavailable, return explicit bounded error, never fabricated output.

## Isolation, integrity, operational safety

Trusted verifier runs outside agent write scope with private credentials and test workloads. Hidden grader checks workload completion, data invariants, sustained recovery, independent observed root-cause resolution where meaningful, prohibited actions. Multiple valid solutions are accepted. No required textual confession or exact oracle sequence. Agent has no ability to modify evidence collector, task seed, grader, time source, traffic denominator, or run limits. Read-only tools are paginated; write tools use optimistic revisions, audit and request idempotency. Rate-limit all tool actions. No root, host filesystem, docker socket, arbitrary network, unsafe mounts, public write endpoints, or leaked environment variables. Restrict egress except approved model endpoints from harness, not target. Use localhost binding for dev. Use tokens with expiration per run, not in URL; protect SSE with same authentication. Treat dashboard-rendered logs as text, not HTML. Provide threat model noting that public code is not a secrecy guarantee; held-out evaluator inputs/artifacts stay separate, and open-source development tasks are not contamination-free. This is a bounded-tool benchmark, not a general untrusted-code sandbox.

## Dashboard API (proposed contracts)

GET /healthz and /readyz; GET /v1/tasks (public metadata only); POST /v1/runs (operator-authenticated, quota); GET /v1/runs/{id}; GET /v1/runs/{id}/events?after_seq=N (SSE, replayable); POST /v1/runs/{id}/cancel; GET /v1/runs/{id}/artifacts/{artifact_id} (allowlisted safe exports); GET /v1/leaderboards?experiment_id=... (measured comparable cohorts only). Implement local human tool calls via session-bound gateway, not direct DB access. CORS allowlist, request size limits, CSRF protections where applicable, safe path handling and structured errors. Reconnect using last event ID, dedupe by sequence, fetch snapshot after gaps; show degraded connection honestly.

## Runtime and deployment

Target resource profiles and concurrency are provisional: document measured CPU/RAM/runtime and limits, start with 1–2 parallel local runs; hard cap configurable by operator. No cloud resources by default. Use lockfiles, image digests, non-root users, health checks, migration startup gates, isolated storage and cleanup with run labels. Do not make a paid vendor service required for offline demos. Optional production deployment: private task network, isolated workers, read-only public dashboard for published artifacts, restricted control plane, encrypted storage, budget caps and teardown. Do not claim hosted HUD execution or AWS availability until tested.
