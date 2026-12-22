---
name: security-review
description: Review trust boundaries, abuse cases, privacy, and security mitigations.
id: security-review
version: 1.0.0
category: quality
purpose: Identify security and privacy risks in proposed or implemented changes and verify proportionate mitigations.
triggers: [authentication, authorization, personal-data, secrets, file-upload, external-input, trust-boundary, security-review-requested]
exclusions: [change-with-no-security-relevant-surface]
prerequisites: [condition:approved-task]
outputs: [security-findings, mitigation-evidence, residual-security-risk]
conflicts: []
context:
  priority: conditional
  estimated_tokens: 1500
sources:
  - repo: https://github.com/addyosmani/agent-skills
    concepts: [security-and-hardening, input-validation, least-privilege]
  - repo: https://github.com/affaan-m/ECC
    concepts: [security-scanning, security-rules]
---

# Security Review

1. Threat-model first: identify assets, actors, trust boundaries, entry points, sensitive data, and privileged operations. Treat values as untrusted based on who controls them, including external API responses, uploaded files, LLM output, process arguments, environment variables, and shared-volume paths.
2. Use a proportionate abuse-case or STRIDE pass across relevant trust boundaries. Review authentication, authorization, tenant isolation, input validation, output encoding, secrets handling, dependency exposure, and logging/privacy.
3. Consider abuse cases: privilege escalation, injection, replay, enumeration, resource exhaustion, insecure direct object access, and unsafe redirects where relevant.
4. Verify server-side enforcement; do not rely on client-side checks for security boundaries.
5. Inspect error paths, default-deny behavior, token/session lifecycle, and sensitive data retention.
6. Prioritize findings by exploitability and impact. Provide file/line evidence and practical remediation.
7. Re-test mitigations and report residual risk.

## Guardrails
Do not claim a system is secure from a checklist alone. Do not weaken authentication, authorization, validation, or tests to make implementation easier. Follow project threat model and applicable policy; escalate high-impact ambiguity.
