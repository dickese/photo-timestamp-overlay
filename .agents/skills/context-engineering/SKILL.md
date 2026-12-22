---
name: context-engineering
description: Always use for every task. Compile bounded, reproducible task context and concise handoffs while preserving controlling constraints.
id: context-engineering
version: 1.0.0
category: core
purpose: Compile the smallest sufficient, reproducible, task-specific context package while preserving all controlling constraints.
triggers: [all-framework-managed-work]
exclusions: []
prerequisites: [skill:framework-operating-contract, skill:skill-selection]
outputs: [bounded-context-package, context-manifest, handoff]
conflicts: []
context:
  priority: always
  estimated_tokens: 1500
sources:
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [context-engineering, source-driven-development]
  - repo: https://github.com/affaan-m/ECC
    concepts: [context-management, memory-hygiene, token-efficiency]
  - repo: https://github.com/colbymchenry/codegraph
    concepts: [symbol-aware-retrieval, dependency-context, impact-analysis]
---

# Context Engineering

## Compile
1. Start from the approved task version, current phase/step, and acceptance criteria.
2. Include P0: objective, scope, acceptance, explicit constraints, approved decisions, and current instructions.
3. Include P1: relevant dependency outputs, contracts, source paths/symbols, project conventions, and selected project skills.
4. Include P2 only when needed: architecture docs, ADRs, build/test instructions, and relevant global skills.
5. Include P3 only when it resolves a current uncertainty: concise prior attempt findings, not transcripts.
6. Prefer workspace inspection and targeted retrieval over copying broad code. If CodeGraph is available, query only relevant symbols, call paths, and impact neighborhoods; corroborate results against source.
7. Retrieve iteratively: form a narrow query, inspect candidate relevance and missing context, refine only when evidence reveals a gap, and stop when sufficient context is available or the context budget is reached. Do not impose a universal fixed number of retrieval cycles.
8. Exclude unrelated history, secrets, personal data, large raw logs, and irrelevant skill bodies.
9. Select compact, standard, or extended budget. Reserve room for tool output and reasoning; do not use a fixed universal token ratio.
10. Record included sources, versions, hashes where available, exclusions/omissions, workspace identity, and selected skill IDs/versions.
11. Recompile when task version, workspace, phase, or relevant source changes materially.

## Handoff
Pass source/destination task IDs, status, concise summary, contracts, artifact references, verification evidence, unresolved constraints, and next action. Pass durable knowledge, not full transcripts.

## Guardrails
Never drop P0 constraints to fit a budget. Estimated context cost is a planning estimate, not the provider's live context meter or exact token usage. If context is too large, prune lower-priority references, summarize evidence, or split the work only when a genuine task boundary exists. A retry with materially changed context gets a new package/attempt identity.
