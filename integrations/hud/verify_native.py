"""Run a model-free HUD rollout and reconcile it with the local verifier."""

import argparse
import asyncio
import hashlib
import json
import os
import re
from importlib.metadata import version
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def load_verified_manifest(root: Path, run_id: str) -> tuple[dict, bytes]:
    require(str(UUID(run_id)) == run_id, "Invalid verifier run ID.")
    folder = root / "runs" / run_id
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    trajectory = (folder / "trajectory.jsonl").read_bytes()
    probes = (folder / "operator" / "probes.json").read_bytes()
    hashes = manifest["artifact_sha256"]
    require(manifest["run_id"] == run_id, "Verifier run identity does not match.")
    require(manifest["status"] == "COMPLETED", "Independent verification did not complete.")
    require(hashes["trajectory.jsonl"] == hashlib.sha256(trajectory).hexdigest(), "Trace checksum mismatch.")
    require(hashes["operator/probes.json"] == hashlib.sha256(probes).hexdigest(), "Probe checksum mismatch.")
    evidence = json.loads(probes)
    require(evidence["run_id"] == run_id, "Probe identity does not match.")
    for phase in ("verification", "sustain"):
        window = evidence["windows"][phase]
        require(len(set(window["expected_turn_ids"])) == 100, f"Missing prescribed IDs for {phase}.")
        require(window["metrics"] == manifest["metrics"][phase], f"Manifest disagrees with {phase} evidence.")
    return manifest, trajectory


async def verify(root: Path, seed: int) -> None:
    sdk = version("hud")
    require(sdk == "0.6.24", f"Expected HUD 0.6.24, found {sdk}.")
    root.mkdir(parents=True, exist_ok=False)
    native_traces = root / "hud-traces"
    native_traces.mkdir()
    os.environ["HUD_TRACE_DIR"] = str(native_traces)
    os.environ["VOICEOPSBENCH_ARTIFACT_ROOT"] = str(root)
    os.environ["VOICEOPSBENCH_STORAGE"] = "sqlite"

    from fastmcp import Client
    from hud import Run
    from hud.agents import Agent
    from incident_env import voice_incident

    class Control(Agent):
        def __init__(self, repair: bool):
            super().__init__()
            self.repair = repair
            self.operations: list[str] = []

        async def __call__(self, run: Run) -> None:
            reference = re.search(r"using run reference ([0-9a-f]{32})\b", run.prompt_text)
            require(reference is not None, "Native task did not return a run reference.")
            binding = run.client.binding("tools")
            address = urlsplit(binding.url)
            require(address.scheme == "http" and address.hostname == "127.0.0.1", "Expected local MCP.")
            async with Client(binding.url) as client:
                names = {tool.name for tool in await client.list_tools()}
                require(names == {"voiceops_tool"}, "Unexpected MCP tool surface.")

                async def call(operation: str, args: dict):
                    response = await client.call_tool("voiceops_tool", {
                        "reference": reference.group(1), "name": operation, "arguments": args,
                    })
                    payload = response.data
                    require(isinstance(payload, dict) and payload.get("ok") is True,
                            f"The remediation tool call failed: {operation}.")
                    self.operations.append(operation)
                    return payload["result"]

                metrics = await call("get_metrics", {})
                require(metrics["accepted"] == 100 and metrics["completed"] == 0,
                        "The TTS outage was not reproduced in the baseline.")
                if self.repair:
                    tts = await call("inspect_config", {"service": "tts"})
                    backup, = [name for name, weight in tts["values"]["weights"].items() if weight == 0]
                    await call("set_provider_weight", {
                        "service": "tts", "provider": backup, "weight": 100,
                        "expected_revision": tts["revision"],
                    })
            run.trace.content = "Applied the bounded TTS repair." if self.repair else "Observed the outage."

    outcomes = []
    for repair in (True, False):
        agent = Control(repair)
        task = voice_incident(task_id="VOICE-001", seed=seed)
        job = await task.run(agent)
        require(len(job.traces) == 1, "HUD did not return one rollout trace.")
        hud_trace = job.traces[0]
        grade = hud_trace.grade
        require(grade is not None and not grade.is_error, "HUD did not return a valid grade.")
        run_id = grade.info["run_id"]
        manifest, trajectory = load_verified_manifest(root, run_id)
        require(manifest["mode"] == "hud_control" and manifest["task_id"] == "VOICE-001" and manifest["seed"] == seed,
                "Verifier manifest does not describe this HUD control.")
        require(manifest["strict_pass"] is repair, "Control outcome differs from the expected strict grade.")
        require(grade.reward == manifest["reward"], "HUD reward differs from independent verifier reward.")
        for key in ("outcome", "strict_pass"):
            require(grade.info[key] == manifest[key], f"HUD {key} differs from the independent verifier.")
        require(grade.info["components"] == manifest["grade"]["components"], "HUD grade components differ.")
        require(hud_trace.trace_id is not None, "HUD did not return a trace ID.")
        trace_id = UUID(str(hud_trace.trace_id))
        trace_name = trace_id.hex + ".jsonl"
        trace = (native_traces / trace_name).read_bytes()
        require(bool(trace.strip()), "Native HUD trace is empty.")
        recorded = [json.loads(line) for line in trajectory.splitlines()]
        require([item["payload"]["name"] for item in recorded if item["kind"] == "tool_requested"] == agent.operations,
                "Independent trace does not match the actual MCP tool calls.")
        outcomes.append({
            "control": "reference" if repair else "negative_control", "run_id": run_id,
            "hud_trace_id": str(trace_id), "hud_trace_sha256": hashlib.sha256(trace).hexdigest(),
            "verifier_trajectory_sha256": hashlib.sha256(trajectory).hexdigest(),
            "hud_reward": grade.reward, "verifier_reward": manifest["reward"],
            "strict_pass": manifest["strict_pass"], "outcome": manifest["outcome"],
        })
    receipt = {"hud_version": sdk, "task_id": "VOICE-001", "seed": seed, "controls": outcomes}
    (root / "grade-reconciliation.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifact-root", type=Path, required=True, help="Fresh private artifact directory.")
    parser.add_argument("--seed", type=int, default=11)
    arguments = parser.parse_args()
    asyncio.run(verify(arguments.artifact_root.resolve(), arguments.seed))
