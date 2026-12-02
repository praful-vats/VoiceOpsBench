# ADR 0002 — Catalog and console integration

## Decision

Apply the 0.2 catalog extension to the existing development checkpoint. Keep the existing loopback console and local Node test workflow for this checkpoint. Carry the original Python and container runtime requirements forward in the release gates.

## Reasons and trade-offs

The extension brings 17 executable incidents and their tests without replacing the dashboard, HUD lock, historical evidence or original specifications. The merged build passed both the Node test suite and the isolated PostgreSQL/Redis check. The full catalog was verified with SQLite. The additional 17 incidents use behavior implemented for that profile.

The browser console can render the project's real runs with the existing HTTP server and needs no package installation. Its replay uses recorded event timestamps. Next.js, Playwright project integration and the remaining console features are still required for the original UI gate.

The target worker and controller use separate processes under one local OS account. Private evaluator manifests, production isolation and remote execution are release work. See the [acceptance status](../../BUILD_STATUS.md).
