---
name: incremental-implementation
description: Implement approved changes in coherent slices with continuous verification.
id: incremental-implementation
version: 1.0.0
category: implementation
purpose: Deliver approved changes in coherent, reviewable slices while preserving task scope and continuous verification.
triggers: [approved-implementation-task, multi-step-code-change]
exclusions: [discussion-only, research-only, docs-only]
prerequisites: [condition:approved-task, skill:codebase-understanding]
outputs: [implementation-slices, change-evidence]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1300
sources:
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [incremental-implementation, thin-vertical-slices]
  - repo: https://github.com/obra/superpowers
    concepts: [executing-approved-plan, small-feedback-loops]
---

# Incremental Implementation

1. Re-read approved scope, acceptance criteria, write ownership, and dependencies.
2. Inspect existing code and contracts before editing. Use codebase-understanding when the relevant path is not already known.
3. Order work into coherent internal slices. These are steps within the framework task unless they independently satisfy task-model.md boundaries.
4. Implement one slice at a time, preserving a runnable or inspectable state where practical.
5. Select TDD when behavior is testable; otherwise use the most appropriate validation method.
6. Review each slice for scope drift, duplicated logic, and violations of project conventions.
7. Run focused checks before moving to broader integration checks.
8. Keep changes within assigned write scope. Coordinate shared files through the framework orchestrator.
9. Report completed slices, changed surfaces, verification evidence, and blockers.

## Guardrails
Do not create a separate task or commit for every slice unless project policy or an independently useful boundary requires it. Do not silently change approved design. Do not dispatch subagents or parallel work outside framework orchestration.
