---
name: frontend-engineering
description: Build maintainable frontend interfaces consistent with project architecture.
id: frontend-engineering
version: 1.0.0
category: frontend
purpose: Implement production-quality frontend behavior and interfaces consistent with project architecture and design constraints.
triggers: [frontend-feature, component-change, page-change, client-state-or-interaction]
exclusions: [backend-only, infrastructure-only]
prerequisites: [condition:approved-task, skill:ui-ux-design]
outputs: [frontend-implementation, interaction-evidence]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1600
sources:
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [frontend-ui-engineering, responsive-layout, accessible-components]
  - repo: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
    concepts: [platform-aware-ui-patterns]
---

# Frontend Engineering

1. Inspect project framework, routing, state management, API client, component conventions, design tokens, and existing page patterns.
2. Trace the user journey and define loading, empty, success, error, disabled, and permission states relevant to the task.
3. Reuse existing components, hooks, data-fetching patterns, and design tokens before adding abstractions or dependencies.
4. Keep component responsibilities and state ownership clear. Avoid duplicating server state in local state without reason.
5. Implement semantic, keyboard-operable controls with visible focus, accessible names, appropriate contrast, and responsive behavior.
6. Handle async lifecycle, cancellation/stale results, retries, and user feedback according to project conventions.
7. Validate against approved acceptance criteria with focused tests and browser/device checks when relevant.
8. Report what was checked and what remains unverified.

## Guardrails
Do not invent new UX flows or visual direction beyond approved scope. Use ui-ux-design for design decisions and this skill for implementation. Do not introduce a second design system.
