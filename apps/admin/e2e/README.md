# Editor drag regression — real-browser leg

Two legs cover the visual editor:

| Leg | File | Runs where | Proves |
| --- | --- | --- | --- |
| DOM | `apps/admin/tests/adm-editor-drag-regression.test.ts` | vitest + happy-dom, in CI | Real Puck canvas order, drag start, duplicate, delete, text edit, autosave/preview/publish payloads (server actions mocked) |
| Browser | `apps/admin/e2e/editor-drag.spec.ts` | Playwright + Chromium, opt-in | Committed drag reorder + reload persistence, drawer drag-to-add, duplicate/delete, autosave status, preview dialog, publish (env-gated) |

The browser leg exists because happy-dom has no layout: measured
2026-12-28, a pointer drag there starts (`data-dnd-dragging` appears) but
Puck never computes a drop target (no `data-puck-line-placeholder`), so the
reorder does not commit. Only a real browser can prove it.

## Why this is not in CI yet

`@playwright/test` is not a dependency anywhere in the repo, there is no
Playwright config or e2e directory on main, and the test server has no
Chromium/Firefox binary and no `~/.cache/ms-playwright`. Adding the
dependency changes `pnpm-lock.yaml` and CI would need a browser download
step; that is an owner decision, so this spec is delivered ready to run
but not wired in.

## Run it

```bash
pnpm --filter @platform/admin add -D @playwright/test   # one-time, owner-approved
pnpm --filter @platform/admin exec playwright install chromium

E2E_BASE_URL=https://residential-agent.com \
E2E_EDITOR_PAGE_ID=<dedicated throwaway page id> \
E2E_ADMIN_SESSION=<admin_session cookie value> \
pnpm --filter @platform/admin exec playwright test
```

Notes:

- The spec edits and autosaves the target page's draft. Use a dedicated
  throwaway page on a demo/QA tenant, never a live merchant page.
- `E2E_STORAGE_STATE=<path>` can replace `E2E_ADMIN_SESSION`.
- Publish is skipped unless `E2E_ALLOW_PUBLISH=1`.
- Without the env vars every test skips with the missing variable named.
