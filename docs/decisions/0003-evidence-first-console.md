# ADR 0003 — Incident evidence in the console

The console opens on a recorded incident with a repair and an equivalent faulted noop. It uses a dark schematic, an ordered run trace and a measured outcome plot. The palette and square geometry follow the supplied telemetry and editorial references.

`GET /v1/recordings` and `GET /v1/recordings/{run_id}` serve completed development controls from the bundled sanitized export. The API checks the export checksum and each returned trace. It selects the first development seed and requires a shared instance, runtime and grader for the two control modes. Local runs still use the operator-authorized run routes and server-sent events.

The board's arrows describe the request path. Per-stage error counts come from recorded target tool responses and are labeled as baseline evidence. Verification and sustain show independent end-to-end results. Missing stage samples stay unavailable. The static chart uses workload windows on the horizontal axis and recorded modeled first-audio p95 on the vertical axis. Replay applies a single event cursor to the board, plot, timeline and verdict.
