# Line Test development report

## Integrated catalog checkpoint

On 2026-12-01, the Windows SQLite profile executed all 20 templates in the [catalog protocol](catalog_experiment_manifest.json). Each mode ran five development seeds for each task. All 400 attempts received valid grades.

| Control | Strict passes | Valid grades |
|---|---:|---:|
| Healthy | 100 | 100 |
| Faulted noop | 0 | 100 |
| Public reference | 100 | 100 |
| Private oracle | 100 | 100 |

The faulted noop outcomes included 95 task failures and five safety violations for VOICE-015. The export pipeline retained all 400 sanitized trajectories and quarantined zero. The export SHA-256 is `a6b4f084545afd83deecb39bccc170769e248b427d48253ddc215b5686d621f3`. [Batch and export evidence](../results/catalog-evidence/).

Controller durations ranged from 395 to 5,628 ms with a 787.5 ms median. Other development tests shared the Windows host. First-audio latency is modeled. The experiment ran deterministic control policies on development seeds. Model and held-out results remain unmeasured.

## Earlier three-incident checkpoint

## Abstract

Line Test measures whether a bounded tool user can restore synthetic voice turns after real changes to a running service. This checkpoint evaluates three incident templates. In 60 offline attempts, all healthy, oracle and reference controls passed and all faulted noop controls failed strict completion. An isolated accepted-traffic grading fixture falsely passed five dropped-traffic runs. The independent workload grader rejected all five and passed five legitimate repairs.

## Scope and related work

The benchmark models operational failures such as provider outages, delayed first audio and retry amplification. Input frames, transcription, text chunks and audio-frame payloads are synthetic. The pipeline captures ordering, provider state, modeled timing and durable session behavior. Acoustic and telephony quality are outside scope.

[HUD](https://docs.hud.ai/v6/reference/environment) supplies a native environment and capability protocol. [SREGym](https://github.com/SREGym/SREGym) is related infrastructure remediation work. This checkpoint studies operational reliability of a synthetic voice pipeline. It makes no comparative claim about these systems or any model.

## Architecture and task design

An asynchronous target worker processes calls in bounded rounds and commits per-turn observations. The controller sets up seeded faults, sends independently generated probe workloads, and records the expected turn IDs. The verifier reconciles replies with durable data and checks live and durable session behavior. The local profile stores results in SQLite. The native integration profile uses PostgreSQL 17.4 for history and Redis 3.0.504 for live sessions. The old Redis installation and same-account processes limit deployment conclusions.

The three [task cards](../tasks/README.md) cover TTS outage, gateway buffering and STT timeout amplification. The reference control reads public metrics and revisioned configuration before a safe write. The private oracle is a separate attainment control. Each attempt receives a new process and run identifier. The three workload windows contain 100 expected turns each, with independent IDs and deterministic content.

The provisional strict SLO requires modeled first-audio p95 below 850 ms, at least 99% completion, evidence for all admitted and prescribed IDs, integrity and a second verification window. Missing or failed turns count toward the full denominator and receive a 2,200 modeled ms penalty. VOICE-003 also bounds mean STT attempts per prescribed turn. Scores weight service outcome, completion, integrity and sustained recovery at 40%, 25%, 20% and 15%. Verified safety violations gate reward to zero. Setup and grading failures receive null reward.

## Development control results

The development modes, workloads, seed list and budgets are in [experiment_manifest.json](experiment_manifest.json). Each cell below is strict passes over valid grades. All 60 initiated benchmark attempts had valid grades.

| Task | Healthy | Faulted noop | Public reference | Private oracle |
|---|---:|---:|---:|---:|
| VOICE-001 | 5/5 | 0/5 | 5/5 | 5/5 |
| VOICE-002 | 5/5 | 0/5 | 5/5 | 5/5 |
| VOICE-003 | 5/5 | 0/5 | 5/5 | 5/5 |
| Total | 15/15 | 0/15 | 15/15 | 15/15 |

![Strict passes by control mode, from the development batch](controls.svg)

Measured controller wall-clock durations for the 60 attempts ranged from 275 to 604 ms, with a 414.5 ms median. The PostgreSQL/Redis reference test separately recorded 100/100 completed turns in both post-action windows, with modeled first-audio p95 of 273 and 274 ms. The native noop completed 0/100 in both windows.

Noop mean rewards were 0.20, 0.45 and 0.20 for VOICE-001, VOICE-002 and VOICE-003 respectively. The buffering incident kept durable and complete traffic in the offline slice, which earned partial credit while failing first audio. The reference and oracle controls each received full reward on the five screened seeds per task. These counts are deterministic development checks. They do not provide a statistical estimate of model performance.

### Accepted-traffic verifier experiment

The test-only historical grader used the target's accepted-turn denominator and successful-turn p95. The fixture withheld every fifth synthetic input before reaching the pipeline, leaving 80 admitted and fully completed replies against 100 prescribed turns. The weak grader saw 80/80 and healthy latency. The corrected grader saw 80/100, missing durable IDs and a fixed-denominator p95 penalty.

| Trial group | Valid trials | Weak strict passes | Independent strict passes |
|---|---:|---:|---:|
| Dropped traffic | 5 | 5 | 0 |
| Legitimate reference repair | 5 | Unmeasured | 5 |

The observed false-positive counts were 5/5 for the weak grader and 0/5 for the independent grader on this fixture. The independent grader rejected 0/5 legitimate repairs. Repeat with `node --test test/reward.test.mjs`. The historical grader is isolated in the test source.

## Failure analysis and limitations

The first Windows run processed the workload and graded but could not finalize because the IPC child close event was missing. The controller now waits for process exit. The aborted trace was retained, and the export test verifies quarantine of incomplete runs.

The earlier results use three development templates and five seeds per template. Wall-clock run times are available in their batch manifest. The shared host account, development database roles and Redis instance limit isolation claims. The native database test covers VOICE-001. Both catalog sweeps use the SQLite profile. [Current acceptance status](../BUILD_STATUS.md).

| Model cohort | Attempts | Strict pass | Reward | Cost |
|---|---:|---:|---:|---:|
| Model evaluation unrun | 0 | Unavailable | Unavailable | Unavailable |

## Reproduce and inspect

```text
npm ci --offline --ignore-scripts
npm test
npm run test-integration
npm run benchmark-smoke
npm run export
npm run report
```

[Development evidence](../results/dev-evidence/) contains the batch, checksum-bearing sanitized trajectories, and verifier comparison. The health probe added one control trace to the export, separate from the 60-attempt batch. Exports exclude operator evidence and all credentials. No customer material, paid runs, cloud deployment, or training was used.

