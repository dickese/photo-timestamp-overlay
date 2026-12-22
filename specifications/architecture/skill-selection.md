# Skill Selection and Composition

## Pipeline
1. Classify work by task type, lifecycle phase, affected surfaces, risk, and expected deliverables.
2. Read candidate skill metadata from YAML frontmatter in the registered `SKILL.md` files. The registry is an inventory/index, not a second metadata store.
3. Match triggers and exclusions. Prefer semantic interpretation of the actual task over literal keyword matching.
4. Resolve `skill:<id>` prerequisites as bounded skill dependencies and `condition:<name>` prerequisites against task/runtime state. Do not load the full dependency tree blindly.
5. Resolve conflicts using framework authority and explicit precedence. Ask the human if a material conflict remains.
6. Check required tools, MCP servers, runtimes, and project assets actually exist and are authorized.
7. Budget context: core contract first, then the smallest relevant skill set, then targeted references.
8. Compile a package with skill IDs, versions, selection reasons, dependencies, provenance, and omitted-skill rationale.
9. Re-evaluate on phase change; do not carry every prior skill forward.

## Always-on set
Load only the four skills marked `always` in the registry: framework-operating-contract, skill-selection, context-engineering, and minimal-implementation. The first three govern behavior and context; minimal-implementation is a cross-cutting constraint, not permission to reduce approved scope or quality.

## Trigger examples
| Situation | Canonical skills |
|---|---|
| Ambiguous product or feature request | requirement-discovery; brainstorming |
| Domain language or business rules are unclear | domain-modeling |
| External technical uncertainty affects a decision | technical-research |
| Human asks to explore alternatives | brainstorming; solution-design |
| Persist requirement, ADR, task, context package, or handoff | framework-artifact-authoring; relevant phase skill |
| Approved solution needs execution graph | task-planning |
| New API or module boundary | api-interface-design |
| Unfamiliar or cross-module code change | codebase-understanding |
| Implementation changes behavior | incremental-implementation; TDD when suitable |
| Existing failure or regression | systematic-debugging; TDD for regression protection |
| Approved structural cleanup | refactoring |
| UI/UX work | ui-ux-design; frontend-engineering |
| Explicit accessibility acceptance or audit/remediation | accessibility-engineering |
| UI changed or visual acceptance is explicit | visual-verification |
| Auth, privacy, secrets, or trust boundaries | security-review |
| Material latency/throughput concern | performance-review |
| Review or acceptance | code-review; risk-based-verification |
| Any requested durable framework artifact | framework-artifact-authoring |

## Conflict handling
- Framework task granularity overrides upstream preferences for atomic microtasks.
- Framework templates override upstream artifact formats.
- Human approval gates override automatic planning or dispatch commands.
- Framework orchestration overrides upstream subagent/task orchestration.
- Project constraints override generic implementation advice unless they conflict with higher-level framework policy.
- TDD is selected according to change type and testability, not forced for docs-only or pure visual tasks.
- Minimality must not remove validation, security controls, accessibility, error handling, or acceptance criteria.
- UI design reference sources are not loaded for backend-only tasks.
- CodeGraph output is a retrieval aid and must be corroborated against current source.

## Context budget
Use compact, standard, or extended profiles from context-engineering.md. Select fewer skills when content overlaps. Prefer one canonical skill with links to supporting methods over loading near-duplicates. Budget overflow requires pruning or targeted retrieval, never silently dropping P0 constraints.

## Registry consistency
Only skills present in `skills/registry.yaml` may be selected as canonical framework skills. Frontmatter in each registered skill is the single source of truth for selection metadata. The registry stores only stable identity, path, and version to avoid metadata duplication and drift.
