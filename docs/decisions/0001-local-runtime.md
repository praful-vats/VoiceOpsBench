# 0001. Runtime, trust and storage at the development checkpoint

Status: accepted for the tested development profiles. Production stack pending.

Node 25.9.0 provides a runnable dependency-free environment in this Windows sandbox. Python 3.12, uv, Docker and registry access were unavailable. A pgAdmin-embedded Python 3.13.2 could parse the HUD code with the Python 3.12 grammar. This is insufficient for installing or testing the pinned HUD SDK. The temporary Node implementation supports the research semantics while the specified FastAPI/Pydantic/Compose integration remains pending.

The SQLite profile has a fresh database and child process per run. A second profile executes real PostgreSQL writes with transactions and maintains live Redis session state. PostgreSQL 17.4 and Redis 3.0.504 ran on fresh local test ports. Windows `pg_ctl start` failed its restricted-token operation, so the integration harness starts `postgres.exe` directly. The old Redis build is evidence of interoperability for this test and does not establish a supported production dependency.

The controller owns workload IDs, configuration authority, grades and artifacts. A child processes frames and observes run-scoped state. The verifier uses a separate PostgreSQL login with SELECT-only table privileges, and checks Redis live session continuity. The development target process shares the host account, the PostgreSQL role grants are shared across run schemas, and Redis uses a single credential. Application-level scoping assumes trusted target code. See [SECURITY.md](../../SECURITY.md).

Provider latencies are virtual milliseconds from seeded operations. Controller elapsed time is measured wall-clock time. Grade components use independent workload counts, durable ordered frame evidence, protected sessions and two distinct verification windows. Missing or ungradeable evidence has a null reward and an infrastructure outcome. Blocked tool attempts are audited separately.

Only the controller writes run manifests and append-only JSONL. Checksums, outcome consistency, exact and near-duplicate labels, quarantine and redaction support export auditability. A supported HUD environment may call the bounded tool gateway; its runtime must preserve separate verifier authority before hosted execution. Offline controls use no model calls. Paid experiments, external provisioning and publishing require owner authorization.

