---
name: codebase-understanding
description: Perform bounded, evidence-backed codebase reconnaissance and impact analysis.
id: codebase-understanding
version: 1.0.0
category: implementation
purpose: Build a targeted, evidence-backed understanding of relevant code structure and change impact before implementation.
triggers: [unfamiliar-codebase, first-framework-adoption, new-project-onboarding, cross-module-change, unclear-call-path, impact-analysis]
exclusions: [trivial-local-change-with-known-implementation]
prerequisites: [condition:approved-task]
outputs: [relevant-source-map, project-convention-summary, dependency-paths, impact-assessment]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1300
sources:
  - repo: https://github.com/colbymchenry/codegraph
    concepts: [symbol-graph, call-paths, blast-radius, local-first-code-index]
  - repo: https://github.com/mattpocock/skills
    concepts: [codebase-design, deep-modules, interfaces-and-seams]
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [source-driven-development, codebase-understanding]
---

# Codebase Understanding

1. Start with the approved task, project instructions, architecture docs, and relevant existing tests. For first framework adoption, perform bounded reconnaissance of manifests, framework/config files, entry points, directory structure, test layout, build commands, and CI conventions.
2. Trace the smallest relevant vertical path: entry point → orchestration/service → domain logic → persistence/integration → output.
3. Identify ownership boundaries, public interfaces, side effects, state transitions, and error paths.
4. Use CodeGraph only if installed, indexed for this workspace, and authorized. Query a narrow question or symbol set; do not dump the whole graph.
5. Treat graph results as navigation hints. Verify important paths, symbols, and behavior against current source files.
6. Inspect tests and callers to discover compatibility expectations and blast radius.
7. Produce a concise source map with file/symbol references, relevant contracts, project conventions, likely change surface, and uncertainty.
8. If the graph is unavailable or stale, fall back to repository-native search, references, and targeted file reads.

## Guardrails
Do not perform broad repository tours without a task-driven question or explicit first-adoption request. Never read every file; use reconnaissance and targeted retrieval. Do not generate an upstream onboarding guide or CLAUDE.md unless the framework and project explicitly define that artifact. Do not treat generated graph data as source of truth. Do not modify architecture or refactor unrelated modules merely because a graph reveals opportunities.
