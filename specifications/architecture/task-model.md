# Task Model

## Hierarchy

- **Initiative (optional):** groups outcomes; not required for every task.
- **Task:** independently acceptable deliverable with explicit scope and acceptance criteria.
- **Phase:** major stage in a workflow, such as implementation or verification.
- **Step:** bounded operation within a phase, such as editing a component or running a test.
- **Execution attempt:** one concrete try at executing a task or step.
- **Agent:** a dynamically assigned resource, not a fixed child of a task.

## Adaptive granularity

Create a separate task when one or more apply:
- It has an independently reviewable deliverable or acceptance criteria.
- It has distinct ownership/capability and can be executed independently.
- It has a meaningful dependency or parallelization boundary.
- It has a distinct risk, context, or release boundary.
- The parent would otherwise be too large to plan or verify reliably.

Keep work as a step when it is a small operation, refinement, or fix within the same deliverable, owner, and context. Do not create tasks for every CSS adjustment or test command.

Examples:
- Backend and frontend work may be separate tasks when each has a stable contract and independent acceptance.
- Integration is a task only when it produces an independently accepted deliverable; otherwise it is a phase.
- A scoped bug fix is normally one task containing reproduce → diagnose → fix → regression test → review.
- Visual polish within a feature remains a refinement step unless it has an independent deliverable.

## Task types

`feature`, `implementation`, `bugfix`, `visual`, `refactor`, `investigation`.

Task type describes intent. Workflow template describes the process. Do not conflate them.

## Lifecycle

`draft` → `ready` → `in_progress` → `review` → `done`.

Additional states: `blocked`, `failed`, `cancelled`. State transitions require recorded reasons where they are not straightforward.

- `ready`: approved and dependencies satisfied.
- `in_progress`: an attempt is active.
- `review`: execution finished and evidence is awaiting verification/acceptance.
- `done`: acceptance criteria are satisfied and acceptance is recorded.
- `blocked`: cannot proceed due to a dependency, missing input, or environment issue.
- `failed`: attempts exhausted or terminal failure declared; may be reopened by an explicit decision.

## Dependencies

Represent dependencies as directed edges with a relation and optional required artifacts. A task is dispatchable only when all blocking dependencies are satisfied. Detect cycles before approval.

## Attempts

Each retry creates a new attempt record. Preserve prior context manifests, executor identity, workspace/branch, logs, outputs, and verification evidence. Do not overwrite a failed attempt with a later successful one.

## Change control

The task owner may propose changes to scope, dependencies, or acceptance criteria. Material changes require human approval and a new task-spec version before dispatch continues.
