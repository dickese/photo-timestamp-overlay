---
name: domain-modeling
description: Clarify domain vocabulary, entities, states, relationships, and invariants.
id: domain-modeling
version: 1.0.0
category: discovery
purpose: Establish a precise, consistent domain vocabulary and model the important concepts, states, invariants, and relationships.
triggers: [domain-terms-ambiguous, business-rules-complex, cross-module-domain-change]
exclusions: [simple-technical-change-with-no-domain-impact]
prerequisites: [skill:requirement-discovery]
outputs: [domain-model, glossary-proposals, domain-invariants]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1400
sources:
  - repo: https://github.com/mattpocock/skills
    concepts: [domain-modeling, shared-vocabulary, edge-case-scenarios]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [spec-driven-development]
---

# Domain Modeling

1. Extract domain nouns, verbs, roles, events, states, and business rules from the requirement and existing code/docs.
2. Identify overloaded terms, synonyms, ambiguous ownership, and concepts that are currently conflated.
3. Read any existing glossary/domain vocabulary first. Propose a concise ubiquitous vocabulary. Prefer existing project terminology unless there is a demonstrated problem.
4. Model entities/value objects, relationships, lifecycle states, invariants, and important transitions only as needed for the change.
5. Challenge the model with normal, boundary, invalid, concurrent, and failure scenarios.
6. Compare the model with existing schemas, APIs, code, and project glossary. Record mismatches as findings, not assumptions.
7. Present unresolved domain decisions to the human. Do not silently redefine product semantics. Record settled terms only in an existing, approved project glossary location when persistence is requested; do not create GLOSSARY.md automatically.

## Artifact rules
Keep the model in working notes unless persistence is requested. If the project has an approved glossary/domain-model location, follow it. Record hard-to-reverse architecture decisions only through templates/adr.md after human approval. Never write an upstream-specific GLOSSARY.md or ADR variant without checking project conventions.
