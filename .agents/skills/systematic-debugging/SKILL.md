---
name: systematic-debugging
description: Diagnose failures from evidence, isolate root causes, and prevent regressions.
id: systematic-debugging
version: 1.0.0
category: implementation
purpose: Diagnose failures from evidence, isolate root causes, and prevent recurrence.
triggers: [bug-report, failing-test, runtime-error, unexpected-behavior, regression]
exclusions: [new-feature-with-no-observed-failure]
prerequisites: [condition:approved-task]
outputs: [reproduction, root-cause, fix, regression-evidence]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1400
sources:
  - repo: https://github.com/obra/superpowers
    concepts: [systematic-debugging, root-cause-before-fix]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [debugging-and-error-recovery]
---

# Systematic Debugging

1. Preserve symptom: exact error, observed/expected behavior, environment, recent changes, reproduction steps.
2. Reproduce a reliable failing case. If impossible, gather targeted logs/telemetry and state uncertainty.
3. Localize the smallest failing boundary. Inspect callers, state, inputs, outputs, and relevant dependencies.
4. Form plausible hypotheses and choose the cheapest discriminating experiment.
5. Test one hypothesis at a time; avoid speculative multi-file edits.
6. Distinguish root cause from downstream symptoms and environmental noise.
7. Fix within scope. Do not hide errors, weaken assertions, or broaden scope without approval.
8. Add a regression test or other durable check appropriate to the failure.
9. Re-run reproduction, focused checks, and broader risk-selected checks.
10. Report root cause, files changed, evidence, residual uncertainty, and out-of-scope findings.

Do not randomly edit code, repeatedly retry the same failed command, or change dependencies without evidence.
