# Trajectories and evidence

A run directory has a public `trajectory.jsonl`, a controller manifest and a private `operator` area. Events have UUIDs, a run identifier, a strictly contiguous sequence, an ISO 8601 observation timestamp, and a monotonic offset. Tool requests and results share an internal call ID. A cancellation, infrastructure failure, or agent timeout can leave a call incomplete; other terminal states require matched calls.

The JSON Schema files in [schemas](../../schemas/) describe the envelope and manifest. Runtime validation also checks event order, unique IDs, legal lifecycle transitions, result linkage, checksums, redaction, and terminal outcome consistency. `npm run export` writes a new versioned archive directory containing JSONL, lineage, split membership, a checksum manifest and quarantine records. Each exported run includes a public manifest and events.

Exact duplicate markers use canonical event content after removing timestamps and generated call identifiers. A coarser fingerprint compares task, mode, tool names, outcome and reward. Both leave original records intact. Fingerprint families are useful for manual review and retain near-duplicate false positives.

Exports include development runs, failures, controls and negative cases. No train or test rows were generated. Keep future held-out drafts and manifests in evaluator-managed storage. The current dataset contains deterministic local policies, API or bridge actions and control runs. Model trajectories, consumer training schema validation and dataset training readiness remain pending.

