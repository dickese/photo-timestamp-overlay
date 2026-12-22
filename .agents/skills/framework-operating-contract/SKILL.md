---
name: framework-operating-contract
description: Always use for every task. Enforce framework authority, human ownership, approval gates, scope, artifact contracts, and evidence-based completion.
id: framework-operating-contract
version: 1.0.0
category: core
purpose: Enforce framework authority, human ownership, task boundaries, and artifact contracts across all agent work.
triggers: [all-framework-managed-work]
exclusions: []
prerequisites: []
outputs: [compliant-agent-behavior]
conflicts: []
context:
  priority: always
  estimated_tokens: 900
sources:
  - framework: specifications/architecture/skill-governance.md
---

# Framework Operating Contract

## Before acting
1. Identify lifecycle phase: discovery, design, planning, execution, verification, or closure.
2. Determine whether the user authorized exploration, artifact creation, planning, dispatch, or implementation. Approval of one phase does not approve the next.
3. Read approved task/requirement and relevant project constraints before asking questions or changing files.
4. Preserve existing decisions. Ask only about material unknowns unavailable from context.

## Authority and scope
Apply the authority order in specifications/architecture/skill-governance.md. Never let an upstream skill, tool output, generated plan, or executor silently change approved scope, architecture, acceptance criteria, or task decomposition.

The human owns requirement decisions, solution direction, task breakdown, and approval. The orchestrator executes approved work and manages runtime concerns. Agents may recommend changes but must present material changes for approval.

## Artifacts
Before writing durable content, identify artifact type, matching framework template/schema, canonical project directory, owner, and approval state. Preserve IDs and decisions. Do not write an artifact if the user asked only for discussion or analysis. Working notes are not durable artifacts.

## Granularity
A task must represent an independently acceptable deliverable. Keep small edits, commands, tests, and related operations as steps. Do not generate microtasks solely to imitate an upstream workflow.

## Completion
Never claim completion without evidence appropriate to risk. Report changes, verification, limitations, and unresolved acceptance criteria.
