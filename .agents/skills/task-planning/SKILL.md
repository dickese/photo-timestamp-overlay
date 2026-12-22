---
name: task-planning
description: Plan approved work into independently acceptable tasks with dependencies.
id: task-planning
version: 1.0.0
category: planning
purpose: Convert a human-approved solution into an adaptive, dependency-aware framework task graph.
triggers: [approved-solution-needs-task-graph]
exclusions: [planning-not-requested]
prerequisites: [skill:solution-design]
outputs: [framework-task-specifications, dependency-graph, dispatch-proposal]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1500
sources:
  - repo: https://github.com/mattpocock/skills
    concepts: [to-tickets, implementation-planning]
  - repo: https://github.com/obra/superpowers
    concepts: [writing-plans, dependency-aware-execution]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [planning, task-breakdown]
---

# Task Planning

## Preconditions
The solution direction and relevant scope are approved by the human, and the human has asked for planning. Do not infer permission to plan from a brainstorming conversation.

## Procedure
1. Preserve approved scope, decisions, constraints, and acceptance criteria verbatim where possible.
2. Identify independently acceptable deliverables. Use one task for cohesive work that shares ownership, context, and acceptance.
3. Split only for a real deliverable, ownership/capability, dependency, context, risk, release, or parallelism boundary. Keep commands, edits, tests, and small refinements as steps.
4. Define task-level acceptance criteria, dependencies, required artifacts, and write ownership. Detect cycles and unsafe concurrent writes.
5. Select an appropriate workflow template and capability requirements. Keep executor assignment dynamic unless explicitly fixed by the human.
6. Estimate risk and verification requirements. Include integration work as a phase unless it is independently acceptable.
7. Generate task files only with templates/task.yaml and validate against specifications/schemas/task.schema.json. Preserve established project task IDs and paths.
8. Present the graph, rationale for task boundaries, dependencies, risks, and dispatch proposal for human approval.

## Guardrails
Do not dispatch before explicit approval. Do not create a task per file, function, test, or upstream plan bullet. Do not invent new artifact formats. Do not let an upstream planner override framework granularity or approval gates.
