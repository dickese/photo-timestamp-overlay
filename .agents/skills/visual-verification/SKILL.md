---
name: visual-verification
description: Verify changed UI against approved visual and interaction acceptance criteria.
id: visual-verification
version: 1.0.0
category: quality
purpose: Verify changed user interfaces against approved visual and interaction acceptance criteria.
triggers: [ui-changed, visual-acceptance-criteria, visual-regression-review]
exclusions: [backend-only, no-visible-ui-change]
prerequisites: [condition:approved-task]
outputs: [visual-evidence, ui-findings]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1100
sources:
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [browser-testing-with-devtools, frontend-quality-gates]
  - repo: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
    concepts: [visual-design-checklists]
---

# Visual Verification

1. Confirm which screens, routes, states, viewports, and interactions are in approved scope.
2. Run the application using the project's documented workflow and representative data.
3. Inspect initial, loading, empty, success, error, disabled, and responsive states relevant to the change.
4. Compare implementation with approved design references, tokens, and acceptance criteria.
5. Check layout overflow, hierarchy, typography, spacing, contrast, focus, and interaction feedback.
6. Capture reproducible evidence (route, viewport/device, state, and screenshot/reference).
7. Report deviations and distinguish visual defects from unapproved design preferences.

## Guardrails
Do not run visual QA for backend-only work unless acceptance requires it. Do not claim pixel-perfect equivalence without a defined reference and comparable environment.
