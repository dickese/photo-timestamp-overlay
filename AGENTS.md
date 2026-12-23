<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Photo Timestamp Overlay — project notes

- **Stack:** Next.js App Router + TypeScript + Tailwind CSS v4; Vitest for unit tests. No backend routes, no database, no extra runtime dependencies.
- **Pure logic vs browser code:** keep calculations in `src/lib/overlayLayout.ts` (no DOM APIs, directly unit-testable). Canvas/DOM access belongs only in `src/lib/canvasRenderer.ts` and Client Components.
- **Single source of truth:** `src/types/overlay.ts` owns `DEFAULT_OVERLAY_CONFIG`, the 960x1280 reference constants, and tuple/line types. Change layout defaults there, not in the component.
- **Layout contract:** `scale = width / 960`; right-aligned `x = width - rightMargin * scale`; bottom gap `(1280 - lastBaselineY) * scale` anchors the bottom line (index 3, city), and index 0 (timestamp) is the top line. For 3:4 images the bottom baseline equals `lastBaselineY * scale`. Read the doc comment on `calculateOverlayLayout` before changing vertical math.
- **Four lines only:** index 0 is the timestamp, 1 house number + street, 2 commune/ward, 3 city; rendered top-to-bottom in that order. Empty lines are skipped by the renderer but keep their slot.
- **Checks:** `npm run typecheck`, `npm test`, `npm run lint`, `npm run build`.
- **Out of scope for this demo:** Drive, EXIF parsing, style controls, backend/API routes. Batch processing (numbered folders + Excel address/time rules) is in scope — see FEAT-002 in the personal workspace (`D:\prj\photo-app\features\FEAT-002.yaml`); the interactive multi-image queue is FEAT-001. Pure batch logic lives in `src/lib/batchFiles.ts`, `addressMapping.ts`, `batchSchedule.ts`, `xlsxReader.ts` with unit tests alongside.
