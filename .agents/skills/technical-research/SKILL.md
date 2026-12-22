---
name: technical-research
description: Resolve technical uncertainty with version-specific primary-source evidence.
id: technical-research
version: 1.0.0
category: discovery
purpose: Resolve material technical uncertainty using primary sources and concise, traceable evidence.
triggers: [library-selection, new-dependency, new-integration, new-utility-or-abstraction, framework-specific-api-pattern, version-sensitive-implementation, platform-capability-uncertain, external-api-uncertain, architecture-claim-needs-evidence]
exclusions: [well-understood-local-change-with-no-external-dependency]
prerequisites: []
outputs: [research-findings, source-references, recommendation]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1200
sources:
  - repo: https://github.com/mattpocock/skills
    concepts: [research, high-trust-primary-sources]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [source-driven-development]
---

# Technical Research

1. Turn the uncertainty into a concrete question that could change a design or implementation decision.
2. Before building a utility or adding a dependency/integration, check the existing project first, then relevant package registries, MCP/tool catalogues, official documentation, and maintained repositories as appropriate. For version-sensitive framework APIs or unfamiliar library patterns, fetch the exact official documentation before coding; do not rely on training memory.
3. Prefer official documentation, standards, source code, release notes, and maintainer statements.
4. Verify the relevant version, platform, runtime, and date. Avoid applying current documentation to an older installed version without checking.
5. Cross-check important claims and distinguish documented facts, observed behavior, inference, and recommendation.
6. Compare viable options against project constraints, functionality fit, maintenance activity, license, dependency footprint, compatibility, security, and operational burden. Choose adopt, extend/wrap, compose a small number of components, or build only after comparison.
7. Stop when the decision-relevant uncertainty is resolved; avoid collecting sources for their own sake.
8. Summarize the answer with citations/links, limitations, and what evidence would change the recommendation.

## Artifact rules
Research remains in the conversation or task context unless the user requests a durable report. If persisted, use the project's established research location and naming convention; do not create an arbitrary markdown file.
