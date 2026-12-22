---
name: refactoring
description: Improve internal structure while preserving observable behavior.
id: refactoring
version: 1.0.0
category: implementation
purpose: Improve internal structure while preserving externally observable behavior and approved scope.
triggers: [approved-refactor, complexity-reduction, duplication-removal, maintainability-change]
exclusions: [feature-work-disguised-as-refactor]
prerequisites: [condition:approved-task, skill:codebase-understanding]
outputs: [refactored-code, behavior-preservation-evidence]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1200
sources:
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [code-simplification, refactoring]
  - repo: https://github.com/obra/superpowers
    concepts: [small-safe-refactoring]
  - repo: https://github.com/mattpocock/skills
    concepts: [codebase-design, deep-modules]
---

# Refactoring

1. State the structural problem and why it matters; do not use vague cleanliness as the sole justification.
2. Identify observable behavior and existing tests/contracts that must remain unchanged.
3. Establish a baseline with focused tests or other evidence before structural edits.
4. Make one cohesive structural change at a time: clarify module interfaces and seams, increase useful depth behind stable interfaces, reduce duplication, improve naming, or isolate responsibilities.
5. Avoid mixing feature behavior changes with refactoring unless the approved task explicitly combines them.
6. Re-run relevant checks after each meaningful change and compare behavior against baseline.
7. Apply a deletion test where useful: if the module disappeared, would callers need to absorb complexity or duplicate behavior? Report structural improvement, behavior-preservation evidence, and remaining debt.

## Guardrails
Do not introduce abstractions without a demonstrated seam or reuse need. Do not reformat or reorganize unrelated files. Do not remove behavior or tests to make the code look simpler.
