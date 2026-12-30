// biome-ignore-all lint/performance/useDomNodeTextContent: a person reads what is on the screen, not what the markup holds
// Real-browser acceptance of the easy editor: everything a beginner does, with a real pointer, against a running admin.
//
// The unit tests cannot stand in for it: happy-dom has no layout, so nothing is ever dropped, and they never see the
// buyer page. Every change here is checked twice: on the canvas, and again after a reload, which reads the stored draft.
// (2026-12-29: a copied section showed on the canvas and never reached the draft.)
//
// Environment (the names editor-drag.spec.ts uses; never put a session in this file):
//   E2E_BASE_URL         the admin's address
//   E2E_EDITOR_PAGE_ID   a page of a demo shop, never a live merchant's. It needs an inquiry form, and the shop needs
//                        four live products.
//   E2E_ADMIN_SESSION    the admin_session cookie of someone who may edit and publish that page, or
//   E2E_STORAGE_STATE    a Playwright storageState file instead
//   E2E_ALLOW_PUBLISH=1  also run the tests that publish. Without it they are skipped, and the acceptance is not complete.
//   E2E_ALLOW_TEMPLATE=1 also use a template. A template adds pages to the shop, and those stay: only on a shop made for it.
//   E2E_TEMPLATE_ID      which of the ten; the first when it is not set
//   E2E_SPARSE_PAGE_ID   a page of the same shop saved before the easy editor, with optional words left out (a headline with
//                        nothing under it, products without a title). The test that opens it is skipped without one.
//   E2E_BUYER_URL        the shop as buyers open it, when it is not at its own public address
//
// Demo data: every test puts the page, the look and the animation back as it found them, whether it passed or not, and
// the tests that publish then publish the page they began with. Restoring adds versions to the page's history.
import { type BrowserContext, test as base, expect, type FrameLocator, type Locator, type Page } from '@playwright/test'

const pageId = process.env.E2E_EDITOR_PAGE_ID ?? ''
const session = process.env.E2E_ADMIN_SESSION
const mayPublish = process.env.E2E_ALLOW_PUBLISH === '1'
/** how often defect tests repeat what used to fail only sometimes */
const TIMES = 10

interface Look {
  siteId: string
  themeId: string
  overrides: Record<string, unknown>
  updatedAt: string
}

interface Point {
  x: number
  y: number
}

const middle = (box: { x: number; y: number; width: number; height: number }): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
const typeOf = (id: string) => id.replace(/-[0-9a-f]{8}-[0-9a-f-]{27}$/, '')

/** The easy editor as a person uses it. */
class Editor {
  constructor(readonly page: Page) {}

  get canvas(): FrameLocator {
    return this.page.frameLocator('#preview-frame')
  }

  async open(id = pageId): Promise<void> {
    await this.page.goto(`/editor?pageId=${id}`)
    await this.ready()
  }

  async ready(): Promise<void> {
    await expect(this.page.locator('[data-editor-window]')).toBeVisible({ timeout: 45_000 })
    await expect(this.canvas.locator('[data-puck-component]').first()).toBeVisible({ timeout: 45_000 })
    // the first card of the library is drawn once the editor answers to clicks
    await expect(this.page.locator('[data-section-card]').first()).toBeVisible({ timeout: 45_000 })
    await this.settled()
  }

  /** Waits until the page has stopped moving: sections glide to their new place. */
  async settled(): Promise<void> {
    let before = ''
    await expect
      .poll(
        async () => {
          const now = JSON.stringify(
            await this.canvas.locator('[data-puck-component]').evaluateAll((all) => all.map((e) => [e.getBoundingClientRect().top, e.clientHeight])),
          )
          const same = now === before
          before = now
          return same
        },
        { intervals: [150], timeout: 10_000 },
      )
      .toBe(true)
  }

  section(id: string): Locator {
    return this.canvas.locator(`[data-puck-component="${id}"]`)
  }

  /** The sections of the page from top to bottom, without what stands inside another one */
  async order(): Promise<string[]> {
    return this.canvas
      .locator('[data-puck-component]')
      .evaluateAll((all) => all.filter((e) => !e.parentElement?.closest('[data-puck-component]')).map((e) => e.getAttribute('data-puck-component') ?? ''))
  }

