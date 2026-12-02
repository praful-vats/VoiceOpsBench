# Start here - Line Test build kit

This is a specification bundle, not an implemented application. Copy these files into a new repository and give your coding agent the launch instruction below. The goal is a defensible research engineering project, not a claim that model experiments or HUD deployment have already happened.

## Recommended workflow

1. Create a local empty Git repository (or use a new branch in an empty project). Copy every file in this folder into its root.
2. Install Git, Docker with Compose, Python 3.12, uv, Node LTS and a supported package manager. On Windows, Docker Desktop with WSL2 is a practical option; use the environment your coding agent can access. Check prerequisites before building. Do not paste credentials into prompts.
3. Open the folder in Codex, Claude Code or Cursor with terminal/filesystem access. Start with the launch instruction. Keep AGENTS.md and the specs present throughout sessions. In Claude Code, if AGENTS.md isn't automatically read, add CLAUDE.md containing a reference to AGENTS.md or explicitly instruct it to read the file each session.
4. Make the first milestone one complete real incident; don't prioritize all 20 scenarios or UI polish first. Inspect actual test output. Require a native HUD proof early. Resume from BUILD_STATUS.md in future sessions.
5. Only after offline controls pass, configure HUD/model credentials through a local ignored .env or documented secret manager. Authorize a small evaluation budget explicitly. Never publish API keys, run-scoped secrets or private held-out inputs. Review the README and artifacts before publishing.

## Launch instruction (paste into your coding agent)

Read MASTER_PROMPT.md, AGENTS.md, ARCHITECTURE.md, BENCHMARK_SPEC.md, RESEARCH_PROTOCOL.md, UI_SPEC.md and ACCEPTANCE_TESTS.md in the root of this repository. You are responsible for implementing Line Test end to end, not just proposing it. Verify the installed environment and official current HUD SDK APIs, create a resumable BUILD_STATUS.md, then implement and test the first vertical slice before expanding. Use actual services, synthetic workloads, independent trusted grading and real recorded trajectories. Build according to the full specifications; do not fabricate data, results, integration or deployment. Work autonomously in reversible local steps, run tests after each phase, document decisions and blockers, and ask for approval only for spending money, publishing, external deployment, secrets or destructive changes. Continue to the release gates where possible; if interrupted, leave exact next steps and evidence. Start implementing now.

## Resume instruction

Read AGENTS.md, BUILD_STATUS.md and all relevant specification files. Inspect the actual repository and verify the last claimed milestone with tests. Continue the next unfinished vertical slice, preserving security and research contracts. Update status with actual commands and results. Do not regenerate the project or replace working code unnecessarily.

## Final review instruction

Perform an independent release audit against ACCEPTANCE_TESTS.md. Run the feasible tests from a clean environment. Review hidden-state leakage, isolation, reward hacking, invalid-run classification, trajectory quality, live UI behavior, measured-versus-simulated claims, dependencies, costs and secret handling. Fix defects, rerun affected checks and report PASS/FAIL/NOT RUN with exact evidence and remaining risks. Do not claim completion based on scaffold or code inspection alone.

## Official SDK references (verify exact current API at implementation time)

- https://github.com/hud-evals/hud-python
- https://docs.hud.ai/
- https://github.com/hud-evals/skills/tree/main/skills/write-hud-environment
- https://github.com/SREGym/SREGym (related work; distinguish the voice-infrastructure focus)

The SDK's current public README describes `hud` as its package name and native template/capability lifecycle. Its version and runtime compatibility are not tested by this specification bundle; the implementing agent must verify them. No actual source code, services, run results, cloud account, or paid API calls are included here. All benchmark thresholds and implementation targets are proposed and must be calibrated or documented as changed before experiments.
