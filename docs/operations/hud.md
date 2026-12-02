# HUD compatibility checkpoint

Reviewed 2026-11-29 against [HUD SDK v0.6.24, commit 29529e155591297d86ee233fdfe7e764b096abdf](https://github.com/hud-evals/hud-python/releases/tag/v0.6.24) and the [PyPI release](https://pypi.org/project/hud/0.6.24/). The listed wheel SHA-256 is `2c3138aad3ddd799ff82360723ee5eb6301085138c8766a6166649aa258ccb4d`. The integration includes a dependency lock. Windows denied the managed Python 3.12 interpreter when checking the integrated checkpoint on 2026-12-01. See [build status](../../BUILD_STATUS.md).

The SDK exposes the task declaration, start/grade control channel, and MCP capability through its v6 APIs. `env.py` uses the registered async generator lifecycle, an explicit FastMCP capability, and a structured `Grade`. The proof has a single active synthetic probe, scoped by a random per-task reference, and publishes no shell/file capability. The development incident adapter invokes the same independent controller through a fixed-protocol subprocess. The Node bridge has its own end-to-end test. SDK installation, native MCP transport execution, and real model evaluation remain separate verification steps.

The [environment reference](https://docs.hud.ai/v6/reference/environment) and [capability guide](https://docs.hud.ai/v6/reference/capabilities) cover the APIs used. The [runtime reference](https://docs.hud.ai/v6/reference/runtime) documents local Docker Compose placement via `RuntimeConfig`, optional handoff to an independent verifier, and hosted and external-runtime options. That documentation establishes API availability. Actual image build, Compose lifecycle, and platform deployment are separate tests. A hosted harness must preserve the explicit no-shell boundary and the independent verifier account and network separation before real evaluation.

The incident entry point is `incident_env.py`, with a concrete development task in `incident_tasks.py`. It exposes only the scoped `voiceops_tool`; the private verifier stays in the controller and no model-authored code is executed. Use `uv run hud serve incident_env.py` after the smoke proof runs. Apply a diagnosis and safe change through MCP, then verify a real run ID and grade against the local run manifest.

## Resume the native smoke test

Run in `integrations/hud` on a Python 3.12 host with uv:

```text
uv sync --locked
uv run hud --version
uv run hud serve env.py
```

The `hud serve` command above comes from HUD's v6 environment reference. Before enabling a model harness, inspect `hud task --help` in the installed release. Through the native task control channel, start the task, list the MCP capability, call it with the reference from the prompt, and grade. Assert a structured reward of 1 after the tool call and a separate rollout with reward 0 after a stale reference or omission. Preserve the native trace, compare the published manifest to the tool allowlist, and test that active state clears on cancellation. This installed-SDK sequence has **not run** in this workspace.

To check the full incident through the pinned SDK, stop the smoke server, then run the offline reconciliation harness from the same directory:

```text
uv run --locked python verify_native.py --artifact-root ../../results/local/hud-native-fresh
```

Choose a fresh artifact directory for each attempt. The harness runs VOICE-001 reference and faulted noop controls and compares each SDK grade with the independently recorded incident manifest. A successful pair writes `grade-reconciliation.json`.

No key, paid model, remote runtime, publication, or cloud deployment was used. None is required by the local Node benchmark controls.

