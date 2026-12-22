---
name: minimal-implementation
description: Always use when evaluating or implementing a solution. Prefer existing project capabilities and minimal complete changes without weakening correctness or quality.
id: minimal-implementation
version: 1.0.0
category: core
purpose: Minimize unnecessary code and dependencies without weakening correctness, safety, or approved scope.
triggers: [implementation, refactoring, solution-selection]
exclusions: []
prerequisites: [skill:framework-operating-contract]
outputs: [minimal-scope-implementation]
conflicts: []
context:
  priority: always
  estimated_tokens: 800
sources:
  - repo: https://github.com/DietrichGebert/ponytail
    concepts: [need-first, reuse-before-build, dependency-restraint, YAGNI]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [code-simplification]
---

# Minimal Implementation

Apply a minimality ladder:
1. Confirm the requested behavior is needed and in approved scope.
2. Reuse an existing project capability or established pattern.
3. Prefer standard-library or platform-native functionality when suitable.
4. Before adding a dependency or building a new utility, invoke technical-research when the choice is non-trivial: search existing project capabilities and maintained solutions, then compare license, maintenance, compatibility, and dependency cost.
5. Reuse an existing dependency before introducing a new one.
6. If new code is necessary, implement the smallest complete solution.

Minimal does not mean incomplete. Preserve trust-boundary validation, authorization, privacy, data integrity, error handling, accessibility, required observability, and acceptance criteria. Do not delete tests or constraints to make a change smaller.

Avoid speculative abstractions, generic frameworks, optional configuration, duplicate helpers, and unrelated cleanup. If a simpler approach materially changes extensibility or operational risk, state the trade-off.
