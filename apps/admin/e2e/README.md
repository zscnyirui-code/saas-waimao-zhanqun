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

## CI wiring (owner decision 2026-12-29: test-server self-hosted gate)

`@playwright/test` is a root devDependency (pinned exact; root placement
keeps `next`'s optional `@playwright/test` peer unresolved, so the lockfile
change stays three packages with no peer-suffix cascade).

The `editor-drag-e2e` workflow runs on the test server's self-hosted
runners (`runs-on: [self-hosted, linux, x64, waimao-ci]`, the
`waimao-ci-1..4` set; each is systemd-limited to CPUQuota 350% /
MemoryMax 6G). Chromium headless shell is cached on the server under the
runner user's `~/.cache/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`), so the
install step is a no-op until the Playwright version changes; system
libraries were installed once by root (libnss3, libatk, libgbm, ...).
Verified 2026-12-29: headless shell 160.0.8195.19 launches as the runner
user, waimao services untouched; `fonts-noto-cjk` also installed so zh-CN
UI screenshots are not tofu. The same day's real-browser runs proved drag
reorder, drawer add, delete, text edit, theme, preview and publish, and
found a product bug: **duplicate renders in the canvas but never autosaves
to the draft** (3 reproductions). The spec documents this at the duplicate
step; do not read a green run as duplicate working until that assertion
covers autosave+reload.

Triggers: `push` to main on editor-related paths, plus manual dispatch.
Never on pull requests — the repository is public and fork PR code must
not run on this server, and same-repo PR code must not touch the session
fixture. The spec runs against the **deployed** admin
(`https://admin.residential-agent.com`), so it gates what is live on the
test server, not PR code; the DOM leg above remains the per-PR gate.
On push it may race the deploy job, so it waits for the admin login page
to answer 200 first and may test the previous deploy; dispatch after a
deploy for an exact retest.

Session fixture, no secrets in repo or GitHub: the job mints a 30-minute
admin session on the server through a root-installed helper
(`infra/ci-runner/e2e-session-helper.sh`, installed as
`/usr/local/bin/waimao-e2e-session` with a narrow sudoers rule for the
runner user), runs the spec against one fixed throwaway demo page, then
revokes the session. One-time root setup on the test server:

1. Dedicated throwaway tenant/page (>= 3 top-level blocks) and a user with
   `page.edit` on it. Never a live merchant page; the spec edits and
   autosaves the draft and does not restore it.
2. Install the helper + `/etc/waimao-e2e-session.env` (tenant id, user
   email, page id, psql wrapper) + sudoers rule, per the helper header.
3. Dispatch `editor-drag-e2e` once and confirm green.

## Run it locally

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium

E2E_BASE_URL=https://admin.residential-agent.com \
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
