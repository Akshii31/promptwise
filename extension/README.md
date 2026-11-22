# PromptWise extension

Chrome Manifest V3 extension built with WXT, React, TypeScript and Tailwind CSS v4.

```bash
npm run dev        # development build with HMR
npm run compile    # TypeScript check
npm test           # component tests (Vitest + jsdom + Testing Library)
npm run test:watch # tests in watch mode
npm run build      # production build -> .output/chrome-mv3
```

## Structure

- `entrypoints/popup/` — compact toolbar surface.
- `entrypoints/sidepanel/` — full-height workspace beside the current tab.
- `components/OptimizerWorkspace.tsx` — shared optimizer flow used by both surfaces.
- `components/` — UI: editor, model/mode selectors, optimize button, error notice, results,
  token stats, validation badge, copy button, side panel launcher.
- `hooks/` — `useOptimizer` state machine and `useCopyToClipboard`.
- `services/optimization.ts` — the `OptimizationService` contract plus the current service,
  which makes no network request and throws `OptimizationUnavailableError`.
- `lib/` — prompt limits/options and metric formatting (`Unavailable` instead of guesses).
- `test/` — Vitest setup and test-only result fixtures.
- `styles/theme.css` — Tailwind import plus light/dark design tokens.

## Current behavior

Prompts are held only in component state. Optimizing calls the service interface, which in
this phase reports that the backend is not connected; no prompt is transmitted, stored, or
fabricated into a result. Missing token metrics always render as `Unavailable`.

The results view is fully built and tested, but unreachable in production until a real
service returns data.

The extension declares only the `storage` permission (plus `sidePanel`, added by WXT for
the side panel entrypoint) and no host permissions. It never reads or modifies other sites.

See the repository root `README.md` for project status and roadmap.
