# Contributing

Read [AGENTS.md](AGENTS.md), [MASTER_PROMPT.md](MASTER_PROMPT.md) and [BUILD_STATUS.md](BUILD_STATUS.md) before advancing a phase. Keep all development inputs synthetic and record exact commands and outcomes. Keep unrun tests and external release gates explicit.

Run `npm run check` and `npm test` for offline changes. Run `npm run test-integration` for storage and lifecycle changes. For a grader change, repeat the affected healthy, faulted noop, reference, oracle and adversarial controls and preserve the old evidence. Review public tools, artifact schemas and exported fields together whenever their interfaces change.

A new task needs meaningful seeded variation, actual faulty service behavior, at least one safe remedy through public tools, independent outcome and invariant checks, a task card and positive and negative controls. Keep private evaluator material separate from the public source, test suite, API and demo.

