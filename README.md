# Photo Timestamp Overlay

A Next.js application for working with photos and timestamp overlays.

## Tech stack
- Next.js 16.5.3
- React 19.3.1
- TypeScript
- Tailwind CSS 4

## Development

```bash
npm install
npm run dev
```

Useful checks:

```bash
npm run lint
npm run build
```

## Agent workflow

This repository adopts the Agentic Development Framework conventions.

- Repository-wide agent rules: `AGENTS.md`
- Canonical project skills: `.agents/skills/`
- Skill inventory and always-on policy: `.agents/skills/registry.yaml`
- Framework architecture and governance: `specifications/architecture/`
- Canonical artifact templates: `templates/`
- Task/context/skill schemas: `specifications/schemas/`
- Reusable workflow templates: `workflow-templates/`

The four core skills are always applicable. Specialized skills should be selected only when their task triggers match. Do not load all skill bodies into every task.

The framework integration is being evaluated on a dedicated branch. The application code is intentionally unchanged during the initial integration.
