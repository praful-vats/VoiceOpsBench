# Security and trust model

Line Test is a bounded-tool environment. The local implementation assumes trusted source, operator, OS account, and built-in target process. Reports from callers and tools are treated as data. The tool interface gives the evaluated agent only bounded inspection and revision-checked configuration operations for one active run.

| Boundary | Mechanism | Verified scope |
|---|---|---|
| Agent to tools | Closed operation names and field schemas, optimistic revision checks, idempotency, action budget, bounded output and audited denials | Node tests and development bridge |
| Target to control plane | Private parent/child IPC; verifier and evidence owned by the controller; provider model credentials excluded from the target environment | Local process separation under one Windows account |
| Persistent state | Fresh SQLite file per run or runtime-generated PostgreSQL schema and Redis key prefix; PostgreSQL verifier role has SELECT access | Both local storage profiles; native verifier-role write denial |
| Dashboard API | Loopback bind, bearer authorization in operator mode, read-only default, path allowlist, request and stream quotas | HTTP lifecycle, event replay and cancellation tests |
| Export | Run ID and hash checks, tool call/result pairing, bounded fields and redaction, duplicate labels, quarantine | Synthetic development traces |

Development PostgreSQL roles are shared across run schemas. Redis authentication applies to the dedicated local instance, and isolation depends on the private controller and target implementation enforcing prefixes. The Windows child process has the same account permissions as the parent. Production deployment requires stronger database, network, OS and resource isolation, a supported patched Redis release, and independent attempts to reach each private boundary. No host, filesystem, SQL, arbitrary URL, Docker or grader capability is registered for an agent.

The public benchmark includes transparent development task behavior and development seeds. An evaluator must retain its held-out manifests separately and review model exposure. Published or shared trajectories should come from the export pipeline. Do not share raw operator files, configuration secrets, local data directories, credentials or recording material.

Send vulnerability reports privately to the repository owner once a verified contact channel is available. Include the version, affected boundary, exact evidence, and synthetic reproduction. Do not send credentials or live incident data.

