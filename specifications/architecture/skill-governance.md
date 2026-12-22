# Skill Governance

## Purpose
Define how the framework discovers, selects, composes, loads, versions, and constrains reusable agent skills. Skills improve execution capability; they do not replace framework governance, task contracts, workflow orchestration, or human approval.

## Authority order
1. Framework governance and architecture specifications.
2. Project-level constraints and approved architecture decisions.
3. Approved requirement, task specification, acceptance criteria, and explicit human instructions.
4. Canonical framework skills.
5. Optional upstream methods, references, tools, and recommendations.

A lower layer may add detail but may not weaken or override a higher layer. Adapt or exclude an upstream skill when it conflicts.

## Skill types
- Canonical skill: framework-owned procedure with stable ID, triggers, exclusions, inputs, outputs, constraints, and source provenance.
- Reference source: external methodology or documentation used to inform a canonical skill; not loaded wholesale by default.
- Tool/provider: executable capability such as CodeGraph, browser automation, test runner, or UI component gallery. A tool is not a skill.
- Adapter: instructions for invoking a runtime or tool without changing framework policy.
- Project skill: project-specific conventions and domain knowledge; subordinate to framework governance and approved project decisions.

## Composition rules
1. Maintain one canonical owner for each procedure. Other skills reference it instead of duplicating it.
2. Compose skills by capability, not upstream repository boundaries.
3. Load only skills relevant to the current task and phase. Do not load all skills by default.
4. A skill may recommend another skill, but must not recursively load arbitrary chains. Selection is bounded by the registry and context budget.
5. Resolve dependencies before loading. Resolve conflicts by authority, then explicit precedence metadata; unresolved material conflicts require human input.
6. Check tool availability separately from skill selection. A skill does not prove a tool is installed or authorized.
7. Preserve upstream attribution and license obligations. Do not copy upstream repositories wholesale.

## Artifact contract
All durable artifacts must use framework templates and schemas:
- Requirement brief: templates/requirement.md
- ADR: templates/adr.md
- Task: templates/task.yaml and specifications/schemas/task.schema.json
- Context package: templates/context-package.yaml and its schema
- Handoff: templates/handoff.yaml

A skill may produce working notes during reasoning, but must not create an alternate durable artifact format. Before writing an artifact, identify its canonical template, destination, owner, and approval state. Do not invent paths or write documents merely because an upstream workflow expects them.

## Task granularity
A task is an independently acceptable deliverable. Phases and steps are used for internal sequencing. Do not create a task for every prompt, command, file edit, test, or CSS adjustment. Apply adaptive-granularity rules in task-model.md.

## Human governance
The human owns requirement decisions, solution direction, architecture decisions, task decomposition, scope, and approval. Skills can interrogate, challenge, research, and recommend; they cannot silently approve or dispatch work. Upstream subagent orchestration must not compete with LoopForge/framework orchestration.

## Context discipline
Every selected skill declares purpose, triggers, exclusions, dependencies, outputs, estimated context cost, and provenance. Prerequisites use `skill:<id>` for a registered skill dependency and `condition:<name>` for a task/runtime precondition; these two kinds must never be conflated. The context compiler includes a short skill manifest plus only selected skill bodies. Long references are fetched on demand. Record selected skill IDs and versions in the execution attempt manifest.

## Change control
Changes to canonical skills require a clear gap or conflict, updated metadata and registry entries, source attribution and license review, overlap/contradiction/template-compliance checks, and a changelog entry when behavior or contracts change.
