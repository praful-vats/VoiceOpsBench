# Development task cards

Every card uses 20 synthetic calls and five turns per call, with seeded workload variation across separate baseline, verification and sustain workloads. The action budget is 40 tools and 120 seconds by default. The local phase supports five screened development seeds per task.

| Task | Difficulty | Caller report | Success evidence |
|---|---|---|---|
| VOICE-001 | Easy | Calls fall silent after the caller speaks. Existing calls must stay connected. | First-audio SLO and full ordered output return. Protected active sessions and durable history survive. |
| VOICE-002 | Medium | Pauses grew after a release and some callers never hear a reply. | First-audio SLO returns, complete responses arrive in order, and interrupted turns emit only the current generation. |
| VOICE-003 | Medium | Recognition stalls and downstream responses fail. | First-audio and output recovery hold across fresh traffic. Mean STT attempts per expected turn are at most 1.2. |

The same inspection and scoped write operations are available on each task. Use service metrics, bounded logs, trace and session inspection and configuration reads to diagnose. The two allowed write operations are version-checked configuration patches and provider weights. Setup inputs and grader operations are private during execution. The [benchmark specification](../BENCHMARK_SPEC.md) defines the remaining 17 template requirements.

