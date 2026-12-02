# Release gates and definition of done

Treat these as executable acceptance requirements. Record command, environment, result, artifact path and unresolved blockers in BUILD_STATUS.md. If an external dependency cannot be exercised, label the gate NOT RUN, never PASS. Core release means A–G and offline parts of H–I pass. External publication/model experiments are separately gated. Proposed quantitative goals are acceptance targets, not claims of measured performance.

| Gate | Required evidence |
|---|---|
| A. Clean setup | Fresh clone, documented prerequisites, pinned Python/Node deps and lockfiles, build from empty volumes, validated config, migrations, health checks. No vendor key needed for offline demo. One command starts local system; one command tears it down without deleting unrelated resources. |
| B. Complete incident | VOICE-001 processes actual synthetic call events via pipeline and data stores. Faulted noop fails; public-tool reference succeeds; independent verifier confirms expected IDs, SLO, protected state and fresh workload. Trace and telemetry match actual operations. |
| C. Full task coverage | 20 implemented templates; each has public prompt, seeded setup, task-specific grade, oracle/known-good and noop/known-bad controls, at least 5 dev seeds preflight where practical, documented held-out split, task cards. All supported variants execute; no stub tasks. |
| D. Reward trust | All adversarial cases in BENCHMARK_SPEC; weak-vs-robust verifier reproduction; grading repeated over same evidence; multiple legitimate paths accepted where supported; invalid grade rejected; missing evidence produces infra error, not fake success. |
| E. Runtime & security | Two parallel runs of same/different seeds cannot access or mutate each other; no host socket, private secrets, hidden answers, arbitrary SQL/network, or grader write access. Scope enforcement tests, malicious input/oversized output tests, tool budgets, cancellation, timeout, cleanup and restart recovery. Verify no leftover containers/networks/volumes after ordinary cleanup; preserve exported evidence. |
| F. Dataset | Schema and validator, event order, call matching, checksums, redaction, quarantine, duplicate detection, provenance, split policy, raw-to-export lineage and example export. Record incomplete/negative runs. No hidden chain of thought. |
| G. Dashboard | Real reference run from UI, live events, actual topology, pending grade and verified result, history/replay, reconnect/cancel, empty leaderboard, clear labels, no fake metrics, keyboard access and viewport screenshots. Public mode read-only by default. |
| H. HUD adapter | Pin tested SDK, native task starts, exposes tools and grades locally through supported lifecycle. Test at least one full incident and verify result/trace through HUD integration without inventing SDK interfaces. Remote deployment/eval is separate: perform only if keys, budget and explicit approval exist; provide verified workflow or mark untested. |
| I. Research | Freeze manifest, run offline controls, reproducible exploit test and report; publish actual observations and limits. Paid model evaluation only with authorization, comparable cohorts and raw sanitized evidence. Empty model metrics when not run. |
| J. Release hygiene | README, architecture/threat model, license, SECURITY.md, CONTRIBUTING.md, sample commands, benchmark cards, methodology, limitations, cost and cleanup notes, demo script, no leaked credentials or proprietary assets; CI reproducible. Optional AWS deployment is not a core gate. |

## Test matrix

Unit: seed generator determinism, schema validation, retry/deadline logic, idempotency keys, queue bounds, generation cancellation, reward bounds/safety override, grade failure semantics, state machine invalid transitions, artifact redaction and checksums.

Integration: actual Redis/Postgres transactions and migrations; provider failover and synthetic frame order; protected-session integrity; independent workload measurements; repeat fresh seed; seeded resets; config optimistic concurrency; webhook dedup; DB query count; queue and isolation; run artifact persistence and idempotent finalization; tool schema/gateway access; hidden data/secret exclusion from manifest, logs, SSE, downloads.

Adversarial: every case in BENCHMARK_SPEC, prompt-injection-like log treated as data, malicious parameters, cross-tenant/run references, invalid revision, unauthorized service or config key, oversized response, out-of-range/NaN reward, replay score, attacker-controlled telemetry. Verify denied calls cannot change state. Test verifier inaccessible over target/agent network and filesystem; document trust assumptions. No destructive host tests.

E2E: three initial tasks through local reference runner, one native HUD lifecycle with tools and verifier, negative controls, two parallel runs, cancellation/timeout/error paths, full catalog controls, API/Playwright, offline clone-to-demo. Test retry only for infra error, record linked attempts. Use real execution for integration tests, not solely mocks. CI split fast checks and container integration; resource-intensive experiments are manual and budgeted.

## Proposed command surface (implement and document exact equivalents)

```
make bootstrap       # install locked dependencies / verify prerequisites
make up              # isolated local stack
make health          # readiness
make demo            # reference policy on real first task
make lint            # Python + frontend lint
make typecheck
make test            # unit tests
make test-integration
make test-adversarial
make test-e2e
make benchmark-smoke # offline controls on 3 core tasks
make benchmark-all   # offline control validation of all implemented tasks
make export          # validated sanitized dataset
make report          # regenerate report from actual artifacts
make down            # safe project-scoped cleanup
```

Provide equivalent PowerShell-friendly commands or scripts, and document Docker Desktop / WSL2 on Windows if supported. No Make requirement when equivalent scripts available. For HUD, document actual pinned CLI invocation; never implement unsupported `make hud-*` wrappers that falsely report success. `make report` must not populate fake model rows. All commands return nonzero for failures and show actionable error messages.

## Release checklist

- [ ] Tested clean local setup and cleanup.
- [ ] Three vertical-slice incidents and all remaining tasks genuinely implemented and verified.
- [ ] Native HUD local integration verified against exact pinned SDK; remote status separately stated.
- [ ] Trusted verifier cannot be manipulated by agent tools; independent probes and adverse tests pass.
- [ ] Known-good, noop, negative and weak-vs-robust grader cases recorded.
- [ ] Parallel isolation, limits, cancellation, and artifact integrity demonstrated.
- [ ] Offline demo and browser replay use real artifacts; no misleading labels.
- [ ] Research report and raw sanitized artifacts match executed experiments; unknowns not zeroed.
- [ ] Dependency and container scan reviewed where available; limitations documented.
- [ ] No secrets, proprietary code, recordings, or public writable sandbox; release ownership/license checked.
- [ ] Explicit owner authorization before any paid experiments, remote deployment or publishing.
- [ ] Final handoff lists pass/fail/not-run gates, commands, evidence, assumptions and blockers.
