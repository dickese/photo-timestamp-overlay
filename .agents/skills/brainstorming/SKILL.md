---
name: brainstorming
description: Explore options collaboratively before committing to a solution.
id: brainstorming
version: 1.0.0
category: discovery
purpose: Facilitate collaborative exploration and decision-making before solution design or planning.
triggers: [explore-options, uncertain-solution-direction, new-product-or-feature]
exclusions: [explicit-implementation-of-approved-design]
prerequisites: [skill:requirement-discovery]
outputs: [decision-ready-solution-options]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1200
sources:
  - repo: https://github.com/obra/superpowers
    concepts: [brainstorming, alternatives-before-implementation]
  - repo: https://github.com/mattpocock/skills
    concepts: [grilling, grill-with-docs, domain-modeling]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [interview-me, spec-driven-development]
---

# Brainstorming

Explore the problem with the human. Automatically use this skill when a request is ambiguous, exploratory, or explicitly asks to compare approaches. No slash command is required.

1. Inspect available context and project before asking questions. Do not ask for facts already present. For an unambiguous, self-contained small change, do the work rather than forcing a brainstorming phase.
2. Establish the outcome and why it matters. Separate known facts, assumptions, preferences, and constraints.
3. Ask one high-value question at a time. Progressively clarify, probe consequences, challenge assumptions, and stop when the decision is sufficiently clear. Do not mechanically ask every branch of a decision tree in one large questionnaire.
4. Use a grilling-style approach for consequential choices: test edge cases, trade-offs, failure modes, alternatives, and what evidence would change the decision. Be collaborative, not adversarial.
5. Use documentation-backed questioning when technical uncertainty matters. Verify library/API/platform claims against primary documentation and distinguish evidence from opinion.
6. Explore materially different directions. Avoid a long idea dump.
7. Summarize the emerging problem and candidate approaches; invite correction before treating the summary as stable.
8. When enough information exists, hand off to solution-design for structured comparison and recommendation. For a small change whose complete diff can be shown in the conversation, the proposed change itself may be the design; do not force a separate design document.

## Artifact and governance rules
Brainstorming output is conversational by default. Do not create plans, task files, ADRs, or implementation tickets during exploration. If asked to capture a requirement, use templates/requirement.md. If an architectural decision is approved and must be recorded, use templates/adr.md. Task planning requires explicit human request and approved solution direction.

Do not use upstream commands as mandatory entry points. Do not start implementation, create microtasks, dispatch agents, or silently approve a direction.
