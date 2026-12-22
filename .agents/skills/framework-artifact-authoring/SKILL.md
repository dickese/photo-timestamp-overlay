---
name: framework-artifact-authoring
description: Create durable artifacts only with canonical templates and approval gates.
id: framework-artifact-authoring
version: 1.0.0
category: core
purpose: Create or update durable framework artifacts using the exact canonical template, schema, path, and approval rules.
triggers: [persist-requirement, record-approved-decision, create-approved-task-plan, create-context-package, create-handoff, durable-artifact-request]
exclusions: [discussion-only, ephemeral-analysis, unapproved-architecture-decision, unapproved-task-decomposition]
prerequisites: [skill:framework-operating-contract]
outputs: [template-compliant-framework-artifact]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1200
sources:
  - framework: specifications/architecture/skill-governance.md
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [documentation-and-adrs, living-documentation]
  - repo: https://github.com/mattpocock/skills
    concepts: [writing-for-agents]
---

# Framework Artifact Authoring

## Before writing
1. Confirm the user requested persistence or the approved workflow requires an execution artifact.
2. Identify the artifact type, canonical template, schema (if present), destination, owner, approval state, and stable ID.
3. Inspect existing artifacts and project conventions. Update the existing canonical artifact rather than creating a duplicate.
4. Preserve approved decisions, task scope, acceptance criteria, IDs, and version history.

## Canonical mapping
| Artifact | Required template/contract | Gate |
|---|---|---|
| Requirement brief | templates/requirement.md | User asks to persist requirement |
| Architecture decision | templates/adr.md | Decision is material and human-approved |
| Task specification | templates/task.yaml + specifications/schemas/task.schema.json | Solution approved and user asks for task planning |
| Context package | templates/context-package.yaml + specifications/schemas/context-package.schema.json | Approved execution attempt is being prepared |
| Handoff | templates/handoff.yaml | A task/step handoff is required |

## Authoring
1. Copy the canonical template structure and preserve every required section/field.
2. Replace placeholders with evidence-backed content. Mark unknowns explicitly; do not fabricate values.
3. Do not add an alternate upstream format or rename canonical fields.
4. Validate against the matching schema where one exists. If validation tooling is unavailable, perform a documented manual structural check and state that limitation.
5. Write only to an established project/framework artifact directory. If no destination convention exists, ask before creating a new directory.
6. Link related requirements, ADRs, task IDs, dependencies, context packages, and evidence using stable references.

## Approval and granularity
- Brainstorming notes are not automatically requirements or ADRs.
- Discussion of an architecture choice is not an accepted ADR.
- A proposed task graph is not approved until the human accepts it.
- A task is an independently acceptable deliverable; do not create a task for each command, file edit, test, CSS adjustment, or upstream plan bullet.
- Context packages and handoffs are operational records; they do not authorize scope changes.

## Completion
Report the artifact path, template used, schema validation result, approval state, and any unresolved placeholders. Never claim schema validation passed if it was not run.
