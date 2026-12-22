---
name: requirement-discovery
description: Clarify outcomes, constraints, assumptions, and acceptance criteria.
id: requirement-discovery
version: 1.0.0
category: discovery
purpose: Clarify user outcomes, constraints, and observable acceptance without prematurely prescribing implementation.
triggers: [ambiguous-requirement, unclear-user-outcome, missing-acceptance-criteria]
exclusions: [fully-specified-small-change]
prerequisites: []
outputs: [requirement-brief, open-questions]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1100
sources:
  - repo: https://github.com/mattpocock/skills
    concepts: [to-spec, grilling, domain-modeling]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [interview-me, spec-driven-development]
---

# Requirement Discovery

## Procedure
1. Restate the intended outcome in the user's terms and identify what is known from the current conversation, files, and project.
2. Identify actors, triggers, current behavior, desired behavior, and the reason the change matters.
3. Ask one material question at a time. Prefer questions that distinguish scope or acceptance alternatives.
4. Separate confirmed requirements, assumptions, preferences, constraints, and exclusions.
5. Identify primary flows, important alternate/failure states, and observable acceptance criteria.
6. Identify dependencies and unresolved decisions without prematurely choosing architecture.
7. Summarize the requirement and invite correction.

## Output and artifacts
The conversational result is a concise requirement brief. When the user asks to persist it, use templates/requirement.md and the project's established requirements directory. Do not invent a parallel spec format or create tasks before solution approval.

## Guardrails
Do not invent user preferences, turn assumptions into requirements, over-question fully specified work, or prescribe architecture unless asked.
