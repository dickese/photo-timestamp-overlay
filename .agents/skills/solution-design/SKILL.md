---
name: solution-design
description: Develop and compare solution approaches while preserving human approval.
id: solution-design
version: 1.0.0
category: planning
purpose: Turn a clarified problem into a decision-ready solution while preserving human ownership and framework artifact formats.
triggers: [solution-direction-needed, architecture-choice, feature-design]
exclusions: [implementation-only-task-with-approved-design]
prerequisites: [skill:requirement-discovery]
outputs: [solution-options, tradeoff-analysis, proposed-decision, adr-when-approved]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1500
sources:
  - repo: https://github.com/obra/superpowers
    concepts: [brainstorming, explore-alternatives-before-implementation]
  - repo: https://github.com/mattpocock/skills
    concepts: [grilling, research-backed-questioning, domain-modeling]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [spec-driven-development, constraint-driven-design]
---

# Solution Design

Use structured interrogation, alternatives, evidence, domain modeling, and trade-off analysis as appropriate. Do not require a slash command: select this skill automatically when its triggers match.

1. Understand the why: user outcome, actors, workflows, pain points, constraints, and success signals. Inspect supplied project context before asking.
2. Interrogate selectively. Ask one high-value question at a time. Challenge vague terms, hidden assumptions, conflicting goals, missing states, and edge cases. Avoid long questionnaires.
3. Research when useful. For claims about libraries, platform behavior, standards, or current ecosystem choices, inspect authoritative documentation. Distinguish verified facts from assumptions.
4. Model core entities, lifecycle states, invariants, ownership, and relationships only to the depth needed.
5. Generate materially different approaches, including a conservative reuse-first option when reasonable.
6. Compare user value, feasibility, complexity, security, operational cost, reversibility, dependencies, and delivery risk.
7. Recommend a direction with rationale and explain what would change the recommendation.
8. Confirm the human decision. Silence or a request for more analysis is not approval.

## Artifact behavior
Keep exploration in conversation or ephemeral notes unless a durable artifact is requested. Use templates/requirement.md for a requirement brief and templates/adr.md for an approved architectural decision. Do not create an ADR for every implementation detail. Do not generate task breakdown until the human approves the solution and asks to plan.

## Guardrails
No implementation or dispatch during brainstorming unless explicitly authorized. Do not force a design document for a tiny fully specified change. Do not call an upstream command as a prerequisite. Do not invent requirements or over-model a simple domain.
