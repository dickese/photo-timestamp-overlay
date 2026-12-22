---
name: performance-review
description: Measure and assess material performance risks and optimizations.
id: performance-review
version: 1.0.0
category: quality
purpose: Detect material performance risks and validate optimizations through measurement rather than intuition.
triggers: [performance-regression, latency-or-throughput-change, large-data-path, performance-review-requested]
exclusions: [change-with-no-material-performance-impact]
prerequisites: [condition:approved-task]
outputs: [performance-findings, measurement-evidence, residual-performance-risk]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1200
sources:
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [performance-optimization, measurement-first]
  - repo: https://github.com/affaan-m/ECC
    concepts: [verification-loops, performance-patterns]
---

# Performance Review

1. Identify the user-visible or system-level performance objective and baseline.
2. Locate likely bottlenecks using profiling, traces, query plans, metrics, or reproducible workload measurements.
3. Check algorithmic complexity, repeated work, N+1 queries, unbounded payloads, caching correctness, concurrency, and resource lifecycle where relevant.
4. Optimize only a measured or well-supported bottleneck. Prefer the smallest change that preserves behavior.
5. Compare before/after using the same workload and environment where feasible.
6. Verify correctness, cache invalidation, resource limits, and degradation behavior.
7. Report measurement method, baseline, result, environment, and residual uncertainty.

## Guardrails
Do not claim performance improvement without measurement. Do not add caching, concurrency, or complexity based solely on intuition.
