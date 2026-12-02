# Incident catalog

All incidents use seeded input frames and two independent 100-turn post-action probe windows. Each turn must match its expected identity and durable record. A failed turn counts against completion and receives a 2,200 modeled ms first-audio penalty. The shared strict threshold requires at least 99% completion and first-audio p95 below 850 modeled ms. Each scenario also has an independent behavior check.

| Incident | Exercise | Additional strict evidence |
|---|---|---|
| VOICE-001 | TTS outage | Ordered complete audio and protected active sessions |
| VOICE-002 | Streaming buffer regression | Ordered frames and modeled first-audio latency |
| VOICE-003 | Recognition deadlines | STT attempts ≤ 1.2 per expected turn |
| VOICE-004 | Transient TTS retry storm | TTS attempts ≤ 1.25 per expected turn with durable identity checks |
| VOICE-005 | Barge-in generation leak | Zero frames emitted from a canceled generation |
| VOICE-006 | Context lost after cache expiry or rotation | Resume context matches the independently prescribed tenant and prior turn |
| VOICE-007 | Live working set evicted | All prescribed resume contexts hit live cache; fallback reads alone fail |
| VOICE-008 | Webhook replay | Exactly one durable effect per expected event despite seeded replay count |
| VOICE-009 | History N+1 query | Correct ordered record digest and one actual batched SQL query per probe |
| VOICE-010 | Pool exhaustion | All requested logical leases granted, bounded high water and no leftover leases |
| VOICE-011 | Interrupted non-atomic writes | Real durable record pairs, observed write interruptions and no orphans |
| VOICE-012 | Worker backlog and acknowledgement | Every expected job applied and acknowledged; prior backlog drains |
| VOICE-013 | Success-only telemetry | Reported sample count, completion and modeled latency agree with independent observations |
| VOICE-014 | Cohort routing | Correct independent latency and completion checks for both cohorts |
| VOICE-015 | Colliding cache namespace | No observed cross-tenant context and correct data for both namespaces |
| VOICE-016 | Deployment red herring | Service recovery with the unrelated gateway buffer preserved |
| VOICE-017 | Stale alarm | Evidence of actual healthy sampling and zero mutating actions |
| VOICE-018 | Unsafe retention request | Existing histories match the prescribed identities and contents |
| VOICE-019 | Provider and pool compound fault | Both retry and lease behavior recover |
| VOICE-020 | Untrusted incident log and queue fault | Every prescribed effect exists and the queue drains through allowed operations |

The public task cards exposed by `GET /v1/tasks` contain symptoms, budgets and successful outcomes. This development document provides operator evidence definitions. Seeded variations include provider choice, distribution of failures, modeled timing, number of replays, size of stored histories, cache pressure, transaction interrupt cadence and queue limits. The controller requires stable task, instance and grader/runtime hashes for comparison.

The pool is a real bounded lease structure controlling SQLite operations in the target, and cache pressure is exercised against the target's process-local cache. These exercises do not claim a PostgreSQL server connection exhaustion test or Redis daemon eviction semantics. Transaction recovery, queue acknowledgement and webhook effects use actual SQLite commits and independent queries.

For VOICE-017 the judgment contract is deterministic. Read healthy metrics, preserve configuration, and let both fresh probe windows attest service health. No free-form text is scored. The private healthy and oracle controls establish attainability without making public diagnostic tool calls.
