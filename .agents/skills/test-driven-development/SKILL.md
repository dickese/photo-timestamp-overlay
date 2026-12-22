---
name: test-driven-development
description: Use red-green-refactor for meaningful, testable behavior changes.
id: test-driven-development
version: 1.0.0
category: implementation
purpose: Apply a proportionate red-green-refactor feedback loop to behavior changes.
triggers: [new-behavior, bug-fix, refactor-with-behavior-risk, testable-logic]
exclusions: [docs-only, copy-only, pure-visual-adjustment-with-no-testable-logic, generated-artifact-only]
prerequisites: [condition:approved-task, skill:codebase-understanding]
outputs: [tests, implementation, test-evidence]
conflicts: [minimal-implementation]
context:
  priority: conditional
  estimated_tokens: 1300
sources:
  - repo: https://github.com/obra/superpowers
    concepts: [red-green-refactor, verify-test-failure, minimal-passing-change]
  - repo: https://github.com/mattpocock/skills
    concepts: [tdd]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [test-driven-development]
---

# Test-Driven Development

Use TDD when the task changes observable behavior and a meaningful test can be written. Follow project conventions and the approved verification profile. Do not force a unit test where integration, contract, browser, manual visual, or documented validation is the appropriate proof.

1. Identify one behavior from approved acceptance criteria.
2. Add or adapt the smallest meaningful test.
3. Run it and confirm it fails for the expected behavioral reason. Fix setup/syntax failures first.
4. Implement the smallest change satisfying behavior without weakening constraints.
5. Run the focused test and confirm it passes.
6. Refactor only when it improves clarity without expanding scope; keep tests green.
7. Run the broader relevant suite selected by the task risk profile.

For docs-only, pure visual, generated, or configuration-only changes, choose an appropriate validation method instead of inventing a test. For prototypes or legacy code where test-first is impractical, explain why and establish strongest feasible regression evidence.

Record commands, outcomes, environment limitations, and test names. A test not run is not passing. Do not report a green suite when only a focused test ran.
