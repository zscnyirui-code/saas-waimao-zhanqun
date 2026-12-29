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

## CI wiring

`@playwright/test` is a root devDependency (pinned exact; root placement
keeps `next`'s optional `@playwright/test` peer unresolved, so the lockfile
change stays three packages with no peer-suffix cascade). CI runs the spec
only from the manually dispatched `editor-drag-e2e` workflow, which
installs Chromium on the runner and fails loudly when its configuration is
missing instead of skipping green.

It deliberately does **not** run on pull requests: PR CI executes PR code
and must not receive secrets, and this spec needs an admin session. It also
runs against the deployed admin origin, so it proves the deployed editor,
not the PR's code; the DOM leg above is the per-PR gate.

One-time owner setup before the first dispatch:

1. Create a dedicated throwaway tenant/page (at least three top-level
   blocks) and a user with `page.edit` on it. Never a live merchant page.
2. Mint a short-lived `admin_session` for that user (server-side session
   row, as done for demo1 on 2026-12-28) and store it as the repository
   secret `E2E_ADMIN_SESSION`. Sessions expire; when the job starts failing
   on login, mint a fresh one and update the secret. A longer-term design
   is minting the session inside the job via the existing test-server
   deploy environment so no long-lived session secret exists; that expands
   the deploy key's use and needs its own owner decision.
3. Dispatch `editor-drag-e2e` with that page id. Once it is green and the
   secret rotation is understood, a `schedule:` trigger can be added.

## Run it locally

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium

E2E_BASE_URL=https://residential-agent.com \
E2E_EDITOR_PAGE_ID=<dedicated throwaway page id> \
E2E_ADMIN_SESSION=<admin_session cookie value> \
pnpm test:e2e:drag
```

Notes:

- The spec edits and autosaves the target page's draft. Use a dedicated
  throwaway page on a demo/QA tenant, never a live merchant page.
- `E2E_STORAGE_STATE=<path>` can replace `E2E_ADMIN_SESSION`.
- Publish is skipped unless `E2E_ALLOW_PUBLISH=1`.
- Without the env vars every test skips with the missing variable named.