  /** The change is stored: the bar says so, and a new visit shows the same sections in the same order. */
  async stored(): Promise<void> {
    const shown = await this.order()
    await expect(this.page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
    await this.page.reload()
    await this.ready()
    expect(await this.order(), 'after a reload the page has the sections that were on the canvas').toEqual(shown)
  }

  async tool(name: 'add' | 'combinations' | 'templates' | 'style' | 'motion' | 'pages'): Promise<void> {
    const button = this.page.locator(`[data-editor-tool="${name}"]`)
    if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
  }

  private card(type: string): Locator {
    return this.page.locator(`[data-section-card="${type}"]`).first()
  }

  /** Runs what adds one section and returns the id of that section. */
  async added(run: () => Promise<void>): Promise<string> {
    const before = await this.order()
    await run()
    await expect.poll(async () => (await this.order()).length, { message: 'one section more' }).toBe(before.length + 1)
    await this.settled()
    const fresh = (await this.order()).filter((id) => !before.includes(id))
    expect(fresh).toHaveLength(1)
    return fresh[0] as string
  }

  /** A click on a picture of the library */
  async add(type: string): Promise<string> {
    await this.tool('add')
    const id = await this.added(async () => {
      await this.card(type).scrollIntoViewIfNeeded()
      await this.card(type).getByRole('button').click()
    })
    expect(typeOf(id)).toBe(type)
    return id
  }

  async drag(from: Point, to: Point): Promise<void> {
    const { mouse } = this.page
    await mouse.move(from.x, from.y)
    await mouse.down()
    // dnd-kit starts a drag after some movement and follows it from move to move
    for (let i = 1; i <= 20; i++) {
      await mouse.move(from.x + ((to.x - from.x) * i) / 20, from.y + ((to.y - from.y) * i) / 20)
      await this.page.waitForTimeout(25)
    }
    await this.page.waitForTimeout(400)
    await mouse.up()
    await this.settled()
  }

  /** Drags a picture of the library to a point of the page */
  async dragIn(type: string, to: () => Promise<Point>): Promise<void> {
    await this.tool('add')
    await this.card(type).scrollIntoViewIfNeeded()
    await this.page.waitForTimeout(400)
    await this.drag(middle(await box(this.card(type))), await to())
  }

  async show(target: Locator): Promise<void> {
    await target.evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await this.settled()
  }

  /** A real pointer, not a click on the element: the editor lays its own outline over the page. */
  async press(target: Locator): Promise<void> {
    await this.show(target)
    const at = middle(await box(target))
    await this.page.mouse.move(at.x, at.y, { steps: 5 })
    await this.page.waitForTimeout(200)
    await this.page.mouse.click(at.x, at.y)
  }

  /** Selects a section by a press on its empty edge, which edits nothing */
  async select(id: string): Promise<void> {
    const bar = this.canvas.locator('[data-section-toolbar]')
    await this.show(this.section(id))
    if ((await bar.count()) > 0 && (await bar.getAttribute('data-section-toolbar')) === id) return
    const at = await box(this.section(id))
    const top = Math.max(at.y, (await box(this.page.locator('#preview-frame'))).y)
    // the plus button of the section above reaches a little over the left corner
    const to = at.height > 60 ? { x: at.x + 6, y: top + 40 } : { x: at.x + at.width / 2, y: top + at.height / 2 }
    await this.page.mouse.move(to.x, to.y, { steps: 4 })
    await this.page.waitForTimeout(150)
    await this.page.mouse.click(to.x, to.y)
    await expect(bar).toHaveAttribute('data-section-toolbar', id)
    await this.settled()
  }

  /** A button of the bar on the selected section */
  button(name: 'drag' | 'up' | 'down' | 'look' | 'columns' | 'space' | 'copy' | 'remove'): Locator {
    return this.canvas.locator(`[data-section-tool="${name}"]`)
  }

  /** Opens look, columns or space and presses another choice than the one in use */
  async choose(id: string, panel: 'look' | 'columns' | 'space', which: 'first' | 'last' = 'first'): Promise<void> {
    await this.select(id)
    const open = this.canvas.locator(`[data-section-panel="${panel}"]`)
    if ((await open.count()) === 0) await this.button(panel).click()
    await expect(open).toBeVisible()
    await open.locator('button[aria-pressed="false"]')[which]().click()
    await this.button(panel).click()
    await expect(open).toHaveCount(0)
    await this.settled()
  }

  /** Types over the words under the pointer */
  async type(target: Locator, words: string, end: 'Enter' | 'Escape' = 'Enter'): Promise<void> {
    await this.press(target)
    await expect(this.canvas.locator('[data-ec-typing]')).toHaveCount(1)
    await this.page.keyboard.press('ControlOrMeta+A')
    await this.page.keyboard.type(words, { delay: 10 })
    await this.page.keyboard.press(end)
    await expect(this.canvas.locator('[data-ec-typing]')).toHaveCount(0)
  }

  /** Presses Publish and waits for the result, which must always show */
  async publish(): Promise<'live' | 'failed' | 'unknown'> {
    const line = this.page.locator('[data-publish-line]')
    const button = this.page.getByRole('button', { name: /^(Publish|发布)$/ })
    await button.click()
    await expect(this.page.locator('[data-editor-window]')).toHaveAttribute('aria-busy', 'true')
    await expect(line, 'every publish ends with a result in the bar').toBeVisible({ timeout: 90_000 })
    return (await line.getAttribute('data-publish-line')) as 'live' | 'failed' | 'unknown'
  }

  /** The dialog with the details of a publish, when there is one */
  async closeDialog(): Promise<void> {
    const dialog = this.page.locator('dialog[open]')
    if ((await dialog.count()) > 0) await this.page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
}

async function box(target: Locator) {
  const found = await target.boundingBox()
  if (!found) throw Error('This is not on the screen')
  return found
}

// ---------------------------------------------------------------- the demo data, before and after

interface Before {
  pageId: string
  version: number
  look: Look
}

async function readJson<T>(context: BrowserContext, path: string): Promise<T> {
  const answer = await context.request.get(path)
  expect(answer.ok(), `${path} answers ${answer.status()}`).toBe(true)
  return (await answer.json()) as T
}

const versionNow = async (context: BrowserContext, id: string) =>
  (await readJson<{ currentDraftVersion: number }>(context, `/api/merchant/pages/${id}/saved-versions`)).currentDraftVersion
const lookNow = (context: BrowserContext) => readJson<Look>(context, '/api/merchant/site/theme')

/** The languages of the page that differ between two versions of it, as the server compares them */
async function changedBetween(context: BrowserContext, id: string, from: number, to: number): Promise<string[]> {
  if (from === to) return []
  const { locales } = await readJson<{ locales: { locale: string; change: string }[] }>(
    context,
    `/api/merchant/pages/${id}/saved-versions/compare?from=${from}&to=${to}`,
  )
  return locales.filter(({ change }) => change !== 'UNCHANGED' && change !== 'ABSENT_BOTH').map(({ locale }) => locale)
}

/** Puts the page back with the version history of the advanced editor, and the look with the call the style panel makes. */
async function restore(page: Page, before: Before): Promise<void> {
  const context = page.context()
  const look = await lookNow(context)
  if (look.themeId !== before.look.themeId || JSON.stringify(look.overrides) !== JSON.stringify(before.look.overrides)) {
    const saved = await context.request.put(`/api/merchant/sites/${look.siteId}/theme`, {
      headers: { origin: new URL(page.url()).origin },
      data: {
        themeId: before.look.themeId,
        overrides: before.look.overrides,
        rearrangeBlocks: false,
        mode: 'switch_template',
        inquiryAccentPreset: 'indigo',
        applyScope: 'draft_only',
        publish: false,
        baseUpdatedAt: look.updatedAt,
      },
    })
    expect(saved.ok(), 'the look is put back').toBe(true)
  }
  const changed = async () => changedBetween(context, before.pageId, before.version, await versionNow(context, before.pageId))
  if ((await changed()).length > 0) {
    await page.goto(`/editor?pageId=${before.pageId}&view=advanced`)
    await page.locator('summary', { hasText: /Version history|版本历史/ }).click()
    const row = page.locator('li', { has: page.getByText(new RegExp(`^(Version ${before.version}|第 ${before.version} 版)$`)) })
    // the editor loads the page again once the version is back
    await Promise.all([page.waitForEvent('load', { timeout: 30_000 }), row.getByRole('button', { name: /^(Restore|恢复此版)$/ }).click()])
  }
  await expect.poll(changed, { message: 'the page is as it was before the test', timeout: 30_000 }).toEqual([])
}

const test = base.extend<{ demoData: Before; editor: Editor }>({
  demoData: [
    async ({ page, context, baseURL }, use) => {
      if (session && baseURL) await context.addCookies([{ name: 'admin_session', value: session, url: baseURL }])
      const before = { pageId, version: await versionNow(context, pageId), look: await lookNow(context) }
      await use(before)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      if (page.url() === 'about:blank') await page.goto('/site')
      await restore(page, before)
    },
    { auto: true, timeout: 120_000 },
  ],
  editor: async ({ page, demoData }, use) => {
    expect(demoData.version).toBeGreaterThan(0)
    const editor = new Editor(page)
    await editor.open()
    await use(editor)
  },
})

test.skip(!pageId, 'E2E_EDITOR_PAGE_ID is not set')
test.skip(!session && !process.env.E2E_STORAGE_STATE, 'E2E_ADMIN_SESSION or E2E_STORAGE_STATE is not set')
test.setTimeout(180_000)

// ---------------------------------------------------------------- the window

test('the editor opens in a window of its own and Close goes back to the admin', async ({ page, context }) => {
  await page.goto('/site')
  const [own] = await Promise.all([
    context.waitForEvent('page'),
    page
      .locator('a[href^="/editor"]:visible, button:visible')
      .getByText(/^(Open Editor|打开编辑器)$/i)
      .first()
      .click(),
  ])
  const editor = new Editor(own)
  await editor.ready()
  const size = own.viewportSize() ?? { width: 0, height: 0 }
  expect(await box(own.locator('[data-editor-window]'))).toMatchObject({ x: 0, y: 0, width: size.width, height: size.height })
  await expect(own.locator('nav:visible a[href="/products"]'), 'nothing of the admin around it').toHaveCount(0)
  for (const button of [/^(Save draft|保存草稿)$/, /^(Preview|预览)$/, /^(Publish|发布)$/])
    await expect(own.getByRole('button', { name: button })).toBeVisible()
  await own.locator('[data-editor-close]').click()
  await expect.poll(() => own.isClosed() || !own.url().includes('/editor')).toBe(true)
})

test('phone and computer views change the width of the page', async ({ editor, page }) => {
  const width = () => page.locator('#preview-frame').evaluate((frame) => (frame as HTMLIFrameElement).contentWindow?.innerWidth ?? 0)
  const wide = await width()
  await page.locator('[data-editor-device="phone"]').click()
  await expect.poll(width).toBeLessThan(500)
  await page.locator('[data-editor-device="desktop"]').click()
  await expect.poll(width).toBe(wide)
  expect(wide).toBeGreaterThan(900)
  await editor.settled()
})

test('words a beginner reads, no boxes for numbers, and the advanced editor behind its own button', async ({ editor, page }) => {
  await editor.add('ProductGrid')
  const seen = page.locator('[data-editor-window]')
  for (const tool of ['add', 'templates', 'style', 'motion', 'pages'] as const) {
    await editor.tool(tool)
    await page.waitForTimeout(500)
    expect((await seen.innerText()).match(/\b(components?|containers?|variants?)\b|组件|容器|变体/gi) ?? [], `words in ${tool}`).toEqual([])
    await expect(seen.locator('input[type="number"]')).toHaveCount(0)
  }
  await page.locator('[data-editor-advanced]').click()
  await expect(seen).toHaveCount(0)
  await expect(editor.canvas.locator('[data-puck-component]').first()).toBeVisible({ timeout: 30_000 })
})

// ---------------------------------------------------------------- free layout

test('drag a section from the library onto the page', async ({ editor, page }) => {
  const first = (await editor.order())[0] as string
  const id = await editor.added(() =>
    editor.dragIn('FeatureStrip', async () => {
      await editor.canvas.locator('body').evaluate(() => window.scrollTo(0, 0))
      const at = await box(editor.section(first))
      return { x: at.x + at.width / 2, y: Math.min(at.y + at.height - 10, 860) }
    }),
  )
  expect(typeOf(id)).toBe('FeatureStrip')
  expect((await editor.section(id).innerText()).trim().length, 'it comes with sample words').toBeGreaterThan(20)
  await editor.stored()
  await expect(page.locator('[data-editor-window]')).toBeVisible()
})

test('drag a section from the library into a column', async ({ editor }) => {
  const columns = await editor.add('Columns')
  const inside = editor.section(columns).locator('[data-puck-component]')
  const before = await inside.count()
  await editor.dragIn('RichText', async () => {
    await editor.show(editor.section(columns))
    const at = await box(editor.section(columns))
    return { x: at.x + at.width / 4, y: at.y + at.height / 2 }
  })
  await expect(inside).toHaveCount(before + 1)
  await editor.stored()
  await expect(inside).toHaveCount(before + 1)
})

test('reorder by dragging, and with the Up and Down buttons', async ({ editor }) => {
  await editor.add('FeatureStrip')
  const text = await editor.add('RichText')
  const before = await editor.order()
  const at = before.indexOf(text)
  const above = before[at - 1] as string
  await editor.select(text)
  const target = await box(editor.section(above))
  await editor.drag(middle(await box(editor.button('drag'))), { x: target.x + target.width / 2, y: target.y + Math.min(12, target.height / 4) })
  const dragged = before.filter((id) => id !== text)
  dragged.splice(at - 1, 0, text)
  expect(await editor.order(), 'the dragged section stands above the one it was dropped on').toEqual(dragged)
  await editor.stored()

  await editor.select(text)
  await editor.button('down').click()
  await expect.poll(() => editor.order()).toEqual(before)
  await editor.stored()
  await editor.select(text)
  await editor.button('up').click()
  await expect.poll(() => editor.order()).toEqual(dragged)
})

test('copy and delete a section, with undo and redo', async ({ editor, page }) => {
  const id = await editor.add('FeatureStrip')
  await editor.type(editor.section(id).locator('h2, h3, strong, p').first(), 'Copied with my own words')
  await editor.select(id)
  const before = await editor.order()
  const copy = await editor.added(() => editor.button('copy').click())
  expect(await editor.order(), 'the copy stands right below').toEqual(before.toSpliced(before.indexOf(id) + 1, 0, copy))
  // the copy that was on the canvas but not in the draft
  await editor.stored()
  await expect(editor.section(copy)).toContainText('Copied with my own words')

  await editor.select(copy)
  await editor.button('remove').click()
  await expect.poll(() => editor.order()).toEqual(before)
  await page.locator('[data-editor-undo]').click()
  await expect.poll(async () => (await editor.order()).length).toBe(before.length + 1)
  await page.locator('[data-editor-redo]').click()
  await expect.poll(() => editor.order()).toEqual(before)
  await editor.stored()
})

test('the plus button adds the section right after the one it is on', async ({ editor, page }) => {
  const first = (await editor.order())[0] as string
  await editor.select(first)
  await editor.canvas.locator(`[data-section-plus="${first}"]`).click()
  await expect(page.locator('[data-insert-place]')).toBeVisible()
  const id = await editor.add('RichText')
  expect((await editor.order())[1]).toBe(id)
  await editor.stored()
})

test('looks, columns and space change with one press on a picture', async ({ editor }) => {
  const grid = await editor.add('ProductGrid')
  const drawn = () => editor.section(grid).evaluate((e) => `${e.clientHeight} ${e.innerHTML.replace(/ data-ec-[a-z]+="[^"]*"/g, '')}`)
  for (const [panel, which] of [
    ['columns', 'first'],
    ['space', 'last'],
    ['look', 'first'],
  ] as const) {
    const was = await drawn()
    await editor.choose(grid, panel, which)
    await expect.poll(drawn, { message: `${panel} changes the section` }).not.toBe(was)
  }
  await editor.select(grid)
  await editor.button('look').click()
  await expect(editor.canvas.locator('[data-section-panel="look"] [data-section-thumbnail]').first(), 'looks are pictures').toBeVisible()
  await editor.button('look').click()
  const chosen = await editor.section(grid).innerHTML()
  await editor.stored()
  const kept = (html: string) => html.replace(/ (data-ec-[a-z]+|style|src)="[^"]*"/g, '')
  await expect.poll(async () => kept(await editor.section(grid).innerHTML())).toBe(kept(chosen))
})

// ---------------------------------------------------------------- click to edit

test('click words to change them; Escape puts the old ones back', async ({ editor }) => {
  const id = await editor.add('Heading')
  const words = editor.section(id).locator('h1, h2, h3').first()
  const sample = await words.innerText()
  await editor.type(words, 'Never mind', 'Escape')
  await expect(words).toHaveText(sample)
  await editor.type(words, 'Lamps made for you')
  await expect(words).toHaveText('Lamps made for you')

  const banner = await editor.add('CtaBanner')
  const button = editor.section(banner).locator('.btn').first()
  await editor.type(button, 'Ask us now')
  await expect(button).toHaveText('Ask us now')
  await editor.stored()
  await expect(words).toHaveText('Lamps made for you')
  await expect(button).toHaveText('Ask us now')
})

test('click a picture to swap it, and drag a section by its picture', async ({ editor, page }) => {
  const id = await editor.add('Image')
  const picture = editor.section(id).locator('img, [class*="media"], figure').first()
  await editor.press(picture)
  const dialog = page.locator('dialog[open], [role="dialog"]')
  await expect(dialog).toBeVisible()
  const other = dialog.locator('[data-tile]:not([data-disabled="true"])')
  await expect(dialog.locator('[data-tile], p').first()).toBeVisible()
  await page.waitForTimeout(1_500)
  test.skip((await other.count()) < 2, 'this shop has fewer than two pictures that may be shown')
  const src = () => editor.section(id).locator('img').first().getAttribute('src')
  const was = await editor
    .section(id)
    .locator('img')
    .count()
    .then((n) => (n > 0 ? src() : null))
  const now = await dialog.locator('[data-tile]').evaluateAll((tiles) => tiles.findIndex((tile) => /In use|正在使用/.test(tile.textContent ?? '')))
  await other.nth(now === 0 ? 1 : 0).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(src).not.toBe(was)
  const chosen = await src()
  await editor.stored()
  await expect.poll(src).toBe(chosen)

  // the browser must not start its own drag of the picture
  const before = await editor.order()
  const at = before.indexOf(id)
  const above = before[at - 1] as string
  await editor.show(editor.section(id))
  const target = await box(editor.section(above))
  await editor.drag(middle(await box(editor.section(id).locator('img').first())), { x: target.x + target.width / 2, y: Math.max(target.y + 12, 90) })
  expect((await editor.order()).indexOf(id), 'the section moved up with its picture').toBeLessThan(at)
  await expect(dialog, 'letting go is not a click').toHaveCount(0)
  await editor.stored()
})

test('click a product to swap it', async ({ editor, page }) => {
  const id = await editor.add('ProductGrid')
  const shown = () =>
    editor
      .section(id)
      .locator('[data-product-id]')
      .evaluateAll((all) => all.map((e) => e.getAttribute('data-product-id')))
  const before = await shown()
  expect(before.length, 'the section shows the products of this shop').toBeGreaterThan(0)
  await editor.press(editor.section(id).locator('[data-product-id]').first())
  const tiles = page.locator('[role="dialog"] [data-tile], dialog[open] [data-tile]')
  await expect(tiles.first()).toBeVisible()
  const ids = await tiles.evaluateAll((all) => all.map((e) => e.getAttribute('data-tile')))
  const wanted = (ids.find((one) => !before.includes(one)) ?? ids.find((one) => one !== before[0])) as string
  await tiles.and(page.locator(`[data-tile="${wanted}"]`)).click()
  await expect.poll(async () => (await shown())[0]).toBe(wanted)
  const after = await shown()
  await editor.stored()
  await expect.poll(shown).toEqual(after)
})

test('defect 1: the choice of products says what it is for', async ({ editor, page }) => {
  const id = await editor.add('ProductGrid')
  await editor.select(id)
  const label = page.getByText(/^(Products to show|显示哪些产品)$/)
  await expect(label).toBeVisible()
  const choice = page.getByLabel(/^(Products to show|显示哪些产品)$/)
  await label.click()
  await expect(choice).toBeFocused()
  const [words, field] = [await box(label), await box(choice)]
  expect(words.y + words.height, 'the words stand above the choice').toBeLessThanOrEqual(field.y + 2)
})

// ---------------------------------------------------------------- saved combinations

test(`defect 2: a saved combination holds every section that was chosen, ${TIMES} times`, async ({ editor, page }) => {
  test.setTimeout(400_000)
  const names: string[] = []
  await editor.add('FeatureStrip')
  await editor.add('RichText')
  await editor.add('CtaBanner')
  const panel = page.locator('[data-combinations]')
  const saved = (name: string) => panel.locator('[data-combination]', { has: page.getByText(name, { exact: true }) })
  try {
    for (let round = 0; round < TIMES; round++) {
      const all = await editor.order()
      const wanted = 2 + (round % (Math.min(all.length, 5) - 1))
      // a section is selected on the page first: it is ticked for the person, and the click on it must not take it away
      const selected = all[round % all.length] as string
      await editor.tool('add')
      await editor.select(selected)
      await editor.tool('combinations')
      const rows = panel.locator('fieldset [role="checkbox"]')
      await expect(rows).toHaveCount(all.length)
      const start = all.indexOf(selected)
      for (let i = 0; i < wanted; i++) await rows.nth((start + i) % all.length).click()
      await expect(panel.locator('[data-chosen-count]')).toHaveText(new RegExp(`(^|\\D)${wanted}(\\D|$)`))
      const name = `E2E ${Date.now().toString(36)} no ${round} x`
      await panel.getByRole('textbox').fill(name)
      names.push(name)
      await panel.locator('button[type="submit"]').click()
      await expect(panel.locator('[data-stored-count]')).toHaveText(new RegExp(`(^|\\D)${wanted}(\\D|$)`), { timeout: 20_000 })
      await expect(saved(name)).toContainText(new RegExp(`(^|\\D)${wanted} (blocks|个区块)`))
    }
    // what the server holds, read again
    await page.reload()
    await editor.ready()
    await editor.tool('combinations')
    for (const [round, name] of names.entries()) {
      const wanted = 2 + (round % (Math.min((await editor.order()).length, 5) - 1))
      await expect(saved(name)).toContainText(new RegExp(`(^|\\D)${wanted} (blocks|个区块)`))
    }
    // and all of them arrive on the page
    const before = (await editor.order()).length
    await saved(names[1] as string)
      .getByRole('button', { name: /^(Add to page|加到页面)/ })
      .click()
    await expect.poll(async () => (await editor.order()).length).toBe(before + 3)
    await editor.stored()
  } finally {
    await editor.tool('combinations')
    for (const name of names) {
      if ((await saved(name).count()) === 0) continue
      await saved(name)
        .getByRole('button', { name: /^(Delete|删除)/ })
        .click()
      await page
        .locator('[role="alertdialog"], [role="dialog"], dialog[open]')
        .getByRole('button', { name: /^(Delete|删除)$/ })
        .click()
      await expect(saved(name)).toHaveCount(0)
    }
  }
})

// ---------------------------------------------------------------- colors, animation, templates

test('one press changes the colors and letters of the whole site, and one brings them back', async ({ editor, page }) => {
  const colors = () =>
    editor.canvas
      .locator('[data-puck-component]')
      .first()
      .evaluate((e) => {
        const style = getComputedStyle(e.querySelector('h1, h2, h3, p') ?? e)
        const button = e.ownerDocument.querySelector('.btn, button[type="submit"]')
        return [style.fontFamily, style.color, button ? getComputedStyle(button).backgroundColor : ''].join('|')
      })
  const was = await colors()
  await editor.tool('style')
  const themes = page.locator('[data-one-click-theme] [data-theme-id]')
  await expect(themes.first()).toBeVisible()
  expect(await themes.count()).toBeGreaterThanOrEqual(10)
  for (const n of [0, 1, 2]) {
    await themes.and(page.locator('[aria-pressed="false"]')).nth(n).click()
    const question = page.locator('[data-look-question]')
    if (await question.isVisible()) await question.getByRole('button').first().click()
    await expect(page.locator('[data-one-click-theme]')).toHaveAttribute('aria-busy', 'false')
    if ((await colors()) !== was) break
  }
  await expect.poll(colors).not.toBe(was)
  const now = await colors()
  await page.reload()
  await editor.ready()
  await expect.poll(colors).toBe(now)
})

test('animation: a style, a speed, off and on again, kept for the site', async ({ editor, page }) => {
  await editor.tool('motion')
  const panel = page.locator('[data-motion-panel]')
  const themes = panel.locator('[data-motion-theme]')
  const onOff = panel.getByRole('switch')
  await expect(onOff).toBeVisible()
  const saved = () => expect(panel.getByText(/^(Saved\. |已保存)/)).toBeVisible()
  const speeds = panel.locator('[data-motion-speed]')
  const wasOn = (await onOff.getAttribute('aria-checked')) === 'true'
  if (!wasOn) await onOff.click()
  await expect(themes).toHaveCount(3)
  const pressed = (of: Locator) =>
    of.evaluateAll((all) =>
      all.findIndex((e) => e.getAttribute('aria-pressed') === 'true' || e.getAttribute('aria-checked') === 'true' || e.getAttribute('data-state') === 'on'),
    )
  const [theme, speed] = [await pressed(themes), await pressed(speeds)]
  try {
    await themes.nth((theme + 1) % 3).click()
    await expect(themes.nth((theme + 1) % 3)).toHaveAttribute('aria-pressed', 'true')
    await saved()
    await speeds.nth((speed + 1) % 3).click()
    await saved()
    await onOff.click()
    await expect(themes).toHaveCount(0)
    await saved()
    await page.reload()
    await editor.ready()
    await editor.tool('motion')
    await expect(onOff, 'off stays off').toHaveAttribute('aria-checked', 'false')
    await onOff.click()
    await expect(themes.nth((theme + 1) % 3), 'the chosen style is still there').toHaveAttribute('aria-pressed', 'true')
  } finally {
    if ((await onOff.getAttribute('aria-checked')) !== 'true') await onOff.click()
    await themes.nth(theme).click()
    await speeds.nth(speed).click()
    if (!wasOn) await onOff.click()
    await saved()
  }
})

test('a picture in the library moves while the pointer is on it', async ({ editor, page }) => {
  await editor.tool('add')
  const card = page.locator('[data-section-card="ProductGrid"]').first()
  await card.scrollIntoViewIfNeeded()
  const thumbnail = card.locator('[data-section-thumbnail]')
  const moving = () => thumbnail.evaluate((e) => (e.querySelector('div')?.shadowRoot?.getAnimations?.() ?? []).filter((a) => a.playState === 'running').length)
  await expect(thumbnail).toBeVisible()
  expect(await moving()).toBe(0)
  await card.hover()
  await expect.poll(moving).toBeGreaterThan(0)
  await page.mouse.move(700, 30)
  await expect.poll(moving).toBe(0)
})

const NO_TEMPLATE = 'E2E_ALLOW_TEMPLATE is not 1: a template adds pages to the shop that this test cannot take away'
async function useTemplate(editor: Editor): Promise<void> {
  const { page } = editor
  await editor.tool('templates')
  const cards = page.locator('[data-template-start] [data-template-id]')
  await expect(cards.first()).toBeVisible({ timeout: 30_000 })
  expect(await cards.count()).toBe(10)
  const wanted = process.env.E2E_TEMPLATE_ID
  await (wanted ? cards.and(page.locator(`[data-template-id="${wanted}"]`)) : cards.first()).click()
  await expect(page.locator('[data-template-changes]')).toBeVisible()
  // the window loads the page again with the template in it
  await Promise.all([page.waitForEvent('load', { timeout: 60_000 }), page.getByRole('button', { name: /^(Use this template|使用这个模板)$/ }).click()])
  await editor.ready()
}

test('an industry template builds the page', async ({ editor }) => {
  test.skip(process.env.E2E_ALLOW_TEMPLATE !== '1', NO_TEMPLATE)
  const before = await editor.order()
  await useTemplate(editor)
  const after = await editor.order()
  expect(after.length).toBeGreaterThan(before.length)
  for (const id of before) expect(after, 'what the merchant made stays').toContain(id)
  await editor.stored()
})

// ---------------------------------------------------------------- publish, and what the buyer gets

test.describe('publish', () => {
  test.skip(!mayPublish, 'E2E_ALLOW_PUBLISH is not 1')

  async function buyerUrl(context: BrowserContext, id: string): Promise<string> {
    const { publicHost } = await readJson<{ publicHost?: string }>(context, '/api/releases')
    const { pages } = await readJson<{ pages: { id: string; route?: string; path?: string }[] }>(context, '/api/merchant/pages')
    const own = pages.find((one) => one.id === id)
    const shop = process.env.E2E_BUYER_URL ?? (publicHost && `https://${publicHost}`)
    expect(shop, 'the shop has a public address').toBeTruthy()
    return new URL(own?.route ?? own?.path ?? '/', shop).href
  }

  /** The page as a buyer opens it, past any cache */
  async function visit(page: Page, id = pageId): Promise<Page> {
    const buyer = await page.context().newPage()
    const url = new URL(await buyerUrl(page.context(), id))
    url.searchParams.set('e2e', Date.now().toString(36))
    await buyer.goto(url.href)
    return buyer
  }
  async function buyerReads(page: Page, words: string, there = true): Promise<void> {
    await expect
      .poll(
        async () => {
          const buyer = await visit(page)
          const found = (await buyer.locator('body').innerText()).includes(words)
          await buyer.close()
          return found
        },
        { message: `the buyer page ${there ? 'shows' : 'no longer shows'} "${words}"`, timeout: 60_000, intervals: [500, 2_000, 5_000] },
      )
      .toBe(there)
  }
  /** Scrolls down as a buyer does. Sections fade in on the way, and none may stay faint. */
  async function readToTheEnd(buyer: Page): Promise<void> {
    const faint: string[] = []
    const parts = buyer.locator('main > *')
    for (let i = 0; i < (await parts.count()); i++) {
      const part = parts.nth(i)
      if (!(await part.isVisible())) continue
      await part.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      const seen = () =>
        part.evaluate((e) =>
          Math.min(
            ...[e, ...e.querySelectorAll('h2, h3, p, .card, img, [data-motion-preset]')]
              .filter((x) => x.getClientRects().length > 0)
              .map((x) => Number(getComputedStyle(x).opacity)),
          ),
        )
      await expect
        .poll(seen, { timeout: 5_000 })
        .toBeGreaterThan(0.99)
        .catch(async () => faint.push(`${await part.getAttribute('class')} ${await seen()}`))
    }
    expect(faint, 'nothing stays faint once it is on the screen').toEqual([])
    const moving = () => buyer.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSAnimation && a.playState === 'running').length)
    await buyer.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(moving, { message: 'nothing moves for a buyer whose device asks for less motion' }).toBe(0)
    await buyer.screenshot({ path: test.info().outputPath('buyer-page.png'), fullPage: true })
  }
  const liveToast = (page: Page) => page.locator('[data-sonner-toast]').getByText(/^(Your site is live\.|网站已上线。?)$/)

  // Runs after the test itself and before the draft is put back by the fixture, so it puts the page back first.
  test.afterEach(async ({ page, demoData }) => {
    test.setTimeout(300_000)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await restore(page, demoData)
    const editor = new Editor(page)
    await editor.open()
    expect(await editor.publish(), 'the page the test began with is live again').toBe('live')
  })

  test('the buyer page shows what was dragged in, typed and swapped, and no longer what was deleted', async ({ editor, page }) => {
    test.setTimeout(300_000)
    const stamp = `Lamps made for you ${Date.now().toString(36)}`
    const heading = await editor.add('Heading')
    await editor.type(editor.section(heading).locator('h1, h2, h3').first(), stamp)
    const grid = await editor.added(() =>
      editor.dragIn('ProductGrid', async () => {
        await editor.show(editor.section(heading))
        const at = await box(editor.section(heading))
        return { x: at.x + at.width / 2, y: at.y + at.height - 4 }
      }),
    )
    const product = editor.section(grid).locator('[data-product-id]').first()
    await editor.press(product)
    const tiles = page.locator('[role="dialog"] [data-tile], dialog[open] [data-tile]')
    await expect(tiles.first()).toBeVisible()
    const last = tiles.last()
    const name = (await last.locator('.truncate').innerText()).trim()
    await last.click()
    await expect(product).toContainText(name)
    const strip = await editor.add('FeatureStrip')
    const gone = `Gone soon ${Date.now().toString(36)}`
    await editor.type(editor.section(strip).locator('h2, h3, strong, p').first(), gone)

    expect(await editor.publish()).toBe('live')
    await buyerReads(page, stamp)
    const buyer = await visit(page)
    const words = await buyer.locator('body').innerText()
    expect(words).toContain(name)
    expect(words).toContain(gone)
    expect(words.indexOf(stamp) < words.indexOf(name), 'in the order of the editor').toBe(
      (await editor.order()).indexOf(heading) < (await editor.order()).indexOf(grid),
    )
    await readToTheEnd(buyer)
    await buyer.close()

    await editor.closeDialog()
    await editor.select(strip)
    await editor.button('remove').click()
    await expect(editor.section(strip)).toHaveCount(0)
    expect(await editor.publish()).toBe('live')
    await buyerReads(page, gone, false)
    await buyerReads(page, stamp)
  })

  test('a template page has no blank strip, and its empty sections can still be chosen in the editor', async ({ editor, page }) => {
    test.skip(process.env.E2E_ALLOW_TEMPLATE !== '1', NO_TEMPLATE)
    test.setTimeout(300_000)
    await useTemplate(editor)
    const empty = await editor.canvas.locator('[data-puck-component]').evaluateAll((all) =>
      all
        .filter((e) => {
          const section = e.querySelector('.block-factory-stats, .block-categorygrid')
          return section !== null && !section.querySelector('h2, .stat-card, .card')
        })
        .map((e) => e.getAttribute('data-puck-component') ?? ''),
    )
    test.info().annotations.push({ type: 'empty sections', description: empty.map(typeOf).join(', ') || 'none' })
    for (const id of empty) {
      expect((await box(editor.section(id))).height, `${typeOf(id)} without content can be seen`).toBeGreaterThanOrEqual(24)
      await editor.select(id)
    }
    expect(await editor.publish()).toBe('live')
    const buyer = await visit(page)
    await readToTheEnd(buyer)
    const strips = await buyer.locator('main > *').evaluateAll((all) =>
      all
        .filter((e) => e.getBoundingClientRect().height > 0 && !(e as HTMLElement).innerText.trim() && !e.querySelector('img, svg, video, iframe, input'))
        .filter((e) => !e.matches('.block-spacer, .block-divider, hr'))
        .map((e) => `${e.className} ${e.getBoundingClientRect().height}`),
    )
    expect(await buyer.locator('main > *').count()).toBeGreaterThan(3)
    expect(strips, 'every part of the page that takes room shows something').toEqual([])
    await buyer.close()
  })

  test('what a template shows in the editor without a note, buyers get', async ({ editor, page }) => {
    test.skip(process.env.E2E_ALLOW_TEMPLATE !== '1', NO_TEMPLATE)
    test.setTimeout(300_000)
    await useTemplate(editor)
    const kind = /\bblock-[a-z0-9-]+/
    const promised = await editor.canvas.locator('[data-puck-component]').evaluateAll((all) =>
      all
        .filter((e) => !e.parentElement?.closest('[data-puck-component]'))
        .map((e) => ({ words: (e as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 60), look: e.querySelector('[class*="block-"]')?.className ?? '' }))
        .filter(({ words, look }) => look && !/not published until|Nothing to show on the website|修改后才会发布|网站上还没有内容/.test(words)),
    )
    expect(promised.length).toBeGreaterThan(3)
    expect(await editor.publish()).toBe('live')
    const buyer = await visit(page)
    const got = await buyer.locator('main > *').evaluateAll((all) => all.filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.className))
    const left = got.map((look) => look.match(kind)?.[0])
    const missing = promised.filter(({ look }) => {
      const at = left.indexOf(look.match(kind)?.[0])
      if (at >= 0) left.splice(at, 1)
      return at < 0
    })
    expect(missing, 'sections of the editor that no buyer sees, with nothing that says so').toEqual([])
  })

