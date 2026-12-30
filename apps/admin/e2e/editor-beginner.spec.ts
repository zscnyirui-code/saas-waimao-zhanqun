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
//   E2E_MOTION_AND_LOOKS=1  also run the cases for motion on the page and for new looks, which wait for the owner.
//   E2E_EMPTY_SHOP=1     the shop has no products: the two tests that choose one are skipped.
//   E2E_ALLOW_TEMPLATE=1 also use a template. A template adds pages to the shop, and those stay: only on a shop made for it.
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
    // the page may still be drawing around it: press only what stands still
    let at = middle(await box(target))
    await expect
      .poll(async () => {
        const was = at
        at = middle(await box(target))
        return Math.hypot(at.x - was.x, at.y - was.y)
      })
      .toBeLessThan(1)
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
    // the result of the publish before stays until this one starts: put it away, so that it is not read twice
    if (await line.isVisible()) await line.getByRole('button', { name: /^(Hide this message|收起提示)$/ }).click()
    await expect(line).toHaveCount(0)
    // a publish that ends at once is busy for a moment only, so that is watched and not looked up
    const shell = this.page.locator('[data-editor-window]')
    await shell.evaluate((e) => {
      e.removeAttribute('data-e2e-busy')
      const watch = new MutationObserver(() => {
        if (e.getAttribute('aria-busy') !== 'true') return
        e.setAttribute('data-e2e-busy', 'true')
        watch.disconnect()
      })
      watch.observe(e, { attributes: true, attributeFilter: ['aria-busy'] })
    })
    await button.click()
    await expect(line, 'every publish ends with a result in the bar').toBeVisible({ timeout: 90_000 })
    // the dialog with details opens a moment after the line
    await this.page.waitForTimeout(400)
    const result = (await line.getAttribute('data-publish-line')) as 'live' | 'failed' | 'unknown'
    // a page that could not be saved never gets as far as publishing
    if (result !== 'failed') await expect(shell, 'the window says that it is publishing').toHaveAttribute('data-e2e-busy', 'true')
    return result
  }

  /** The dialog with the details of a publish, when there is one */
  async closeDialog(): Promise<void> {
    const dialog = this.page.locator('dialog[open]')
    await expect
      .poll(
        async () => {
          if ((await dialog.count()) > 0) await this.page.keyboard.press('Escape')
          return dialog.count()
        },
        { timeout: 20_000 },
      )
      .toBe(0)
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
  // a change still on its way would arrive after the page was put back: let it land, then leave the editor
  const state = page.locator('[data-autosave-status]')
  if ((await state.count()) > 0) {
    await page.waitForTimeout(500)
    await expect(state).toHaveAttribute('data-autosave-status', /^(idle|saved|problem|conflict)$/, { timeout: 30_000 })
    await page.goto('/site')
  }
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

test('the library offers all 67 sections', async ({ editor, page }) => {
  await editor.tool('add')
  const types = await page.locator('[data-section-card]').evaluateAll((all) => new Set(all.map((e) => e.getAttribute('data-section-card'))).size)
  expect(types).toBe(67)
})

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

test('an inquiry form that was added can be taken away again, and the last one stays', async ({ editor, page }) => {
  const before = await editor.order()
  const [last] = before.filter((id) => /inquiry/i.test(id))
  for (const away of ['remove', 'undo'] as const) {
    const form = await editor.add('InquiryForm')
    await expect(page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
    if (away === 'undo') await page.locator('[data-editor-undo]').click()
    else {
      await editor.select(form)
      await editor.button('remove').click()
    }
    await expect.poll(() => editor.order(), { message: `gone with ${away}` }).toEqual(before)
    await editor.stored()
  }
  if (last && before.filter((id) => /inquiry/i.test(id)).length === 1) {
    await editor.select(last)
    await expect(editor.button('remove')).toHaveAttribute('aria-disabled', 'true')
    await editor.button('remove').click({ force: true })
    await page.waitForTimeout(500)
    expect(await editor.order(), 'buyers always have one form').toEqual(before)
  }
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

const EMPTY_SHOP = 'E2E_EMPTY_SHOP is 1: this shop has no products to choose from'
test('click a product to swap it', async ({ editor, page }) => {
  test.skip(process.env.E2E_EMPTY_SHOP === '1', EMPTY_SHOP)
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
    // the list comes a moment after the panel, all at once
    await panel
      .locator('[data-combination]')
      .first()
      .waitFor({ timeout: 10_000 })
      .catch(() => {})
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
  for (const name of names) await expect(saved(name), 'taken away again').toHaveCount(0)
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
async function useTemplate(editor: Editor, wanted?: string): Promise<void> {
  const { page } = editor
  await editor.tool('templates')
  const cards = page.locator('[data-template-start] [data-template-id]')
  await expect(cards.first()).toBeVisible({ timeout: 30_000 })
  expect(await cards.count()).toBe(10)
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
  expect(after.filter((id) => id.startsWith('tpl-')).length, 'the page has sections of the template').toBeGreaterThan(5)
  // the untouched examples of a template used before make room for the new ones
  for (const id of before.filter((one) => !one.startsWith('tpl-'))) expect(after, 'what the merchant made stays').toContain(id)
  await editor.stored()
})

// ---------------------------------------------------------------- preview

/** The preview as a person uses it: a dialog with the saved page in a frame */
class Preview {
  constructor(readonly page: Page) {}
  get dialog(): Locator {
    return this.page.locator('dialog[open]')
  }
  get frame(): FrameLocator {
    return this.dialog.frameLocator('iframe')
  }
  get body(): Locator {
    return this.frame.locator('body')
  }
  async press(): Promise<void> {
    await this.page.getByRole('button', { name: /^(Preview|预览)$/ }).click()
  }
  async open(): Promise<void> {
    await this.press()
    await expect(this.body).not.toBeEmpty({ timeout: 60_000 })
  }
  async version(): Promise<number> {
    return Number(await this.dialog.locator('[data-preview-version]').getAttribute('data-preview-version'))
  }
  /** A page that the browser refuses to draw in a frame has no words of the shop */
  async words(): Promise<string> {
    return (await this.body.innerText({ timeout: 10_000 }).catch(() => '')).replace(/\s+/g, ' ').trim()
  }
  /** It can always be left, whatever was pressed inside it */
  async leave(how: 'Escape' | 'button' = 'Escape'): Promise<void> {
    if (how === 'Escape') {
      await this.page.locator('#editor-dialog-title').click()
      await this.page.keyboard.press('Escape')
    } else {
      await this.dialog.locator('button:not([data-preview-back])').first().click()
    }
    await expect(this.dialog, 'the preview closes').toHaveCount(0)
  }
}

const typedHeading = async (editor: Editor, words: string): Promise<string> => {
  const id = await editor.add('Heading')
  await editor.type(editor.section(id).locator('h1, h2, h3').first(), words)
  return id
}

test.describe('preview', () => {
  test('it saves first, says which version it shows, and shows that one', async ({ editor, page, context, demoData }) => {
    const stamp = `Saved for the preview ${Date.now().toString(36)}`
    await typedHeading(editor, stamp)
    // at once, before the editor would have saved by itself
    const preview = new Preview(page)
    await preview.open()
    await expect(preview.body).toContainText(stamp)
    const now = await versionNow(context, pageId)
    expect(now, 'the page was saved').toBeGreaterThan(demoData.version)
    expect(await preview.version(), 'the version it names is the saved one').toBe(now)
    await expect(preview.dialog.locator('[data-preview-version]')).toContainText(String(now))
    await expect(preview.dialog.locator('[data-preview-stale]')).toHaveCount(0)
    await preview.leave('button')
    await page.reload()
    await editor.ready()
    await expect(editor.canvas.getByText(stamp), 'and it is still there on a new visit').toBeVisible()
    // nothing new to save: the same version again
    await preview.open()
    expect(await preview.version()).toBe(now)
    expect(await versionNow(context, pageId), 'looking twice saves once').toBe(now)
    await preview.leave()
  })

  test('its links never trap the dialog', async ({ editor, page, context }) => {
    test.setTimeout(400_000)
    // links out of the site, which no page has by itself
    await editor.add('SocialFollow')
    const preview = new Preview(page)
    await preview.open()
    const first = await preview.words()
    const tabs = context.pages().length
    const links = await preview.frame
      .locator('a[href]')
      .evaluateAll((all) => [...new Set(all.filter((a) => a.getClientRects().length > 0).map((a) => a.getAttribute('href') ?? ''))])
    const inside = links.filter((href) => /^\/(?!_api\/|\/)/.test(href))
    const outside = links.filter((href) => /^(https?:)?\/\//.test(href))
    const here = links.filter((href) => /^#./.test(href))
    expect(inside.length, 'the page links to other pages of the shop').toBeGreaterThan(1)
    expect(outside.length, 'and out of it').toBeGreaterThan(0)
    const press = async (href: string) => {
      const link = preview.frame.locator(`a[href=${JSON.stringify(href)}]:visible`).first()
      await link.scrollIntoViewIfNeeded()
      await link.click({ timeout: 10_000 })
    }
    const wrong: string[] = []
    for (const href of inside) {
      const home = new URL(href, 'https://shop.example').pathname === '/'
      const read = async () => {
        const words = await preview.words()
        return words !== '' && (home || words !== first)
      }
      try {
        await press(href)
        await expect.poll(read, { timeout: 20_000 }).toBe(true)
        // the console never opens inside its own dialog
        if ((await preview.frame.locator('[data-editor-window], input[name="email"][autocomplete="username"]').count()) > 0)
          wrong.push(`${href} opens the console`)
        const back = preview.dialog.locator('[data-preview-back]')
        if (!home) {
          await back.click()
          await expect.poll(() => preview.words()).toBe(first)
        }
      } catch (error) {
        wrong.push(`${href}: ${String(error).split('\n')[0]}`)
        await preview.leave()
        await preview.open()
      }
    }
    const attempt = async (href: string, check: () => Promise<string>) => {
      const said = await press(href).then(check, (error) => String(error).split('\n')[0] ?? 'failed')
      if (said) wrong.push(`${href} ${said}`)
      if ((await preview.words()) === first) return
      if (!said) wrong.push(`${href} takes the preview away`)
      await preview.leave()
      await preview.open()
    }
    for (const href of here) await attempt(href, async () => '')
    const note = preview.dialog.locator('[data-preview-note="outside"]')
    for (const href of outside)
      await attempt(href, () =>
        note.waitFor({ timeout: 5_000 }).then(
          () => '',
          () => 'does not say that it works on the live site only',
        ),
      )
    console.log(`LINKS ${[...inside, ...here, ...outside].join(' ')}${wrong.map((one) => `\nFAIL ${one}`).join('')}`)
    expect(context.pages().length, 'no other tab opens').toBe(tabs)
    await preview.leave()
    // a form in the preview sends nothing
    await preview.open()
    let sent = 0
    page.on('request', (one) => {
      if (one.url().includes('/_api/')) sent++
    })
    const form = preview.frame.locator('form[data-inquiry-form], form[action*="_api"]').first()
    await form.scrollIntoViewIfNeeded()
    for (const field of await form.locator('input:visible, textarea:visible').all()) {
      const kind = await field.getAttribute('type')
      if (kind === 'checkbox') await field.check()
      else if (kind !== 'file') await field.fill(kind === 'email' ? 'buyer@example.com' : kind === 'tel' ? '5550100' : 'Test')
    }
    await form.locator('button[type="submit"], input[type="submit"]').first().click()
    await expect(preview.dialog.locator('[data-preview-note="form"]'), 'the form says that it works on the live site only').toBeVisible()
    expect(sent, 'and nothing is sent').toBe(0)
    await preview.leave('button')
    expect(wrong).toEqual([])
  })

  test('a change while it is being made brings a notice and Refresh, and is never dropped in silence', async ({ editor, page }) => {
    const [old, fresh] = [`Before ${Date.now().toString(36)}`, `After ${Date.now().toString(36)}`]
    const heading = editor
      .section(await typedHeading(editor, old))
      .locator('h1, h2, h3')
      .first()
    await expect(page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
    // every answer of the server takes its time, as on a slow line
    await page.route('**/editor**', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      const answer = await route.fetch()
      await new Promise((done) => setTimeout(done, 6_000))
      await route.fulfill({ response: answer }).catch(() => {})
    })
    const preview = new Preview(page)
    await preview.press()
    await editor.type(heading, fresh)
    await expect(preview.body, 'the preview still opens').toContainText(/Before|After/, { timeout: 60_000 })
    const shown = await preview.words()
    if (shown.includes(old)) {
      const notice = preview.dialog.locator('[data-preview-stale]')
      await expect(notice).toBeVisible()
      await expect(notice, 'it names the version').toContainText(String(await preview.version()))
      const was = await preview.version()
      await notice.getByRole('button').click()
      await expect(preview.body).toContainText(fresh, { timeout: 60_000 })
      await expect(notice).toHaveCount(0)
      expect(await preview.version()).toBeGreaterThan(was)
    } else expect(shown, 'or it already shows the change').toContain(fresh)
    await preview.leave()
    await editor.stored()
  })

  test('versions saved for a preview do not pile up: the newest five stay, and every ordinary one', async ({ editor, page, context, demoData }) => {
    test.setTimeout(300_000)
    const kept = async () =>
      (await readJson<{ versions: { version: number }[] }>(context, `/api/merchant/pages/${pageId}/saved-versions`)).versions.map(({ version }) => version)
    const heading = editor
      .section(await typedHeading(editor, 'Preview versions'))
      .locator('h1, h2, h3')
      .first()
    await expect(page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
    const usual = await versionNow(context, pageId)
    const preview = new Preview(page)
    const made: number[] = []
    for (let round = 0; round < 7; round++) {
      // pressed before the editor saves by itself, so the preview does the saving
      await editor.type(heading, `Preview version ${round}`)
      await preview.open()
      await expect(preview.body).toContainText(`Preview version ${round}`)
      made.push(await preview.version())
      await preview.leave()
    }
    console.log(`PREVIEW VERSIONS made ${made.join(' ')}, there now ${(await kept()).join(' ')}`)
    expect(new Set(made).size, 'each preview of a changed page has a version of its own').toBe(7)
    const left = made.filter((version) => version !== made.at(-1))
    expect((await kept()).filter((version) => left.includes(version)).length, 'five at the most, the one on the page aside').toBeLessThanOrEqual(5)
    expect(await kept(), 'the first two are gone').not.toEqual(expect.arrayContaining([made[0]]))
    // what was saved in the usual way stays, before and after the next save
    await editor.type(heading, 'An ordinary save')
    await expect(page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
    expect((await kept()).filter((version) => made.includes(version)).length).toBeLessThanOrEqual(5)
    expect(await kept()).toEqual(expect.arrayContaining([usual, demoData.version, await versionNow(context, pageId)]))
  })

  test('when the page cannot be saved it says so, and shows no preview of something else', async ({ editor, page }) => {
    await page.route('**/editor**', (route) =>
      route.request().method() === 'POST' && (route.request().postData() ?? '').includes('Never previewed') ? route.abort('connectionreset') : route.fallback(),
    )
    await typedHeading(editor, 'Never previewed')
    const preview = new Preview(page)
    await preview.press()
    await expect(page.locator('dialog[open] [role="alert"]').first()).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('dialog[open] iframe')).toHaveCount(0)
    if ((await preview.dialog.count()) > 0) await preview.leave('button')
    await expect(editor.canvas.getByText('Never previewed'), 'the words are still on the page').toBeVisible()
  })
})

// ---------------------------------------------------------------- the page moves while it is made

interface Move {
  section: string
  frames: string
  options: string
  parts: number
  loops: boolean
}
/** Writes down every movement that starts on the canvas, by the section it belongs to */
async function watchMotion(editor: Editor): Promise<void> {
  await editor.canvas.locator('body').evaluate((body) => {
    const view = body.ownerDocument.defaultView as (Window & typeof globalThis & { e2eMoves?: unknown[] }) | null
    if (!view || view.e2eMoves) return
    const moves: unknown[] = []
    view.e2eMoves = moves
    const note = (target: Element, frames: unknown, options: unknown, loops: boolean) =>
      moves.push({
        section: target.closest('[data-puck-component]')?.getAttribute('data-puck-component') ?? '',
        part: `${target.tagName}.${target.className}`,
        frames: JSON.stringify(frames),
        options: JSON.stringify(options),
        loops,
      })
    const { animate } = view.Element.prototype
    view.Element.prototype.animate = function (this: Element, frames, options) {
      const animation = animate.call(this, frames, options)
      const effect = animation.effect as KeyframeEffect | null
      const timing = effect?.getTiming()
      // Puck and dnd-kit move their own outlines, and glide sections to their place with "translate"
      if (!this.closest('[data-puck-overlay], [data-dnd-overlay], [data-dnd-placeholder]') && !JSON.stringify(frames).includes('"translate"'))
        note(
          this,
          effect?.getKeyframes().map(({ computedOffset, composite, ...frame }) => frame),
          { easing: timing?.easing, direction: timing?.direction },
          timing?.iterations === Infinity,
        )
      return animation
    }
    body.ownerDocument.addEventListener('animationstart', (event) => {
      const target = event.target as Element
      const count = view.getComputedStyle(target).animationIterationCount
      note(target, event.animationName, count, count.includes('infinite'))
    })
  })
}
const forgetMoves = (editor: Editor) =>
  editor.canvas.locator('body').evaluate((body) => {
    const view = body.ownerDocument.defaultView as (Window & { e2eMoves?: unknown[] }) | null
    if (view?.e2eMoves) view.e2eMoves.length = 0
  })
/** What moved since, one line for each section: how it moves, and on how many of its parts */
const moved = (editor: Editor): Promise<Move[]> =>
  editor.canvas.locator('body').evaluate((body) => {
    type Raw = { section: string; part: string; frames: string; options: string; loops: boolean }
    const raw = ((body.ownerDocument.defaultView as (Window & { e2eMoves?: Raw[] }) | null)?.e2eMoves ?? []) as Raw[]
    const bySection = new Map<string, Raw[]>()
    for (const one of raw) bySection.set(one.section, [...(bySection.get(one.section) ?? []), one])
    return [...bySection].map(([section, all]) => ({
      section,
      frames: [...new Set(all.map((one) => one.frames))].join(' + '),
      options: [...new Set(all.map((one) => one.options))].join(' + '),
      parts: all.length,
      loops: all.some((one) => one.loops),
    }))
  })

/** The farthest a movement goes: pixels, size, degrees */
function reach(frames: string): { px: number; scale: number; turn: number } {
  const numbers = (pattern: RegExp) => [...frames.matchAll(pattern)].map((one) => Number(one[1]))
  // a share of its own size is far for anything as wide as the page
  const share = Math.max(0, ...numbers(/translate[XY3d]*\([^)]*?(-?[\d.]+)%/g).map(Math.abs))
  return {
    px: Math.max(share * 10, ...numbers(/translate[XY3d]*\([^)]*?(-?[\d.]+)px/g).map(Math.abs), ...numbers(/, ?(-?[\d.]+)px/g).map(Math.abs)),
    scale: Math.max(0, ...numbers(/scale[XY]?\((-?[\d.]+)/g).map((n) => Math.abs(1 - n))),
    turn: Math.max(0, ...numbers(/rotate[XYZ]?\((-?[\d.]+)deg/g).map(Math.abs)),
  }
}

/** The sections that only faded up or stood still before, of which no two may move alike */
const WAS_PLAIN = (
  'SpecTable InquiryForm InquiryBar CtaBanner RichText Image Video Faq Footer Breadcrumb VariantSelector DownloadList ComparisonTable CompanyTimeline ' +
  'ContactForm WhatsAppButton InquiryCart DataTable Accordion Tabs ArticleList ArticleBody AboutStory StaticMap OemProcess AiDisclosureBadge LegalDocument ' +
  'SocialFollow ShareBar Subscribe Purchase Consult Catalog GlobalTrade OverlayPanel Showcase ChatLauncher Heading Button Icon TextRow ' +
  'Section Columns Spacer Grid Divider Header CookieNotice UtilityMessage'
).split(' ')

// The owner paused the work on motion and on new looks on 2026-12-30, until open-source parts are compared. The cases stay,
// and run with E2E_MOTION_AND_LOOKS=1.
const WAITS = 'motion on the page and new looks wait for the owner: E2E_MOTION_AND_LOOKS is not 1'
const waiting = process.env.E2E_MOTION_AND_LOOKS !== '1'

test.describe('motion on the page', () => {
  test.fixme(waiting, WAITS)

  test('every section moves when it is added, each in its own way, and is whole again afterwards', async ({ editor, page }) => {
    test.setTimeout(1_200_000)
    await editor.tool('add')
    const types = await page.locator('[data-section-card]').evaluateAll((all) => [...new Set(all.map((e) => e.getAttribute('data-section-card') ?? ''))])
    expect(types).toHaveLength(67)
    await watchMotion(editor)
    const ways = new Map<string, string>()
    const wrong: string[] = []
    for (const type of types) {
      const before = await editor.order()
      await forgetMoves(editor)
      const id = await editor.add(type)
      await editor.show(editor.section(id))
      const own = async () => (await moved(editor)).filter((one) => one.section === id)[0]
      const move = await expect
        .poll(own, { timeout: 4_000 })
        .toBeTruthy()
        .then(own, () => undefined)
      const say = (what: string) => wrong.push(`${type}: ${what}`)
      if (!move) say('stands still')
      else {
        const way = `${move.frames} ${move.options}`
        console.log(`MOVES ${type} ${move.parts} ${way.slice(0, 400)}`)
        if (WAS_PLAIN.includes(type)) {
          const same = ways.get(way)
          if (same) say(`moves like ${same}`)
          else ways.set(way, type)
        }
        if (type === 'Header' || type === 'CookieNotice') {
          const far = reach(move.frames)
          if (far.px > 8 || far.scale > 0.02 || far.turn > 0 || move.loops) say(`is not subtle: ${JSON.stringify(far)}${move.loops ? ', again and again' : ''}`)
        }
      }
      // afterwards nothing is left faint, moved or cut
      const left = () =>
        editor.section(id).evaluate((e) => {
          const root = e.querySelector('[class^="block-"], [class*=" block-"]') ?? e
          const own = [root, ...root.querySelectorAll('h1, h2, h3, p, img, .card, li')].filter((x) => x.getClientRects().length > 0)
          return own.filter(
            (x) =>
              x.getAnimations().some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity) ||
              Number(getComputedStyle(x).opacity) < 0.3,
          ).length
        })
      await expect
        .poll(left, { timeout: 8_000 })
        .toBe(0)
        .catch(async () => say(`${await left()} parts are still moving or faint`))
      for (let i = 0; i < 4 && (await editor.order()).length > before.length; i++) {
        await page.locator('[data-editor-undo]').click()
        await editor.settled()
      }
      if ((await editor.order()).join() !== before.join()) say('is not taken away by Undo')
    }
    for (const line of wrong) console.log(`FAIL ${line}`)
    expect(wrong).toEqual([])
  })

  test('sections play when they come into view and after a new look, and never while typing or dragging', async ({ editor, page }) => {
    test.setTimeout(300_000)
    const top = await editor.add('RichText')
    for (const type of ['Faq', 'ProductGrid', 'Testimonials', 'CtaBanner']) await editor.add(type)
    await editor.stored()
    const all = await editor.order()
    const last = all.at(-1) as string
    await editor.canvas.locator('html').evaluate((html) => html.scrollTo(0, 0))
    await watchMotion(editor)
    await page.waitForTimeout(2_000)
    await forgetMoves(editor)
    const sections = async () => (await moved(editor)).map((one) => one.section)
    await editor.show(editor.section(last))
    await expect.poll(sections, { message: 'it plays when it comes into view' }).toContain(last)

    const grid = all.find((id) => typeOf(id) === 'ProductGrid') as string
    await editor.select(grid)
    await page.waitForTimeout(2_000)
    await forgetMoves(editor)
    await editor.choose(grid, 'look')
    await expect.poll(sections, { message: 'it plays in its new look' }).toContain(grid)

    // typing: every letter draws the section again, and nothing may move
    const words = editor.section(top).locator('h2, h3, p').first()
    await editor.press(words)
    await expect(editor.canvas.locator('[data-ec-typing]')).toHaveCount(1)
    await page.waitForTimeout(2_500)
    await forgetMoves(editor)
    await page.keyboard.type(' and this is typed letter by letter', { delay: 60 })
    await page.waitForTimeout(500)
    expect(await sections(), 'nothing moves while someone types').toEqual([])
    await page.keyboard.press('Enter')

    // dragging: from the press to the drop
    await editor.select(top)
    await page.waitForTimeout(2_500)
    const from = middle(await box(editor.button('drag')))
    await forgetMoves(editor)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    for (let i = 1; i <= 30; i++) {
      await page.mouse.move(from.x, from.y + i * 6)
      await page.waitForTimeout(40)
    }
    const during = await sections()
    await page.mouse.up()
    await editor.settled()
    expect(during, 'nothing moves while someone drags').toEqual([])
  })

  test('nothing moves for who asks for less motion, or on a site that has it off', async ({ editor, page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.reload()
    await editor.ready()
    await watchMotion(editor)
    const quiet = async (why: string) => {
      await forgetMoves(editor)
      const id = await editor.add('CtaBanner')
      await editor.show(editor.section(id))
      await page.waitForTimeout(2_500)
      expect(await moved(editor), why).toEqual([])
    }
    await quiet('the computer asks for less motion')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await editor.tool('motion')
    const panel = page.locator('[data-motion-panel]')
    const onOff = panel.getByRole('switch')
    await expect(onOff, 'motion is on by default').toHaveAttribute('aria-checked', 'true')
    try {
      await onOff.click()
      await expect(panel.getByText(/^(Saved\. |已保存)/)).toBeVisible()
      await quiet('the site has motion off')
    } finally {
      await editor.tool('motion')
      if ((await onOff.getAttribute('aria-checked')) !== 'true') await onOff.click()
      await expect(panel.getByText(/^(Saved\. |已保存)/)).toBeVisible()
    }
  })
})

// ---------------------------------------------------------------- ready-made combinations

const PRESETS = Array.from({ length: 20 }, (_, n) => `demo${n + 1}`)
const presetCard = (page: Page, id: string) => page.locator(`[data-preset-combination="${id}"]`)
/** Adds a ready-made combination and returns the sections it brought */
async function addPreset(editor: Editor, id: string): Promise<string[]> {
  const before = await editor.order()
  await editor.tool('combinations')
  const card = presetCard(editor.page, id)
  await card.scrollIntoViewIfNeeded()
  await card.locator('[data-preset-add]').click()
  await expect.poll(async () => (await editor.order()).length, { message: `${id} adds its sections` }).toBeGreaterThan(before.length + 1)
  await editor.settled()
  const after = await editor.order()
  expect(
    after.filter((one) => before.includes(one)),
    'what was on the page stays, in its order',
  ).toEqual(before)
  return after.filter((one) => !before.includes(one))
}

test('all 20 ready-made combinations are offered with a picture, and each adds its sections and nothing else', async ({ editor, page, context }) => {
  test.setTimeout(900_000)
  await editor.tool('combinations')
  await expect(presetCard(page, 'demo1')).toBeVisible()
  expect(await page.locator('[data-preset-combination]').evaluateAll((all) => all.map((e) => e.getAttribute('data-preset-combination')))).toEqual(PRESETS)
  const names = await page.locator('[data-preset-combination]').evaluateAll((all) => all.map((e) => (e.textContent ?? '').trim()))
  expect(new Set(names).size, 'no two have the same words').toBe(20)
  for (const name of names) expect(name, 'plain words').not.toMatch(/\bdemo ?\d|variant|component|ORDER-|THEME-|变体|组件/i)
  const look = await lookNow(context)
  const wrong: string[] = []
  const seen = new Map<string, string>()
  for (const id of PRESETS) {
    const card = presetCard(page, id)
    await editor.tool('combinations')
    await card.scrollIntoViewIfNeeded()
    if ((await card.locator('img, svg, [data-section-thumbnail], [data-preset-picture]').count()) === 0) wrong.push(`${id} has no picture`)
    const before = await editor.order()
    const added = await addPreset(editor, id)
    const types = added.map(typeOf)
    const drawn = await editor.canvas
      .locator('[data-puck-component]')
      .evaluateAll(
        (all, ids) => all.filter((e) => ids.includes(e.getAttribute('data-puck-component') ?? '') && e.getBoundingClientRect().height > 0).length,
        added,
      )
    console.log(`PRESET ${id} ${types.join(' ')}`)
    if (drawn !== added.length) wrong.push(`${id} draws ${drawn} of ${added.length} sections`)
    const shape = await editor.canvas.locator('[data-puck-component]').evaluateAll(
      (all, ids) =>
        all
          .filter((e) => ids.includes(e.getAttribute('data-puck-component') ?? ''))
          .map((e) => e.querySelector('[class^="block-"]')?.className)
          .join('|'),
      added,
    )
    if (seen.has(shape)) wrong.push(`${id} looks like ${seen.get(shape)}`)
    seen.set(shape, id)
    for (let i = 0; i < added.length + 2 && (await editor.order()).length > before.length; i++) {
      await page.locator('[data-editor-undo]').click()
      await editor.settled()
    }
    if ((await editor.order()).join() !== before.join()) wrong.push(`${id} is not taken away by Undo`)
  }
  const now = await lookNow(context)
  expect([now.themeId, now.overrides], 'the look of the shop stays').toEqual([look.themeId, look.overrides])
  expect(wrong).toEqual([])
  await addPreset(editor, 'demo1')
  await editor.stored()
})

test('the look that belongs to a ready-made combination is a second press, and only that', async ({ editor, page, context }) => {
  const before = await lookNow(context)
  await editor.tool('combinations')
  // one whose look is not the look of this shop
  for (const id of ['demo3', 'demo9']) {
    const button = presetCard(page, id).locator('[data-preset-style]')
    await button.scrollIntoViewIfNeeded()
    await button.click()
    const question = page.locator('[data-look-question], dialog[open]')
    if (await question.first().isVisible()) await question.first().getByRole('button').first().click()
    await expect.poll(async () => (await lookNow(context)).themeId, { timeout: 20_000 }).not.toBe(before.themeId)
    break
  }
  await page.reload()
  await editor.ready()
  expect((await lookNow(context)).themeId, 'and it is kept').not.toBe(before.themeId)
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
  const LEFT_OUT = /example text are not|not on the published site|示例/
  const REDUCED = /^(Static display \(reduced motion enabled\)|已启用减少动效，当前为静态展示)$/
  /** The buyer page at the width the canvas has, so that both break their lines at the same places */
  async function buyerOf(editor: Editor, id: string): Promise<Page> {
    const width = await editor.page
      .locator('#preview-frame')
      .evaluate((frame) => (frame as HTMLIFrameElement).contentDocument?.documentElement.clientWidth ?? 0)
    const buyer = await editor.page.context().newPage()
    await buyer.setViewportSize({ width, height: 900 })
    await buyer.emulateMedia({ reducedMotion: 'reduce' })
    const url = new URL(await buyerUrl(editor.page.context(), id))
    url.searchParams.set('e2e', Date.now().toString(36))
    await buyer.goto(url.href)
    return buyer
  }

  interface Seen {
    words: string[]
    pictures: number
    broken: number
    height: number
    /** the height of its highest picture */
    tallest: number
    /** where each of the words stands, from the section's own corner */
    places: Record<string, [number, number]>
    note: string
  }
  /** What a person sees of one section. The same code reads the canvas and the buyer page. */
  const look = (section: Locator): Promise<Seen> =>
    section.evaluate((e) => {
      const editors = '.ec-slot-label, .ec-empty, [data-example-mark], [data-editor-badge]'
      const corner = e.getBoundingClientRect()
      const words: string[] = []
      const places: Record<string, [number, number]> = {}
      const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
        const parent = node.parentElement
        if (!text || !parent || parent.closest(`${editors}, script, style, option`)) continue
        range.selectNodeContents(node)
        const at = range.getBoundingClientRect()
        if (at.width === 0 || getComputedStyle(parent).visibility === 'hidden') continue
        if (!words.includes(text)) {
          words.push(text)
          // a line that scrolls by has no place of its own
          if (!parent.closest('[data-marquee-root]')) places[text] = [Math.round(at.x - corner.x), Math.round(at.y - corner.y)]
        }
      }
      const shown = [...e.querySelectorAll('img, video, iframe'), ...(e.matches('img') ? [e] : [])].filter((x) => x.getBoundingClientRect().width > 0)
      const block = e.closest('[data-puck-component]')
      return {
        words,
        places,
        pictures: shown.length + [...e.querySelectorAll('svg')].filter((x) => x.getBoundingClientRect().width > 0).length,
        broken: shown.filter((x) => x instanceof HTMLImageElement && x.complete && x.naturalWidth === 0).length,
        height: Math.round(corner.height),
        // a banner shows only the part of its picture that fits
        tallest: Math.round(Math.min(corner.height, Math.max(0, ...shown.map((x) => x.getBoundingClientRect().height)))),
        note: [...(block?.querySelectorAll('.ec-empty, [data-example-mark]') ?? [])].map((x) => x.textContent).join(' '),
      }
    })

  /** Compares one section of the canvas with the same section on the buyer page. */
  async function sameForBuyers(editor: Editor, id: string, ownPage: string): Promise<{ wrong: string[]; canvas: Seen }> {
    const mine = editor.section(id)
    await mine.scrollIntoViewIfNeeded()
    // where the section itself begins, inside what the editor puts around it
    const root = mine.locator(`[id="${id}"], [data-block-id="${id}"] > [class^="block-"], [data-block-id="${id}"] > .ec-html > *`).first()
    const canvas = await look((await root.count()) > 0 ? root : mine)
    const wrong: string[] = []
    if (canvas.note) wrong.push(`the editor says: ${canvas.note.replace(/\s+/g, ' ').trim()}`)
    const buyer = await buyerOf(editor, ownPage)
    const theirs = buyer.locator(`main [id="${id}"], main [data-block-id="${id}"]`).first()
    if ((await theirs.count()) === 0) wrong.push('it is not on the buyer page')
    else {
      await theirs.scrollIntoViewIfNeeded().catch(() => {})
      const got = await look(theirs)
      const missing = canvas.words.filter((word) => !got.words.includes(word))
      // The row of logos runs past on one line for buyers. The canvas leaves movement out on purpose, so there it
      // stands still on more lines, without its own line for who asks for less motion: known, and written down.
      const runs = await theirs.evaluate((e) => e.matches('.showcase-logo-marquee'))
      if (runs) console.log(`NOTE ${id}: a row that runs past for buyers and stands still in the editor`)
      const extra = got.words.filter((word) => !canvas.words.includes(word) && !(runs && REDUCED.test(word)))
      if (missing.length > 0) wrong.push(`buyers do not see: ${missing.join(' | ')}`)
      if (extra.length > 0) wrong.push(`only buyers see: ${extra.join(' | ')}`)
      if (got.height === 0) wrong.push('it takes no room on the buyer page')
      if (got.pictures !== canvas.pictures) wrong.push(`${canvas.pictures} pictures in the editor, ${got.pictures} for buyers`)
      // one picture may fill a screen (in a shop with photos it is the shop's own); several in a row or a grid are small, and a customer's logo is smaller still
      const logos = await theirs.evaluate((e) => e.matches('.showcase-logo-marquee, .block-customer-logos'))
      const most = logos ? 160 : got.pictures > 1 ? 480 : 900
      if (got.tallest > most) wrong.push(`oddly large: ${got.pictures} pictures, up to ${got.tallest} px high, on ${got.height} px`)
      if (got.broken > 0) wrong.push(`${got.broken} broken pictures for buyers`)
      if (!runs && Math.abs(got.height - canvas.height) > 4) wrong.push(`${canvas.height} px high in the editor, ${got.height} px for buyers`)
      const moved = Object.entries(canvas.places).filter(
        ([word, [x, y]]) => got.places[word] && Math.hypot(got.places[word][0] - x, got.places[word][1] - y) > 6,
      )
      if (!runs && moved.length > 0) wrong.push(`stands elsewhere: ${moved.map(([word, at]) => `${word} ${at} / ${got.places[word]}`).join(' | ')}`)
    }
    await buyer.close()
    return { wrong, canvas }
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
    test.skip(process.env.E2E_EMPTY_SHOP === '1', EMPTY_SHOP)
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
    const sections = await buyer.locator('main [id], main [data-block-id]').evaluateAll((all) => all.flatMap((e) => [e.id, e.getAttribute('data-block-id')]))
    const order = await editor.order()
    for (const id of [heading, grid, strip]) expect(sections, 'each new section is on the buyer page').toContain(id)
    expect(sections.indexOf(heading) < sections.indexOf(grid), 'in the order of the editor').toBe(order.indexOf(heading) < order.indexOf(grid))
    expect(sections.indexOf(heading) < sections.indexOf(strip), 'in the order of the editor').toBe(order.indexOf(heading) < order.indexOf(strip))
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

  // The owner's decision of 2026-12-30: whatever the library or a template puts on the page publishes exactly as inserted.
  for (const category of ['top', 'products', 'text', 'categories', 'notice', 'contact', 'company', 'layout', 'more']) {
    test(`every section of "${category}" publishes as it was dragged in`, async ({ editor, page, demoData }) => {
      test.setTimeout(900_000)
      await editor.tool('add')
      await page.locator(`[data-section-category="${category}"]`).click()
      const types = await page.locator('[data-section-card]').evaluateAll((all) => [...new Set(all.map((e) => e.getAttribute('data-section-card') ?? ''))])
      expect(types.length).toBeGreaterThan(0)
      const before = await editor.order()
      const seen: Record<string, unknown> = {}
      const bad: string[] = []
      for (const type of types) {
        const wrong: string[] = []
        try {
          const id = await editor.added(() =>
            editor.dragIn(type, async () => {
              const first = editor.section(before[0] as string)
              await first.evaluate((e) => e.ownerDocument.defaultView?.scrollTo(0, 0))
              const at = await box(first)
              return { x: at.x + at.width / 2, y: Math.min(at.y + at.height - 10, (page.viewportSize()?.height ?? 900) - 40) }
            }),
          )
          const result = await editor.publish()
          const said = (await page.locator('dialog[open]').allInnerTexts()).join(' ').replace(/\s+/g, ' ')
          if (result !== 'live') wrong.push(`the publish was stopped: ${said.slice(0, 300)}`)
          else if (LEFT_OUT.test(said)) wrong.push('the publish says that examples were left out')
          await editor.closeDialog()
          const pair = await sameForBuyers(editor, id, pageId)
          wrong.push(...pair.wrong)
          seen[type] = pair.canvas
        } catch (error) {
          wrong.push(String(error).split('\n')[0] ?? '')
          await editor.closeDialog()
        }
        // take it off again
        for (let i = 0; i < 4 && (await editor.order()).length > before.length; i++) {
          await page.locator('[data-editor-undo]').click()
          await editor.settled()
        }
        expect(await editor.order()).toEqual(before)
        // a second inquiry form cannot be taken off again (it has a test of its own): go on from the page as it was
        await expect(page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', /^(saved|problem|conflict)$/, { timeout: 20_000 })
        if ((await page.locator('[data-autosave-status]').getAttribute('data-autosave-status')) !== 'saved') {
          await restore(page, demoData)
          await editor.open()
        }
        // one line for each type; "same" and not the usual word for it, which the secret scan reads as the start of a password
        if (wrong.length === 0) console.log(`SAME ${type}`)
        else {
          console.log(`FAIL ${type}: ${wrong.join('; ')}`)
          bad.push(`${type}: ${wrong.join('; ')}`)
        }
      }
      await test.info().attach('samples', { body: JSON.stringify(seen, null, 1), contentType: 'application/json' })
      expect(bad, 'sections that buyers do not get as they were inserted').toEqual([])
    })
  }

  for (const id of ['T01', 'T02', 'T03', 'T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10']) {
    test(`template ${id} publishes every section it puts on its pages, without a blank strip`, async ({ editor, page, context }) => {
      test.skip(process.env.E2E_ALLOW_TEMPLATE !== '1', NO_TEMPLATE)
      test.setTimeout(900_000)
      await useTemplate(editor, id)
      expect(await editor.publish()).toBe('live')
      expect(await page.locator('dialog[open]').allInnerTexts(), 'no example is left out').not.toContainEqual(expect.stringMatching(LEFT_OUT))
      const { pages } = await readJson<{ pages: { id: string; route: string }[] }>(context, '/api/merchant/pages')
      const bad: string[] = []
      for (const own of pages
        .filter((one) => one.id !== process.env.E2E_SPARSE_PAGE_ID)
        .sort((a, b) => (a.id === pageId ? -1 : b.id === pageId ? 1 : a.route.localeCompare(b.route)))) {
        await editor.open(own.id)
        const sections = await editor.order()
        expect(sections.length).toBeGreaterThan(0)
        // an example picture is no lost picture
        const alarm = await page.locator('[data-editor-missing-picture]').allInnerTexts()
        if (alarm.length > 0) bad.push(`${own.route}: the editor says "${alarm.join(' ')}"`)
        for (const section of sections) {
          const { wrong } = await sameForBuyers(editor, section, own.id)
          if (wrong.length > 0) bad.push(`${own.route} ${section}: ${wrong.join('; ')}`)
        }
        const buyer = await buyerOf(editor, own.id)
        const strips = await buyer.locator('main > *').evaluateAll((all) =>
          all
            .filter((e) => e.getBoundingClientRect().height > 0 && !(e as HTMLElement).innerText.trim() && !e.querySelector('img, svg, video, iframe, input'))
            .filter((e) => !e.matches('.block-spacer, .block-divider, hr'))
            .map((e) => e.className),
        )
        for (const strip of strips) bad.push(`${own.route}: blank strip ${strip}`)
        await buyer.close()
      }
      for (const line of bad) console.log(`FAIL ${id} ${line}`)
      expect(bad, 'sections that buyers do not get as the template made them').toEqual([])
    })
  }

  /** Every section of the list as buyers get it; one line for each that differs */
  async function differs(editor: Editor, ids: readonly string[]): Promise<string[]> {
    const bad: string[] = []
    for (const id of ids) {
      const { wrong } = await sameForBuyers(editor, id, pageId)
      if (wrong.length > 0) bad.push(`${typeOf(id)}: ${wrong.join('; ')}`)
    }
    return bad
  }

  for (const start of [0, 5, 10, 15]) {
    const some = PRESETS.slice(start, start + 5)
    test(`ready-made combinations ${some[0]} to ${some.at(-1)} publish as they were added`, async ({ editor, page, demoData }) => {
      test.setTimeout(1_200_000)
      const bad: string[] = []
      for (const id of some) {
        const added = await addPreset(editor, id)
        const result = await editor.publish()
        await editor.closeDialog()
        const wrong = result === 'live' ? await differs(editor, added) : [`the publish ends as ${result}`]
        console.log(`${wrong.length === 0 ? 'SAME' : 'FAIL'} ${id}${wrong.map((one) => ` | ${one}`).join('')}`)
        bad.push(...wrong.map((one) => `${id} ${one}`))
        await restore(page, demoData)
        await editor.open()
      }
      expect(bad).toEqual([])
    })
  }

  /** How a section is drawn, without its words: the same code reads the canvas and the buyer page */
  const drawing = (section: Locator): Promise<string> =>
    section.evaluate((e) => {
      const corner = e.getBoundingClientRect()
      return [e, ...e.querySelectorAll('*')]
        .filter((x) => !x.closest('.ec-slot-label, .ec-empty, [data-example-mark], [data-editor-badge], script, style') && x.getClientRects().length > 0)
        .slice(0, 80)
        .map((x) => {
          const at = x.getBoundingClientRect()
          const css = getComputedStyle(x)
          return [at.x - corner.x, at.y - corner.y, at.width, at.height]
            .map((n) => Math.round(n / 4))
            .concat([
              css.color,
              css.backgroundColor,
              css.borderTopWidth,
              css.borderInlineStartWidth,
              css.borderRadius,
              css.fontSize,
              css.textAlign,
              css.listStyleType,
            ] as never[])
            .join(' ')
        })
        .join('\n')
    })
  const rootOf = (editor: Editor, id: string) =>
    editor.section(id).locator(`[id="${id}"], [data-block-id="${id}"] > [class^="block-"], [data-block-id="${id}"] > .ec-html > *`).first()

  /** The 34 sections that had one look only */
  const NEW_LOOKS = (
    'Columns Spacer FeatureStrip SpecTable CertificateWall FactoryStats InquiryForm InquiryBar CtaBanner RichText Image Video Faq Grid Divider Breadcrumb ProductGallery ' +
    'VariantSelector RelatedProducts CompanyTimeline CustomerLogos Testimonials ContactForm WhatsAppButton DataTable Accordion Tabs ArticleBody AboutStory CookieNotice ' +
    'AiDisclosureBadge LegalDocument ShareBar UtilityMessage'
  ).split(' ')
  for (const [n, some] of [NEW_LOOKS.slice(0, 9), NEW_LOOKS.slice(9, 18), NEW_LOOKS.slice(18, 26), NEW_LOOKS.slice(26)].entries()) {
    test(`new looks, part ${n + 1}: each is different, and buyers get the one that was chosen`, async ({ editor, page, demoData }) => {
      test.fixme(waiting, WAITS)
      test.setTimeout(1_500_000)
      const bad: string[] = []
      for (const type of some) {
        const wrong: string[] = []
        try {
          const ids = [await editor.add(type)]
          await editor.select(ids[0] as string)
          const panel = editor.canvas.locator('[data-section-panel="look"]')
          if ((await editor.button('look').count()) === 0) wrong.push('it has no button for looks')
          else {
            await editor.button('look').click()
            const count = await panel.locator('button[aria-pressed]').count()
            if (count < 2) wrong.push(`${count} look`)
            await editor.button('look').click()
            for (let look = 1; look < count; look++) {
              const id = await editor.add(type)
              await editor.select(id)
              await editor.button('look').click()
              await panel.locator('button[aria-pressed]').nth(look).click()
              await expect(panel.locator('button[aria-pressed]').nth(look)).toHaveAttribute('aria-pressed', 'true')
              await editor.button('look').click()
              ids.push(id)
            }
            await page.waitForTimeout(1_500)
            const seen: string[] = []
            for (const id of ids) {
              await editor.show(editor.section(id))
              const now = await drawing(rootOf(editor, id))
              const like = seen.indexOf(now)
              if (like >= 0) wrong.push(`look ${ids.indexOf(id) + 1} is drawn like look ${like + 1}`)
              seen.push(now)
            }
            const result = await editor.publish()
            await editor.closeDialog()
            if (result !== 'live') wrong.push(`the publish ends as ${result}`)
            else {
              wrong.push(...(await differs(editor, ids)))
              // and on a phone every look holds all its words, inside the screen
              const phone = await buyerOf(editor, pageId)
              await phone.setViewportSize({ width: 390, height: 844 })
              const words: string[] = []
              for (const id of ids) {
                const own = phone.locator(`main [id="${id}"], main [data-block-id="${id}"]`).first()
                await own.scrollIntoViewIfNeeded().catch(() => {})
                words.push((await look(own)).words.sort().join(' | '))
                if (words.at(-1) !== words[0]) wrong.push(`on a phone look ${words.length} does not have the words of the first`)
                const wide = await own.evaluate((e) => {
                  // what is wider may scroll in a box of its own, but the section must not
                  const right = [e, ...e.querySelectorAll('h1, h2, h3, p, a, button, img, .card')].filter((x) => {
                    for (let box = x.parentElement; box && box !== e.parentElement; box = box.parentElement)
                      if (getComputedStyle(box).overflowX !== 'visible') return false
                    return x.getClientRects().length > 0
                  })
                  return Math.round(Math.max(...right.map((x) => x.getBoundingClientRect().right)))
                })
                if (wide > 392) wrong.push(`on a phone look ${words.length} is ${wide} px wide`)
              }
              await phone.close()
            }
            console.log(`LOOKS ${type} ${ids.length}`)
          }
        } catch (error) {
          wrong.push(String(error).split('\n')[0] ?? '')
        }
        console.log(`${wrong.length === 0 ? 'SAME' : 'FAIL'} ${type}${wrong.map((one) => ` | ${one}`).join('')}`)
        bad.push(...wrong.map((one) => `${type}: ${one}`))
        await editor.closeDialog()
        await restore(page, demoData)
        await editor.open()
      }
      expect(bad).toEqual([])
    })
  }

  test('a preview changes nothing for buyers', async ({ editor, page }) => {
    const stamp = `Only in the preview ${Date.now().toString(36)}`
    await typedHeading(editor, stamp)
    const preview = new Preview(page)
    await preview.open()
    await expect(preview.body).toContainText(stamp)
    await preview.leave()
    await buyerReads(page, stamp, false)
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

  test('defect 3: when the page cannot be saved, Publish says so and keeps saying it', async ({ editor, page }) => {
    await page.route('**/editor**', (route) =>
      route.request().method() === 'POST' && (route.request().postData() ?? '').includes('Never saved') ? route.abort('connectionreset') : route.fallback(),
    )
    await editor.type(
      editor
        .section(await editor.add('Heading'))
        .locator('h1, h2, h3')
        .first(),
      'Never saved',
    )
    expect(await editor.publish()).toBe('failed')
    await page.waitForTimeout(8_000)
    await expect(page.locator('[data-publish-line="failed"]'), 'still there when the toast is gone').toBeVisible()
    await buyerReads(page, 'Never saved', false)
    await editor.closeDialog()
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
