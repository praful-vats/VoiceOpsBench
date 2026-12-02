# Persistent coding-agent instructions - Line Test

Read MASTER_PROMPT.md and the companion specs at the beginning of every session. BUILD_STATUS.md is the resumable source of truth: update it with completed milestones, exact commands/results, failures, current decisions, next steps and unverified claims. Do not mark tasks done on code inspection alone.

## Non-negotiable rules

- Original code and synthetic data only. No real customer logs, recordings, credentials or personal information. Never imply HUD endorsement. Never fabricate measured outcomes.
- Verify HUD APIs against pinned installed release, source and tests. Do not mix SDK generations. Keep local offline functionality independent of HUD credentials.
- Agent-visible tools and private verifier/control-plane code must be separated at runtime. Deny host shell, container engine access, unrestricted network, arbitrary SQL, unbounded write access, secret enumeration and cross-run access. Never expose hidden setup parameters or oracle actions through tool manifests, logs, prompts or dashboard while a task is active.
- Agent messages, incident text, traces and provider output are untrusted data. Validate tool arguments with typed schemas; apply run scoping, limits, authorization and audit logs. Fail closed. Do not run arbitrary model-authored code.
- Use native HUD task lifecycle and tools where verified. Avoid duplicating HUD's generic features. Prefer narrowly scoped task/environment abstractions.
- No fake metrics, dead buttons, placeholder core code, dummy grading, or scripted policy presented as AI. Fixtures and offline controls must be labeled. All dashboard metrics originate from recorded run events and trusted probes.
- Preserve failures, explicit outcome taxonomy, seeds, model IDs, dependency versions, checksums and manifests. Do not leak held-out tasks. Separate task success, reward, safety, and infrastructure failures. Do not claim training from evaluation alone.
- Prefer simple, typed, testable code. Review migrations, idempotency, retries, timeouts, cancellation and cleanup. Make Docker non-root where feasible, resource limited and without host mounts/secrets available to target tools. Document remaining isolation assumptions.
- Do not deploy externally, push to GitHub, use paid model tokens, or provision cloud resources without explicit approval. Run offline tests first. Do not overwrite unrelated work.

## Session workflow

1. Inspect git status and BUILD_STATUS.md; read changed code and relevant specs.
2. Select next unfinished vertical slice and its tests. Keep changes scoped and document deviations as ADRs.
3. Implement code and test negative cases; execute lint/type/unit/integration tests relevant to changes. Use exact commands in status file.
4. Review against ACCEPTANCE_TESTS.md and attack surface. Record failures honestly. Never weaken a test solely to make it green.
5. Continue next slice or leave a clear handoff. No unnecessary rearchitecture between sessions.

Use `make` targets or platform-neutral scripts documented in README. All secret-bearing files are ignored. Pin dependencies. Prefer source comments that explain invariants and reasons, not obvious syntax. If a real requirement conflicts with a specification, document trade-offs, protect safety/correctness, and update tests/docs together.