  test('a page from before this editor shows only what is stored, and opening and saving it adds nothing', async ({ page, context, baseURL, demoData }) => {
    const id = process.env.E2E_SPARSE_PAGE_ID
    test.skip(!id, 'E2E_SPARSE_PAGE_ID is not set')
    if (!id) return
    test.setTimeout(300_000)
    // publishes what is stored, without the editor
    const publishStored = async () => {
      const answer = await context.request.post('/api/releases', { headers: { origin: new URL(baseURL ?? '').origin }, data: {}, timeout: 90_000 })
      expect(answer.ok(), `publishing the stored pages answers ${answer.status()}`).toBe(true)
    }
    /** The words of each section, by its kind. The canvas adds a badge to the form buyers need. */
    const wordsOf = (sections: Locator) =>
      sections.evaluateAll((all) =>
        all
          // on the canvas the section stands inside the element that Puck drags
          .map((e) => (e.matches('[data-puck-component]') ? e.querySelector('[class*="block-"]') : e))
          .filter((e) => e !== null)
          .filter((e) => e.getBoundingClientRect().height > 0)
          .map((e) => [
            e.className.match(/\bblock-[a-z0-9-]+/)?.[0] ?? '',
            (e as HTMLElement).innerText
              .replace(/🔒\s*(Required|必需)/, '')
              .replace(/\s+/g, ' ')
              .trim(),
          ]),
      )
    const buyerWords = async () => {
      const buyer = await visit(page, id)
      const words = await wordsOf(buyer.locator('main > *'))
      await buyer.close()
      return words
    }
    const before: Before = { ...demoData, pageId: id, version: await versionNow(context, id) }
    try {
      await publishStored()
      const stored = await buyerWords()
      expect(stored.length).toBeGreaterThan(2)

      const editor = new Editor(page)
      await editor.open(id)
      const shown = await wordsOf(editor.canvas.locator('[data-puck-component]'))
      expect
        .soft(
          shown.filter(([kind]) => stored.some(([known]) => known === kind)),
          'the editor shows the words that are stored',
        )
        .toEqual(stored)

      await page.getByRole('button', { name: /^(Save draft|保存草稿)$/ }).click()
      await expect(page.locator('[data-editor-window]')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 })
      await publishStored()
      expect(await buyerWords(), 'saving a page nobody changed changes nothing for buyers').toEqual(stored)

      const headline = editor.canvas.locator('h1, h2').first()
      const old = (await headline.innerText()).trim()
      await editor.type(headline, 'A new headline')
      await editor.stored()
      await publishStored()
      const at = stored.findIndex(([, words]) => words?.includes(old))
      const expected = stored.map(([kind = '', words = ''], i) => [kind, i === at ? words.replace(old, 'A new headline') : words])
      expect(await buyerWords(), 'a new headline changes the headline and nothing else').toEqual(expected)
    } finally {
      await restore(page, before)
    }
  })

  test(`defect 3: ${TIMES} publishes in a row each say that the site is live, and it is`, async ({ editor, page }) => {
    test.setTimeout(900_000)
    const words = editor
      .section(await editor.add('Heading'))
      .locator('h1, h2, h3')
      .first()
    for (let round = 0; round < TIMES; round++) {
      const stamp = `Publish ${round} of ${Date.now().toString(36)}`
      await editor.type(words, stamp)
      expect(await editor.publish(), `publish ${round + 1}`).toBe('live')
      await expect(liveToast(page).first()).toBeVisible()
      await buyerReads(page, stamp)
      await editor.closeDialog()
      await expect(liveToast(page)).toHaveCount(0, { timeout: 30_000 })
    }
  })

  test('defect 3: when the answer gets lost, the editor still says what is true', async ({ editor, page }) => {
    const stamp = `Answer lost ${Date.now().toString(36)}`
    await editor.type(
      editor
        .section(await editor.add('Heading'))
        .locator('h1, h2, h3')
        .first(),
      stamp,
    )
    await expect(page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
    await page.waitForTimeout(3_000)
    let lost = 0
    await page.route('**/editor**', async (route) => {
      const body = route.request().postData() ?? ''
      if (route.request().method() !== 'POST' || !body.includes('expectedDraftVersion')) return route.fallback()
      // the server does the work, and the connection breaks before its answer is back
      await route.fetch()
      lost++
      await route.abort('connectionreset')
    })
    const result = await editor.publish()
    expect(lost, 'one answer was lost').toBe(1)
    expect(result).toBe('live')
    await buyerReads(page, stamp)
  })

  test('defect 3: a publish that a check stops says so, and the live page stays', async ({ editor, page }) => {
    const claim = `ISO 9001 certified factory ${Date.now().toString(36)}`
    await editor.type(
      editor
        .section(await editor.add('Heading'))
        .locator('h1, h2, h3')
        .first(),
      claim,
    )
    expect(await editor.publish()).toBe('failed')
    await expect(
      page
        .locator('[data-sonner-toast]')
        .getByText(/^(Your site was not published\.|网站没有发布。?)$/)
        .first(),
    ).toBeVisible()
    await expect(page.locator('dialog[open]'), 'and what to do about it').toBeVisible()
    await buyerReads(page, claim, false)
    await editor.closeDialog()
  })
})
