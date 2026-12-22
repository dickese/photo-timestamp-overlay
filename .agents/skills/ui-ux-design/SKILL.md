---
name: ui-ux-design
description: Design coherent, usable interfaces aligned with product and project constraints.
id: ui-ux-design
version: 1.0.0
category: frontend
purpose: Design and evaluate usable, coherent interfaces using project constraints and evidence-backed design patterns.
triggers: [new-ui, ux-flow-design, visual-redesign, interface-review]
exclusions: [backend-only, infrastructure-only]
prerequisites: [condition:approved-task-or-design-request]
outputs: [ui-direction, design-constraints, ux-review-findings]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1700
sources:
  - repo: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
    concepts: [design-intelligence, style-and-pattern-selection, typography, color, accessibility, responsive-layout]
  - repo: https://github.com/minh-kendo25/Fragma-UI
    concepts: [interactive-react-component-reference]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [frontend-ui-engineering, accessibility-engineering]
---

# UI/UX Design

## Establish constraints
1. Read project design system, existing screens, user flows, brand assets, platform, and frontend conventions first.
2. Treat approved project tokens, component patterns, accessibility requirements, and product decisions as authoritative.
3. Identify user, task, information hierarchy, primary action, error/empty/loading states, responsive needs, and accessibility constraints.

## Design
1. Choose a coherent direction based on product context, not trend alone.
2. Define layout, hierarchy, typography, color roles, spacing, component behavior, and responsive rules.
3. Prefer extending existing design tokens and components over introducing parallel systems.
4. Use UI UX Pro Max as an on-demand design reference when a style, pattern, palette, or platform-specific decision needs exploration.
5. Use Fragma-UI as an optional component/example catalogue, not as a design system or source of product requirements. Inspect dependencies, accessibility, responsive behavior, licensing, and integration cost before adapting an example.
6. Consider keyboard, screen-reader, contrast, focus, reduced-motion, and touch-target behavior where applicable.

## Review
Evaluate task completion, hierarchy, consistency, clarity, responsive behavior, accessibility, and state coverage. Use browser/device visual verification only when the task changes UI or acceptance criteria require it.

## Guardrails
Do not load UI references for backend-only tasks. Do not copy a visually attractive component without adapting it to the project's design system and real data/services. Do not invent product flows or visual identity beyond approved scope.
