// Real-browser drag regression for the visual editor (Puck canvas).
//
// This is the leg the DOM harness cannot cover: happy-dom has no layout, so
// a pointer drag starts there but never commits a reorder (see
// tests/adm-editor-drag-regression.test.ts). Only a real browser proves
// drag-reorder and drawer drag-to-add.
//
// Required environment (never hardcode a session here):
//   E2E_BASE_URL        e.g. https://residential-agent.com (admin origin)
//   E2E_EDITOR_PAGE_ID  a dedicated throwaway page; this spec edits its
//                       draft and autosaves. Do not point it at a live page.
//   E2E_ADMIN_SESSION   value of the admin_session cookie for a user with
//                       page.edit on that page's tenant, OR
//   E2E_STORAGE_STATE   path to a Playwright storageState JSON instead.
// Optional:
//   E2E_ALLOW_PUBLISH=1 also click Publish and assert the publish result.
//                       Off by default so a run never publishes by surprise.
//
// The page fixture is expected to contain at least three top-level blocks.
// Order is read from the canvas DOM (data-puck-component ids), so the spec
// does not depend on block types or copy.
import { expect, type FrameLocator, type Page, test } from '@playwright/test'

const pageId = process.env.E2E_EDITOR_PAGE_ID
const session = process.env.E2E_ADMIN_SESSION

test.skip(!pageId, 'E2E_EDITOR_PAGE_ID is not set')
test.skip(!session && !process.env.E2E_STORAGE_STATE, 'E2E_ADMIN_SESSION or E2E_STORAGE_STATE is not set')

function canvas(page: Page): FrameLocator {
  // The editor canvas iframe is #preview-frame (verified in a real browser
  // 2026-12-29); the preview dialog iframe comes later in the DOM and stays
  // empty until Preview is clicked.
  return page.frameLocator('#preview-frame')
}

async function blockOrder(page: Page): Promise<string[]> {
  return canvas(page)
    .locator('[data-puck-component]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-puck-component') ?? ''))
}

async function dragBlockAbove(page: Page, fromIndex: number, toIndex: number) {
  const blocks = canvas(page).locator('[data-puck-component]')
  const from = await blocks.nth(fromIndex).boundingBox()
  const to = await blocks.nth(toIndex).boundingBox()
  if (!from || !to) throw Error('Canvas block has no bounding box')
  const startX = from.x + from.width / 2
  const startY = from.y + Math.min(24, from.height / 2)
  const endY = to.y + 4
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  // dnd-kit needs intermediate moves to activate and track the drop target.
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(startX, startY + ((endY - startY) * i) / 12)
    await page.waitForTimeout(40)
  }
  await page.mouse.up()
  await page.waitForTimeout(600)
}

test.beforeEach(async ({ page, context, baseURL }) => {
  if (session && baseURL) {
    await context.addCookies([{ name: 'admin_session', value: session, url: baseURL }])
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/editor?pageId=${pageId}`)
  await expect(canvas(page).locator('[data-puck-component]').first()).toBeVisible({ timeout: 30_000 })
})

test('drag reorder commits and autosaves', async ({ page }) => {
  const before = await blockOrder(page)
  expect(before.length).toBeGreaterThanOrEqual(3)

  // Drag the third block above the second; first and last stay put.
  await dragBlockAbove(page, 2, 1)
  const after = await blockOrder(page)
  expect(after).toEqual([before[0], before[2], before[1], ...before.slice(3)])

  // Autosave (2s debounce) persists the new order.
  await expect(page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 15_000 })

  // Reload proves the reorder was stored, not just shown.
  await page.reload()
  await expect(canvas(page).locator('[data-puck-component]').first()).toBeVisible({ timeout: 30_000 })
  expect(await blockOrder(page)).toEqual(after)
})

test('drawer drag adds a block, outline duplicate and delete work, preview renders', async ({ page }) => {
  const before = await blockOrder(page)

  // Drag a Spacer from the component drawer into the canvas.
  const drawerItem = page.locator('[data-testid="drawer-item:Spacer"]').first()
  const dropzone = canvas(page).locator('[data-puck-dropzone]').first()
  const from = await drawerItem.boundingBox()
  const to = await dropzone.boundingBox()
  if (!from || !to) throw Error('Drawer item or dropzone has no bounding box')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 16; i++) {
    await page.mouse.move(
      from.x + from.width / 2 + ((to.x + to.width / 2 - (from.x + from.width / 2)) * i) / 16,
      from.y + from.height / 2 + ((to.y + 60 - (from.y + from.height / 2)) * i) / 16,
    )
    await page.waitForTimeout(40)
  }
  await page.mouse.up()
  await page.waitForTimeout(600)
  const afterAdd = await blockOrder(page)
  expect(afterAdd.length).toBe(before.length + 1)
  expect(afterAdd.some((id) => id.startsWith('Spacer-'))).toBe(true)

  // Duplicate then delete via the outline controls.
  // KNOWN PRODUCT BUG (reproduced 3x in a real browser 2026-12-29, VM and
  // test server): duplicate appears in the Puck canvas but never reaches
  // the draft — autosave payload excludes it, draft_version unchanged even
  // after manual save. The canvas count below passes; persistence does
  // not. When the fix lands, extend this to autosave+reload like the
  // reorder test and drop this comment. Until then this leg must not be
  // read as "duplicate works".
  await page.getByRole('button', { name: /Duplicate|复制/ }).first().click()
  await page.waitForTimeout(400)
  expect((await blockOrder(page)).length).toBe(afterAdd.length + 1)
  await page.getByRole('button', { name: /Delete|删除/ }).first().click()
  await page.waitForTimeout(400)
  expect((await blockOrder(page)).length).toBe(afterAdd.length)

  await expect(page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 15_000 })

  // Preview renders server HTML in the dialog iframe.
  await page.getByRole('button', { name: /^(Preview|预览)$/ }).click()
  const dialog = page.locator('dialog[open]')
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  await expect(dialog.locator('iframe')).toBeVisible()
})

test('publish succeeds when explicitly allowed', async ({ page }) => {
  test.skip(process.env.E2E_ALLOW_PUBLISH !== '1', 'E2E_ALLOW_PUBLISH is not 1')
  await page.getByRole('button', { name: /^(Publish|发布)$/ }).click()
  const dialog = page.locator('dialog[open]')
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  await expect(dialog).not.toContainText(/failed|失败/i)
})
