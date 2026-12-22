# Context Engineering

## Objective

Give each execution step the smallest sufficient, reproducible context. Context is compiled from durable sources, not copied wholesale from conversation history.

## Context sources and priority

- **P0:** task objective, scope, acceptance criteria, explicit constraints, current step instructions.
- **P1:** dependency outputs, agreed API/contracts, relevant source files, project-specific skills.
- **P2:** architecture documentation, ADRs, build/test instructions, global skills.
- **P3:** prior execution history, only when it resolves a current uncertainty.

Source code should normally be inspected through workspace tools rather than injecting entire repositories into prompts.

## Context package

A package includes:
- Package ID, schema version, creation time, and content hash.
- Task and step IDs plus approved task-spec version.
- Objective, scope, acceptance criteria, and constraints.
- Workspace repository, commit, branch, and write scope.
- Relevant documentation, skill manifests (ID, version, selection reason, source provenance, estimated token cost), dependency artifacts, and source references.
- Required tools, validation commands, output/handoff contract, and omitted-source rationale.
- Output and handoff contract.
- Budget profile and omitted-source rationale.

The context-package schema and templates/context-package.yaml are the canonical package contract. Selected skills are structured manifest entries, not bare names, so the attempt can be reproduced and audited. A package is immutable for an attempt. A changed package creates a new package ID/hash and is recorded in the attempt manifest.

## Budgeting

Use qualitative profiles rather than fixed token counts across models:
- `compact`: small bug fixes and visual refinements.
- `standard`: scoped implementation.
- `extended`: complex planning or cross-module work.

Initial heuristic: cap supplied context near 65% of the available context window, reserving room for reasoning, tool outputs, and unexpected findings. Tune using telemetry; do not treat this as a universal constant.

## Handoff

Pass a concise structured handoff containing source task, destination task, status, summary, contracts, output artifact references, verification evidence, and unresolved constraints. Pass knowledge and artifacts, not entire agent transcripts.

## Session policy

Resume a session only when the step, workspace, and context remain compatible. Start a new context package for a new task or materially different capability. A retry after excessive context accumulation may start a new attempt using the latest task state and artifact summaries.

## Exclusions

Do not include credentials, unrelated personal data, full conversation transcripts, or large logs by default. Reference large artifacts by stable IDs/paths and summarize relevant findings.
