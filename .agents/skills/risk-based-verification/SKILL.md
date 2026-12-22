---
name: risk-based-verification
description: Select proportionate verification and evidence based on task risk.
id: risk-based-verification
version: 1.0.0
category: quality
purpose: Choose verification proportional to potential impact, uncertainty, blast radius, and reversibility.
triggers: [task-verification, acceptance-review]
exclusions: []
prerequisites: [condition:approved-task]
outputs: [verification-profile, evidence, residual-risk]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1200
sources:
  - repo: https://github.com/obra/superpowers
    concepts: [verification-before-completion]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [testing, quality-gates, browser-testing]
  - repo: https://github.com/affaan-m/ECC
    concepts: [verification-loops, security-checks]
---

# Risk-Based Verification

1. Assess impact, likelihood, uncertainty, blast radius, reversibility, data integrity, security/privacy, and user visibility.
2. Assign low, medium, high, or critical risk with a concise rationale. Use the framework verification specification as authority.
3. Select deterministic checks mapped to acceptance criteria: project-pinned build/type/lint checks, focused tests, relevant suite, integration/contract checks, browser/device checks, security review, or independent review.
4. Inspect the command definition and target environment before running checks. Run tests only against local or dedicated test resources; stop if configuration points to shared or production data/services. Run only checks relevant to the changed surface and risk. UI visual checks apply when UI changes or acceptance asks for them.
5. Record exact commands, results, evidence references, environment limits, and checks not run.
6. Keep the task in review until required evidence and acceptance policy are satisfied.
7. Report residual risk and distinguish observed facts from assumptions. Do not impose an upstream coverage threshold or command list unless the project has adopted it; follow project-pinned checks and thresholds.

A successful runtime run is not task acceptance. Never claim a check passed if it was not executed. Do not broaden verification into unrelated cleanup.
