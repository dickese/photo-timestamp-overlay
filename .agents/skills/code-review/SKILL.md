---
name: code-review
description: Independently review diffs for spec fidelity, correctness, and quality.
id: code-review
version: 1.0.0
category: quality
purpose: Independently assess changes against approved scope, correctness, project constraints, and verification evidence.
triggers: [review-requested, implementation-ready-for-review]
exclusions: []
prerequisites: [condition:implementation-output]
outputs: [severity-ranked-findings, review-verdict]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1200
sources:
  - repo: https://github.com/obra/superpowers
    concepts: [requesting-code-review, receiving-code-review]
  - repo: https://github.com/mattpocock/skills
    concepts: [code-review]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [code-review-and-quality, code-simplification]
---

# Code Review

Review the actual diff and evidence, not only the implementer's summary.

1. Confirm the change maps to approved scope and acceptance criteria.
2. Review spec fidelity separately from engineering quality: first check whether the diff implements the originating requirement/acceptance criteria; then assess maintainability, project conventions, and material design smells.
3. Inspect correctness, edge cases, regressions, data integrity, and failure behavior.
4. Evaluate readability/simplicity, architecture and module boundaries, security, and performance where relevant. Do not duplicate specialist reviews when a risk-specific skill is selected; coordinate findings into one review result.
5. Inspect authorization, security, privacy, concurrency, compatibility, and operational impact where relevant.
6. Check maintainability and project conventions. Avoid style-only preferences unless they violate an established convention or materially harm clarity.
7. Assess test quality and whether verification evidence supports the claims.
8. Order findings by severity and include file/line, impact, rationale, and actionable remediation.
9. State explicitly when no material findings were found, and note unverified areas.

Do not silently expand scope. Review feedback is a proposal; changes to approved scope or architecture require human approval. Do not accept based on a successful executor status alone.
