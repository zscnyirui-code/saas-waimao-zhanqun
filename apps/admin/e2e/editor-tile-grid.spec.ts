// biome-ignore-all lint/performance/useDomNodeTextContent: a person reads what is on the screen, not what the markup holds
// Real-browser acceptance of the tile grid, with a real mouse only: find it, add it, drag sections in, around and out, make a
// picture tile bigger after its picture window was closed, undo and redo, save, reload, publish, and compare what buyers get.
// What fails only sometimes fails a merchant too, so every drag is done five times.
//
// Environment: as in editor-beginner.spec.ts (E2E_BASE_URL, E2E_EDITOR_PAGE_ID, E2E_ADMIN_SESSION or E2E_STORAGE_STATE,
// E2E_ALLOW_PUBLISH=1, E2E_BUYER_URL). Only on a demo shop: every test puts the page back as it found it, and the one that
// publishes then publishes that page again.
import { test as base, expect, type FrameLocator, type Locator, type Page } from '@playwright/test'

const pageId = process.env.E2E_EDITOR_PAGE_ID ?? ''
const session = process.env.E2E_ADMIN_SESSION
const TIMES = 5

interface Point {
  x: number
  y: number
}
interface Box extends Point {
  width: number
  height: number
}
/** An item of the grid: the cells it stands in, its words, and whether its picture is really shown */
interface Cell {
  column: number
  row: number
  wide: number
  high: number
  words: string
  picture: boolean
}
const middle = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
async function box(target: Locator): Promise<Box> {
  const found = await target.boundingBox()
  if (!found) throw Error('This is not on the screen')
  return found
}

/** Reads the cells of a grid from what the browser drew, the same way in the editor and on the live page. Runs in the browser. */
const cellsOf = (zone: Element): Cell[] => {
  const style = getComputedStyle(zone)
  const around = zone.getBoundingClientRect()
  // the editor shows the canvas smaller than it is; both sides of the sum are taken inside the frame, so that is no matter
  const lines = (tracks: string, gap: string) => {
    let at = 0
    return tracks.split(' ').map((size) => {
      const line = { from: at, to: at + Number.parseFloat(size) }
      at = line.to + (Number.parseFloat(gap) || 0)
      return line
    })
  }
  const columns = lines(style.gridTemplateColumns, style.columnGap)
  const rows = lines(style.gridTemplateRows, style.rowGap)
  const nearest = (all: { from: number; to: number }[], side: 'from' | 'to', at: number) =>
    all.reduce((best, line, n) => (Math.abs(line[side] - at) < Math.abs((all[best]?.[side] ?? 0) - at) ? n : best), 0)
  return [...zone.children].map((item) => {
    const own = item.getBoundingClientRect()
    const column = nearest(columns, 'from', own.left - around.left)
    const row = nearest(rows, 'from', own.top - around.top)
    const img = item.matches('img') ? (item as HTMLImageElement) : item.querySelector('img')
    const shown = img?.getBoundingClientRect()
    return {
      column,
      row,
      wide: nearest(columns, 'to', own.right - around.left) - column + 1,
      high: nearest(rows, 'to', own.bottom - around.top) - row + 1,
      // in the editor the section itself, without what the editor writes around it
      words: ((item.querySelector<HTMLElement>('.ec-block') ?? (item as HTMLElement)).innerText ?? '').replace(/\s+/g, ' ').trim(),
      picture: Boolean(img && img.naturalWidth > 0 && shown && shown.width > 40 && shown.height > 40),
    }
  })
}

class GridEditor {
  constructor(
    readonly page: Page,
    readonly touch = false,
  ) {}
  /** the section the test works in; the page may hold other grids */
  grid = ''

  get canvas(): FrameLocator {
    return this.page.frameLocator('#preview-frame')
  }
  get around(): Locator {
    return this.section(this.grid)
  }
  get tiles(): Locator {
    return this.around.locator('[data-puck-component]')
  }
  get handle(): Locator {
    return this.canvas.locator('[data-grid-handle]')
  }
  get pictureWindow(): Locator {
    return this.page.getByRole('dialog', { name: 'Choose a picture' })
  }
  section(id: string): Locator {
    return this.canvas.locator(`[data-puck-component="${id}"]`)
  }

  async open(): Promise<void> {
    await this.page.goto(`/editor?pageId=${pageId}`)
    await this.ready()
  }
  async ready(): Promise<void> {
    await expect(this.canvas.locator('[data-puck-component]').first()).toBeVisible({ timeout: 45_000 })
    // on a narrow window the library opens in a sheet, and only when it is asked for
    if ((this.page.viewportSize()?.width ?? 0) >= 1024) await expect(this.page.locator('[data-section-card]').first()).toBeVisible({ timeout: 45_000 })
    else await expect(this.page.locator('[data-editor-tool="add"]')).toBeVisible({ timeout: 45_000 })
    await this.settled()
  }
  /** Sections glide to their new place, and the canvas is scaled anew when a panel beside it opens or closes */
  async settled(): Promise<void> {
    let before = ''
    await expect
      .poll(
        async () => {
          const now = JSON.stringify([
            await this.page.locator('#preview-frame').boundingBox(),
            await this.canvas.locator('[data-puck-component]').evaluateAll((all) => all.map((e) => [e.getBoundingClientRect().top, e.clientHeight])),
          ])
          const same = now === before
          before = now
          return same
        },
        { intervals: [200], timeout: 15_000 },
      )
      .toBe(true)
  }
  /** The settings open or close a moment after the selection has changed */
  async panelMoved(): Promise<void> {
    await this.page.waitForTimeout(500)
    await this.settled()
  }
  async show(target: Locator = this.around): Promise<void> {
    await target.evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await this.settled()
  }

  async order(): Promise<string[]> {
    return this.canvas
      .locator('[data-puck-component]')
      .evaluateAll((all) => all.filter((e) => !e.parentElement?.closest('[data-puck-component]')).map((e) => e.getAttribute('data-puck-component') ?? ''))
  }
  async tileIds(): Promise<string[]> {
    return this.tiles.evaluateAll((all) => all.map((e) => e.getAttribute('data-puck-component') ?? ''))
  }
  /** Everything that a drag may change: which section stands where, and how large each tile is */
  async state(): Promise<string> {
    const sizes = await this.around.locator('[data-grid-item]').evaluateAll((all) => all.map((e) => e.getAttribute('data-place') ?? '1x1'))
    return JSON.stringify([await this.order(), await this.tileIds(), sizes])
  }
  cells(): Promise<Cell[]> {
    return this.around.locator('.grid-items').evaluate(cellsOf)
  }

  /** Where every section stands on the screen, without the one that is dragged and what is in it */
  places(dragged = ''): Promise<Record<string, [number, number]>> {
    return this.canvas.locator('[data-puck-component]').evaluateAll(
      (all, dragged) =>
        Object.fromEntries(
          all
            .filter((e) => !e.closest('[data-dnd-dragging], [data-dnd-placeholder]') && (!dragged || !e.closest(`[data-puck-component="${dragged}"]`)))
            .map((e) => {
              const at = e.getBoundingClientRect()
              return [e.getAttribute('data-puck-component') ?? '', [Math.round(at.left), Math.round(at.top)]]
            }),
        ),
      dragged,
    )
  }
  /** The sections that are not where they were, and by how many pixels */
  async moved(before: Record<string, [number, number]>, dragged: string): Promise<string[]> {
    const now = await this.places(dragged)
    expect(Object.keys(now).sort()).toEqual(Object.keys(before).sort())
    return Object.entries(before).flatMap(([id, [x, y]]) => {
      const [left = 0, top = 0] = now[id] ?? []
      return Math.hypot(left - x, top - y) > 1 ? [`${id.slice(0, 16)} ${left - x}, ${top - y}`] : []
    })
  }
  /** The height of the page in the canvas, and where each section begins in it: an empty space shows in either */
  layout(): Promise<[number, number[]]> {
    return this.canvas
      .locator('body')
      .evaluate((body) => [
        body.ownerDocument.documentElement.scrollHeight,
        [...body.querySelectorAll('[data-puck-component]')].map((e) =>
          Math.round(e.getBoundingClientRect().top + (body.ownerDocument.defaultView?.scrollY ?? 0)),
        ),
      ])
  }
  bar(id: string): Locator {
    return this.canvas.locator(`[data-section-toolbar="${id}"]`)
  }
  /** Chooses a tile by the edge of its line of text, or the grid by its own edge, as a person does who wants to type nothing */
  async choose(id: string): Promise<void> {
    // pressed again, a selected section is let go
    if ((await this.bar(id).count()) > 0) return
    const press = async () => {
      const at = await box(this.section(id))
      const point = id === this.grid ? { x: at.x + at.width - 3, y: at.y + 4 } : { x: at.x + at.width - 4, y: at.y + at.height - 3 }
      if (this.touch) await this.page.touchscreen.tap(point.x, point.y)
      else {
        await this.page.mouse.move(point.x, point.y, { steps: 5 })
        await this.page.waitForTimeout(200)
        await this.page.mouse.click(point.x, point.y)
      }
    }
    await press()
    // Puck misses the first click on the canvas now and then after a click outside it. Choosing is not what is tested here.
    const chosen = await this.bar(id)
      .waitFor({ timeout: 2_000 })
      .then(() => true)
      .catch(() => false)
    if (!chosen) await press()
    await expect(this.bar(id)).toBeVisible()
    await this.panelMoved()
  }
  /** A press on the grey beside the page chooses nothing */
  async chooseNothing(): Promise<void> {
    const frame = await box(this.page.locator('#preview-frame'))
    const top = Math.max(frame.y - 6, 72)
    await this.page.mouse.click(frame.x + 4, top)
    await expect(this.canvas.locator('[data-section-toolbar]')).toHaveCount(0)
    await this.panelMoved()
  }
  get more(): Locator {
    return this.canvas
      .getByRole('button', { name: 'Add a tile', exact: true })
      .or(this.page.getByRole('button', { name: 'Add a tile', exact: true }))
      .filter({ visible: true })
  }
  /** Adds a section right after the one that is selected */
  async addAfter(type: string): Promise<string> {
    const before = await this.order()
    await this.library()
    await this.card(type).getByRole('button').click()
    await expect.poll(async () => (await this.order()).length).toBe(before.length + 1)
    await this.settled()
    return (await this.order()).find((id) => !before.includes(id)) as string
  }
  /** Takes the selected section down to the end of the page with "Down" in its bar */
  async toTheEnd(id: string): Promise<void> {
    for (let left = (await this.order()).length; left > 0 && (await this.order()).at(-1) !== id; left--) {
      await this.show(this.section(id))
      const at = (await this.order()).indexOf(id)
      await this.bar(id).locator('[data-section-tool="down"]').click()
      await expect.poll(async () => (await this.order()).indexOf(id)).toBe(at + 1)
      await this.settled()
    }
    expect((await this.order()).at(-1)).toBe(id)
    await this.saved()
  }
  /** The autosave starts a moment after a change */
  async saved(): Promise<void> {
    await this.page.waitForTimeout(600)
    await expect(this.page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
  }
  async scrollToEnd(): Promise<void> {
    await this.canvas.locator('body').evaluate((body) => body.ownerDocument.defaultView?.scrollTo(0, body.ownerDocument.documentElement.scrollHeight))
    await this.settled()
  }

  async undoTo(state: string): Promise<void> {
    // a change becomes a step of its own a moment after it was made
    await this.page.waitForTimeout(600)
    await this.page.locator('[data-editor-undo]').click()
    await expect.poll(() => this.state(), { message: 'one undo takes all of it back' }).toBe(state)
    await this.panelMoved()
  }

  async library(): Promise<void> {
    const tool = this.page.locator('[data-editor-tool="add"]')
    if ((await tool.getAttribute('aria-pressed')) !== 'true') await tool.click()
    await expect(tool).toHaveAttribute('aria-pressed', 'true')
  }
  card(type: string): Locator {
    return this.page.locator(`[data-section-card="${type}"]`).first()
  }
  /** Runs what adds a grid to the page, and works in it from then on */
  async addGrid(run: () => Promise<void> = async () => this.card('Grid').getByRole('button').click()): Promise<void> {
    const before = await this.order()
    await this.library()
    await run()
    await expect.poll(async () => (await this.order()).length, { message: 'one section more on the page' }).toBe(before.length + 1)
    const [fresh, more] = (await this.order()).filter((id) => !before.includes(id))
    expect(more).toBeUndefined()
    expect(fresh).toMatch(/^Grid-/)
    this.grid = fresh as string
    await this.settled()
  }

  /** `started` runs once the pointer has moved a few pixels, `beforeDrop` right before the mouse is let go */
  async drag(
    from: Point,
    to: Point,
    { beforeDrop, started, fast = false }: { beforeDrop?: () => Promise<void>; started?: () => Promise<void>; fast?: boolean } = {},
  ): Promise<void> {
    const { mouse } = this.page
    await mouse.move(from.x, from.y, { steps: 5 })
    await this.page.waitForTimeout(150)
    await mouse.down()
    await this.page.waitForTimeout(250)
    await mouse.move(from.x + (to.x > from.x ? 8 : -8), from.y + 4, { steps: 3 })
    await started?.()
    await mouse.move(to.x, to.y, { steps: fast ? 3 : 25 })
    await this.page.waitForTimeout(fast ? 300 : 500)
    await beforeDrop?.()
    await mouse.up()
    await this.settled()
  }
  /** Drags a picture of the library over a tile, and lets go in its first half, so that it takes that tile's place */
  async dragIn(type: string, tile: number): Promise<void> {
    const before = (await this.tileIds()).length
    await this.library()
    await this.show()
    await this.card(type).scrollIntoViewIfNeeded()
    await this.page.waitForTimeout(400)
    const over = await box(this.tiles.nth(tile))
    await this.drag(middle(await box(this.card(type))), { x: over.x + over.width * 0.3, y: over.y + over.height / 2 })
    await expect.poll(async () => (await this.tileIds()).length, { message: `${type} is in the grid` }).toBe(before + 1)
  }

  /** A press in the middle of a tile. On a picture it opens the picture window, which is closed with its X. */
  async press(tile: number): Promise<void> {
    await this.show()
    const at = middle(await box(this.tiles.nth(tile)))
    await this.page.mouse.move(at.x, at.y, { steps: 5 })
    await this.page.waitForTimeout(200)
    await this.page.mouse.click(at.x, at.y)
  }
  async openPicture(tile: number): Promise<void> {
    await this.press(tile)
    await expect(this.pictureWindow).toBeVisible()
    await expect(this.pictureWindow.locator('[data-tile]').first()).toBeVisible({ timeout: 15_000 })
  }
  async closeWithX(): Promise<void> {
    const x = middle(await box(this.pictureWindow.getByRole('button', { name: 'Close' })))
    await this.page.mouse.click(x.x, x.y)
    await expect(this.pictureWindow).toBeHidden()
  }
  /** The tile is still the selected one, with its handle on top of everything and "Size" in its bar */
  async kept(tile: number, how: string): Promise<void> {
    const id = (await this.tileIds())[tile] as string
    await this.settled()
    await expect(this.handle, `the handle after closing with ${how}`).toHaveCount(1)
    expect(await this.handle.evaluate((e) => e.closest('[data-puck-component]')?.getAttribute('data-puck-component'))).toBe(id)
    await expect(this.canvas.locator(`[data-section-toolbar="${id}"] [data-section-tool="size"]`)).toBeVisible()
    await this.show()
    const onTop = await this.handle.evaluate((e) => {
      const at = e.getBoundingClientRect()
      return e.ownerDocument.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2) === e
    })
    expect(onTop, 'the handle can be taken with the mouse').toBe(true)
  }
  /** Where the given column and row of the grid visibly end, on the screen */
  async cornerOf(column: number, row: number): Promise<Point> {
    const all = await Promise.all((await this.tiles.all()).map(box))
    const [lefts, tops] = (['x', 'y'] as const).map((side) =>
      all
        .map((b) => b[side])
        .sort((a, b) => a - b)
        .filter((at, n, sorted) => n === 0 || at - (sorted[n - 1] as number) > 4),
    ) as [number[], number[]]
    const right = Math.max(...all.filter((b) => Math.abs(b.x - (lefts[column] as number)) < 4).map((b) => b.x + b.width))
    const bottom = Math.max(...all.filter((b) => Math.abs(b.y - (tops[row] as number)) < 4).map((b) => b.y + b.height))
    return { x: right - 4, y: bottom - 4 }
  }

  /** Waits for the autosave, and opens the page anew: what is there then is what is stored */
  async reload(): Promise<void> {
    await this.page.waitForTimeout(600)
    await expect(this.page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
    await this.page.getByRole('button', { name: 'Save draft' }).click()
    await expect(this.page.locator('[data-autosave-status]')).toHaveAttribute('data-autosave-status', 'saved', { timeout: 20_000 })
    await this.page.reload()
    await this.ready()
  }
  async publish(): Promise<void> {
    await this.page.getByRole('button', { name: /^Publish$/ }).click()
    const line = this.page.locator('[data-publish-line]')
    await expect(line).toBeVisible({ timeout: 90_000 })
    await expect(line).toHaveAttribute('data-publish-line', 'live')
  }
}

// ---------------------------------------------------------------- the demo page, before and after

const versionNow = async (page: Page): Promise<number> => {
  const answer = await page.context().request.get(`/api/merchant/pages/${pageId}/saved-versions`)
  expect(answer.ok(), `the versions of the page answer ${answer.status()}`).toBe(true)
  return ((await answer.json()) as { currentDraftVersion: number }).currentDraftVersion
}
async function differsFrom(page: Page, version: number): Promise<boolean> {
  const now = await versionNow(page)
  if (now === version) return false
  const answer = await page.context().request.get(`/api/merchant/pages/${pageId}/saved-versions/compare?from=${version}&to=${now}`)
  const { locales } = (await answer.json()) as { locales: { change: string }[] }
  return locales.some(({ change }) => change !== 'UNCHANGED' && change !== 'ABSENT_BOTH')
}
async function putBack(page: Page, version: number): Promise<void> {
  const state = page.locator('[data-autosave-status]')
  if ((await state.count()) > 0) {
    await page.waitForTimeout(600)
    await expect(state).toHaveAttribute('data-autosave-status', /^(idle|saved|problem|conflict)$/, { timeout: 30_000 })
  }
  await page.goto('/site')
  if (!(await differsFrom(page, version))) return
  await page.goto(`/editor?pageId=${pageId}&view=advanced`)
  await page.locator('summary', { hasText: 'Version history' }).click()
  const row = page.locator('li', { has: page.getByText(new RegExp(`^Version ${version}$`)) })
  await Promise.all([page.waitForEvent('load', { timeout: 30_000 }), row.getByRole('button', { name: /^Restore$/ }).click()])
  await expect.poll(() => differsFrom(page, version), { message: 'the page is as it was before the test', timeout: 30_000 }).toBe(false)
}

const test = base.extend<{ editor: GridEditor }>({
  editor: [
    async ({ page, context, baseURL, hasTouch }, use, info) => {
      const url = baseURL as string
      await context.addCookies([...(session ? [{ name: 'admin_session', value: session, url }] : []), { name: 'locale', value: 'en', url }])
      const version = await versionNow(page)
      const editor = new GridEditor(page, hasTouch)
      await editor.open()
      await use(editor)
      await putBack(page, version)
      if (info.annotations.some(({ type }) => type === 'published')) {
        await editor.open()
        await editor.publish()
      }
    },
    { timeout: 180_000 },
  ],
})
test.skip(!pageId, 'E2E_EDITOR_PAGE_ID is not set')
test.skip(!session && !process.env.E2E_STORAGE_STATE, 'E2E_ADMIN_SESSION or E2E_STORAGE_STATE is not set')
test.setTimeout(300_000)

// ---------------------------------------------------------------- finding it, and what it says

test('the grid is found by a search with the keyboard, and added with a click', async ({ editor, page }) => {
  await editor.library()
  const search = page.locator('[data-section-library]').getByRole('searchbox').or(page.locator('[data-section-library]').getByRole('combobox'))
  await expect(search).toBeVisible({ timeout: 5_000 })
  await expect(search).toHaveAccessibleName(/search|find/i)
  expect((await box(search)).height).toBeGreaterThanOrEqual(44)
  const all = await page.locator('[data-section-card]:visible').count()
  await search.click()
  await page.keyboard.type('bento', { delay: 30 })
  await expect(editor.card('Grid')).toBeVisible()
  await expect(editor.card('Grid')).toContainText('Tile grid')
  await expect.poll(() => page.locator('[data-section-card]:visible').count()).toBeLessThan(15)
  // from the box to the card with the keyboard alone
  await page.keyboard.press('Tab')
  for (let n = 0; n < 15 && !(await editor.card('Grid').evaluate((e) => e.contains(document.activeElement))); n++) await page.keyboard.press('Tab')
  await expect(editor.card('Grid').getByRole('button')).toBeFocused()
  await editor.addGrid(async () => {
    const at = middle(await box(editor.card('Grid').getByRole('button')))
    await page.mouse.click(at.x, at.y)
  })
  // the panel makes room for the settings of the new section on a window this wide: a merchant opens it again
  await editor.library()
  await expect(search).toBeVisible()
  await search.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('bento', { delay: 30 })
  await expect(search).toHaveValue('bento')
  await expect.poll(() => page.locator('[data-section-card]:visible').count()).toBeLessThan(15)
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Backspace')
  await expect.poll(() => page.locator('[data-section-card]:visible').count()).toBe(all)
  // the keys went to the box and not to the section that was just added
  expect(await editor.order()).toContain(editor.grid)
})

test('a tile more with the mouse, and the hint how to make one bigger', async ({ editor, page }) => {
  const HINT = /click.*\btile.*drag.*corner.*(bigger|larger)|click.*\btile.*(bigger|larger).*drag.*corner/is
  const hint = async () =>
    (await editor.canvas.getByText(HINT).filter({ visible: true }).count()) + (await page.getByText(HINT).filter({ visible: true }).count())
  await editor.addGrid()
  await expect.poll(hint, { message: 'the hint with the grid selected' }).toBeGreaterThan(0)
  for (let round = 0; round < TIMES; round++) {
    const before = await editor.state()
    const ids = await editor.tileIds()
    const at = round % ids.length
    await editor.show()
    // the edge of a line of text: it chooses the tile and types over nothing
    const tile = await box(editor.tiles.nth(at))
    await page.mouse.click(tile.x + tile.width - 60, tile.y + 6)
    await expect(editor.canvas.locator(`[data-section-toolbar="${ids[at]}"]`)).toBeVisible()
    const inCanvas = editor.canvas.getByRole('button', { name: 'Add a tile', exact: true })
    const control = (await inCanvas.count()) > 0 ? inCanvas : page.getByRole('button', { name: 'Add a tile', exact: true })
    await expect(control).toBeVisible({ timeout: 5_000 })
    const button = await box(control)
    expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(43.5)
    await page.mouse.click(middle(button).x, middle(button).y)
    await expect.poll(async () => (await editor.tileIds()).length).toBe(ids.length + 1)
    expect((await editor.tileIds()).toSpliced(at + 1, 1), 'it stands right after the chosen tile').toEqual(ids)
    await editor.undoTo(before)
  }
})

// ---------------------------------------------------------------- dragging

test(`a section is dragged from the library into the grid, ${TIMES} times`, async ({ editor }) => {
  await editor.addGrid()
  for (let round = 0; round < TIMES; round++) {
    const before = await editor.state()
    await editor.dragIn(round % 2 ? 'Heading' : 'Image', round % 3)
    await editor.undoTo(before)
  }
})

test(`tiles are dragged around in the grid, ${TIMES} times`, async ({ editor }) => {
  await editor.addGrid()
  await editor.dragIn('Image', 0)
  const moves = [
    [0, 2],
    [2, 0],
    [1, 0],
    [0, 1],
    [1, 2],
  ] as const
  expect(moves).toHaveLength(TIMES)
  for (const [from, to] of moves) {
    const before = await editor.state()
    const ids = await editor.tileIds()
    await editor.show()
    const [a, b] = [await box(editor.tiles.nth(from)), await box(editor.tiles.nth(to))]
    await editor.drag(middle(a), { x: b.x + b.width * (to > from ? 0.7 : 0.3), y: b.y + b.height / 2 })
    const wanted = ids.toSpliced(from, 1).toSpliced(to, 0, ids[from] as string)
    await expect.poll(() => editor.tileIds(), { message: `tile ${from} to place ${to}` }).toEqual(wanted)
    await editor.undoTo(before)
  }
})

// Puck lets go of the selection while another section is dragged. When the settings closed at that moment, the canvas grew
// under the pointer, and the tile landed somewhere else.
test('a tile that is not selected is dragged one place to the right, 3 times, and the canvas stands still meanwhile', async ({ editor, page }) => {
  await editor.addGrid()
  const ids = await editor.tileIds()
  expect(ids).toHaveLength(3)
  const before = await editor.state()
  for (const [round, [from, selected]] of (
    [
      [0, 2],
      [1, 0],
      [0, 1],
    ] as const
  ).entries()) {
    await editor.show()
    // the edge of a line of text: it chooses the tile and types over nothing
    const other = await box(editor.tiles.nth(selected))
    await page.mouse.click(other.x + other.width - 60, other.y + 6)
    await expect(editor.canvas.locator(`[data-section-toolbar="${ids[selected]}"]`)).toBeVisible()
    await expect(editor.canvas.locator(`[data-section-toolbar="${ids[from]}"]`)).toHaveCount(0)
    await editor.show()
    const [a, b] = [await box(editor.tiles.nth(from)), await box(editor.tiles.nth(from + 1))]
    const frame = page.locator('#preview-frame')
    const still = await box(frame)
    let during: Box | undefined
    await editor.drag(
      middle(a),
      { x: b.x + b.width * 0.7, y: b.y + b.height / 2 },
      {
        beforeDrop: async () => {
          during = await box(frame)
        },
      },
    )
    const wanted = ids.toSpliced(from, 1).toSpliced(from + 1, 0, ids[from] as string)
    await expect.poll(() => editor.tileIds(), { message: `round ${round + 1}: tile ${from} one place to the right` }).toEqual(wanted)
    expect(during, `round ${round + 1}: the canvas during the drag`).toEqual(still)
    await editor.undoTo(before)
  }
})

test(`a tile is dragged out of the grid, ${TIMES} times`, async ({ editor }) => {
  // a plain section right above, so that what is over the grid is the page and not another grid
  const before = await editor.order()
  await editor.library()
  await editor.card('RichText').getByRole('button').click()
  await expect.poll(async () => (await editor.order()).length).toBe(before.length + 1)
  const above = (await editor.order()).find((id) => !before.includes(id)) as string
  await editor.settled()
  await editor.addGrid()
  expect((await editor.order()).indexOf(editor.grid)).toBe((await editor.order()).indexOf(above) + 1)
  await editor.dragIn('Image', 0)
  for (let round = 0; round < TIMES; round++) {
    const was = await editor.state()
    const [order, ids] = [await editor.order(), await editor.tileIds()]
    const tile = round % 3
    await editor.show()
    const over = await box(editor.section(above))
    await editor.drag(middle(await box(editor.tiles.nth(tile))), { x: over.x + over.width / 2, y: over.y + over.height * 0.25 })
    await expect.poll(async () => (await editor.order()).length, { message: `tile ${tile} is on the page` }).toBe(order.length + 1)
    expect(await editor.order()).toContain(ids[tile])
    expect(await editor.tileIds()).toEqual(ids.toSpliced(tile, 1))
    await editor.undoTo(was)
  }
})

// "Add a tile" stands under the grid only while the grid or a tile is selected, and Puck lets go of the selection when a
// drag starts. Whatever that does to the page, it must not move under the pointer.
test('a section below the selected grid is dragged up into it, 3 times, and nothing else moves when the drag starts', async ({ editor }) => {
  await editor.addGrid()
  const below = await editor.addAfter('TextRow')
  expect((await editor.order()).indexOf(below)).toBe((await editor.order()).indexOf(editor.grid) + 1)
  const ids = await editor.tileIds()
  const order = await editor.order()
  const before = await editor.state()
  for (let round = 1; round <= 3; round++) {
    await editor.show()
    await editor.choose(editor.grid)
    await editor.show()
    const places = await editor.places(below)
    const over = await box(editor.tiles.nth(1))
    let moved = ['the drag never started']
    await editor.drag(
      middle(await box(editor.section(below))),
      { x: over.x + over.width * 0.3, y: over.y + over.height / 2 },
      {
        started: async () => {
          moved = await editor.moved(places, below)
        },
      },
    )
    expect.soft(moved, `round ${round}: what moved when the drag started`).toEqual([])
    await expect.poll(() => editor.tileIds(), { message: `round ${round}: it is in the grid` }).toContain(below)
    expect((await editor.tileIds()).filter((id) => id !== below)).toEqual(ids)
    expect(await editor.order()).toEqual(order.filter((id) => id !== below))
    await editor.undoTo(before)
  }
})

test.describe('on a wide window, at the end of the page', () => {
  test.use({ viewport: { width: 1920, height: 900 } })
  for (const fast of [false, true])
    test(`a tile is dragged one place to the right while another is selected, 3 times, ${fast ? 'fast' : 'slow'}`, async ({ editor }) => {
      await editor.addGrid()
      await editor.toTheEnd(editor.grid)
      const ids = await editor.tileIds()
      const order = await editor.order()
      const before = await editor.state()
      for (const [from, selected] of [
        [0, 2],
        [1, 0],
        [0, 1],
      ] as const) {
        const [id, other] = [ids[from] as string, ids[selected] as string]
        await editor.scrollToEnd()
        await editor.choose(other)
        await editor.scrollToEnd()
        const places = await editor.places(id)
        const to = await box(editor.tiles.nth(from + 1))
        let moved = ['the drag never started']
        await editor.drag(
          middle(await box(editor.tiles.nth(from))),
          { x: to.x + to.width * 0.75, y: to.y + to.height / 2 },
          {
            fast,
            started: async () => {
              moved = await editor.moved(places, id)
            },
          },
        )
        expect.soft(moved, `tile ${from}: what moved when the drag started`).toEqual([])
        await expect
          .poll(() => editor.tileIds(), { message: `tile ${from} with ${selected} selected` })
          .toEqual(ids.toSpliced(from, 1).toSpliced(from + 1, 0, id))
        expect(await editor.order()).toEqual(order)
        await editor.undoTo(before)
      }
    })
})

// The canvas scrolls by itself when a section is dragged near its edge. A grid at the end of the page can only be brought
// near the lower edge, and "Add a tile", which comes with the selection, makes the page longer below it. So the page
// scrolled as soon as a tile was picked up there, carried the grid away from under the pointer, and the tile fell out of it.
test.describe('a grid at the end of the page, just brought into view, with another tile selected', () => {
  const PLACES = [
    [0, 1],
    [1, 2],
    [2, 0],
    [0, 2],
    [2, 1],
    [1, 0],
  ] as const
  interface Move {
    from: number
    to: number
    /** how far the hand strays from the row on the way, in pixels */
    drift: number
  }
  const makePage = async (editor: GridEditor) => {
    await editor.addGrid()
    await editor.toTheEnd(editor.grid)
    const last = await editor.addAfter('TextRow')
    expect((await editor.order()).slice(-2)).toEqual([editor.grid, last])
    expect(await editor.tileIds()).toHaveLength(3)
    // the notes of what was added lie over the lower corner for a while
    const notes = editor.page.getByRole('button', { name: 'Dismiss notification' })
    for (let left = await notes.count(); left > 0; left--)
      await notes
        .first()
        .click({ timeout: 2_000 })
        .catch(() => undefined)
    await expect(notes).toHaveCount(0, { timeout: 15_000 })
  }
  /** What a person does with the library open: brings the grid into view, chooses a tile, and leaves the page where it stands */
  const chooseTile = async (editor: GridEditor, n: number) => {
    await editor.library()
    await editor.settled()
    await editor.page.mouse.click((await box(editor.page.locator('#preview-frame'))).x + 4, 80)
    await expect(editor.canvas.locator('[data-section-toolbar]')).toHaveCount(0)
    await editor.show()
    await editor.choose((await editor.tileIds())[n] as string)
    await expect(editor.more).toHaveCount(1)
  }
  /** One drag of about a second. `follow`: the hand goes after the row when that moves, as an eye on the screen makes it do. */
  const dragAcross = async (editor: GridEditor, { from, to, drift }: Move, follow: boolean) => {
    const { mouse } = editor.page
    const [a, b, start] = [await box(editor.tiles.nth(from)), await box(editor.tiles.nth(to)), (await box(editor.around)).y]
    const end = { x: b.x + b.width * (to > from ? 0.75 : 0.25), y: b.y + b.height / 2 }
    const gone = async () => (follow ? (await box(editor.around)).y - start : 0)
    let { x, y } = middle(a)
    await mouse.move(x, y)
    await mouse.down()
    await editor.page.waitForTimeout(220)
    let carried = 0
    for (let left = 20; left > 0; left--) {
      if (left % 4 === 0) carried = await gone()
      const straying = left > 5
      x += (end.x - x) / left
      y += (end.y + carried + (straying ? drift : 0) - y) / (straying ? 3 : left)
      await mouse.move(x, y, { steps: 2 })
      await editor.page.waitForTimeout(40)
    }
    for (let look = 0; follow && look < 2; look++) {
      await editor.page.waitForTimeout(200)
      await mouse.move(end.x, end.y + (await gone()), { steps: 4 })
    }
    await editor.page.waitForTimeout(300)
    await mouse.up()
    await editor.page.waitForTimeout(400)
    await editor.settled()
  }
  /** Drags one after the other, each from where the one before left the tiles, and says how each of them ended */
  const run = async (editor: GridEditor, moves: readonly Move[], follow: boolean) => {
    const ends: string[] = []
    for (const move of moves) {
      const { from, to, drift } = move
      const ids = await editor.tileIds()
      const order = await editor.order()
      const before = await editor.state()
      await chooseTile(editor, 3 - from - to)
      await dragAcross(editor, move, follow)
      const now = await editor.tileIds()
      const wanted = ids.toSpliced(from, 1).toSpliced(to, 0, ids[from] as string)
      const stayed = now.length === 3 && JSON.stringify(await editor.order()) === JSON.stringify(order)
      ends.push(`${from} to ${to}, drift ${drift}: ${!stayed ? 'out of the grid' : now.join() === wanted.join() ? 'there' : 'in the grid, at another place'}`)
      if (!stayed) await editor.undoTo(before)
    }
    return ends
  }

  test('a tile lands at each place it is dragged to, the pointer on the row', async ({ editor }) => {
    await makePage(editor)
    // straying upwards is what lost the tiles; downwards, half of the places are enough
    const moves = [...PLACES.map(([from, to]) => ({ from, to, drift: -4 })), ...PLACES.slice(1, 4).map(([from, to]) => ({ from, to, drift: 4 }))]
    expect(await run(editor, moves, true)).toEqual(moves.map(({ from, to, drift }) => `${from} to ${to}, drift ${drift}: there`))
    await editor.saved()
  })

  test('no tile leaves the grid when the pointer goes straight to where the target stood', async ({ editor }) => {
    await makePage(editor)
    // one place and two, to the right and to the left
    const moves = [
      { from: 0, to: 1, drift: 4 },
      { from: 2, to: 0, drift: -4 },
      { from: 0, to: 2, drift: -4 },
      { from: 2, to: 1, drift: 4 },
    ]
    expect((await run(editor, moves, false)).filter((end) => end.endsWith('out of the grid'))).toEqual([])
    await editor.saved()
  })
})

test('a section is dragged from the top of a long page to a place below the window, which scrolls there by itself', async ({ editor, page }) => {
  const first = (await editor.order())[0] as string
  await editor.show(editor.section(first))
  await editor.choose(first)
  const id = await editor.addAfter('TextRow')
  await editor.canvas.locator('body').evaluate((body) => body.ownerDocument.defaultView?.scrollTo(0, 0))
  await editor.panelMoved()
  const order = await editor.order()
  expect(order.indexOf(id)).toBe(1)
  const frame = await box(page.locator('#preview-frame'))
  const bottom = Math.min(frame.y + frame.height, 900)
  const tops = await Promise.all(order.map(async (other) => (await box(editor.section(other))).y))
  const target = tops.findIndex((top) => top > bottom)
  expect(target, 'a section that is wholly below the window').toBeGreaterThan(2)
  const goal = editor.section(order[target] as string)
  await editor.drag(
    middle(await box(editor.section(id))),
    { x: frame.x + frame.width / 2, y: bottom - 12 },
    {
      beforeDrop: async () => {
        await expect
          .poll(
            async () => {
              // a hand is never quite still
              await page.mouse.move(frame.x + frame.width / 2, bottom - 12 - Math.round(Math.random() * 3))
              return (await box(goal)).y
            },
            { message: 'the page scrolls until the place is in sight', intervals: [100], timeout: 15_000 },
          )
          .toBeLessThan(bottom - 60)
        await page.mouse.move(frame.x + frame.width / 2, (await box(goal)).y + 20, { steps: 10 })
        await page.waitForTimeout(400)
      },
    },
  )
  // right before or right after that section, past everything that stood above it
  expect((await editor.order()).indexOf(id)).toBeGreaterThanOrEqual(target - 1)
  expect((await editor.order()).filter((other) => other !== id)).toEqual(order.filter((other) => other !== id))
})

test('a drag that is given up with Escape changes nothing and leaves no empty space, 3 times', async ({ editor, page }) => {
  await editor.addGrid()
  await editor.toTheEnd(editor.grid)
  const ids = await editor.tileIds()
  const before = await editor.state()
  await editor.scrollToEnd()
  await editor.chooseNothing()
  const plain = await editor.layout()
  for (let round = 1; round <= 3; round++) {
    await editor.scrollToEnd()
    await editor.choose(ids[2] as string)
    await editor.scrollToEnd()
    const chosen = await editor.layout()
    const to = await box(editor.tiles.nth(1))
    await editor.drag(
      middle(await box(editor.tiles.nth(0))),
      { x: to.x + to.width * 0.3, y: to.y + to.height / 2 },
      {
        beforeDrop: async () => {
          await page.keyboard.press('Escape')
          await page.waitForTimeout(300)
        },
      },
    )
    expect(await editor.state(), `round ${round}`).toBe(before)
    await expect(editor.canvas.locator('[data-dnd-dragging], [data-dnd-placeholder]')).toHaveCount(0)
    const wanted = (await editor.more.count()) > 0 ? chosen : plain
    await expect.poll(() => editor.layout(), { message: `round ${round}: the page after Escape` }).toEqual(wanted)
    await editor.chooseNothing()
    expect(await editor.layout(), `round ${round}: the page with nothing selected`).toEqual(plain)
  }
})

// ---------------------------------------------------------------- "Add a tile" on a small window, and by keyboard

for (const { width, height, touch } of [
  { width: 1024, height: 900, touch: false },
  { width: 820, height: 1180, touch: true },
])
  test.describe(`on a window of ${width} by ${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch })
    test(`"Add a tile" is in sight for each tile of the last row, and a ${touch ? 'tap' : 'click'} on it adds one`, async ({ editor, page }) => {
      await editor.addGrid()
      const ids = await editor.tileIds()
      const order = await editor.order()
      const before = await editor.state()
      for (const [n, id] of ids.entries()) {
        // the bar of the grid may lie over its tiles on so small a window
        const first = (await editor.order())[0] as string
        await editor.show(editor.section(first))
        await editor.choose(first)
        await editor.show()
        await editor.choose(id)
        await expect(editor.more).toHaveCount(1)
        // the corners and the middle: what a finger would meet there, in the canvas and in the window around it
        const met = await editor.more.evaluate((button) => {
          const at = button.getBoundingClientRect()
          const view = button.ownerDocument.defaultView as Window
          const frame = view.frameElement
          const shown = frame?.getBoundingClientRect()
          const zoom = shown ? shown.width / view.innerWidth : 1
          return [0.08, 0.5, 0.92].flatMap((x) =>
            [0.12, 0.5, 0.88].map((y) => {
              const [left, top] = [at.left + at.width * x, at.top + at.height * y]
              const here = button.ownerDocument.elementFromPoint(left, top)
              const around = frame && shown ? frame.ownerDocument.elementFromPoint(shown.left + left * zoom, shown.top + top * zoom) : null
              if (!here) return 'out of sight'
              if (frame && around !== frame) return `under ${around?.tagName ?? 'the edge of the window'}`
              if (here === button || button.contains(here)) return 'free'
              return here.closest('[data-section-toolbar]') ? 'under the bar' : `under ${here.tagName}`
            }),
          )
        })
        expect.soft(met, `tile ${n} is selected`).toEqual(Array(9).fill('free'))
        const button = await box(editor.more)
        expect.soft(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(43.5)
        const point = middle(button)
        if (touch) await page.touchscreen.tap(point.x, point.y)
        else await page.mouse.click(point.x, point.y)
        await expect.poll(async () => (await editor.tileIds()).length, { message: `a tile more, with tile ${n} selected` }).toBe(ids.length + 1)
        expect((await editor.tileIds()).toSpliced(n + 1, 1), 'right after the chosen tile').toEqual(ids)
        expect(await editor.order()).toEqual(order)
        await editor.undoTo(before)
      }
    })
  })

test('"Add a tile" with the keyboard keeps the focus there, says it once, and shows the new tile', async ({ editor, page }) => {
  await editor.addGrid()
  const ids = await editor.tileIds()
  const before = await editor.state()
  const LIVE = '[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])'
  for (const chosen of [editor.grid, ids[2] as string]) {
    await editor.show()
    await editor.choose(chosen)
    // the button just in sight, so that what comes under it is not
    await editor.more.evaluate((e) => e.scrollIntoView({ block: 'end' }))
    await editor.settled()
    await editor.more.focus()
    await page.evaluate((live) => {
      const at = window as unknown as { heard: string[]; deaf?: () => void }
      at.deaf?.()
      at.heard = []
      const canvas = document.querySelector<HTMLIFrameElement>('#preview-frame')?.contentDocument
      const docs = canvas ? [document, canvas] : [document]
      const seen = new Map<Element, string>()
      const look = (first: boolean) => {
        const all = docs.flatMap((doc) => [...doc.querySelectorAll(live)].filter((e) => /\badded\b/i.test(e.textContent ?? '')))
        // a message in a region that speaks itself is one message
        for (const e of all.filter((e) => !all.some((other) => other !== e && e.contains(other)))) {
          const words = e.textContent ?? ''
          if (!first && seen.get(e) !== words) at.heard.push(words)
          seen.set(e, words)
        }
      }
      look(true)
      const watches = docs.map((doc) => {
        const watch = new MutationObserver(() => look(false))
        watch.observe(doc.body, { subtree: true, childList: true, characterData: true })
        return watch
      })
      at.deaf = () => {
        for (const watch of watches) watch.disconnect()
      }
    }, LIVE)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await editor.tileIds()).length).toBe(ids.length + 1)
    const fresh = (await editor.tileIds()).find((id) => !ids.includes(id)) as string
    await page.waitForTimeout(1_200)
    await editor.settled()
    const after = await editor.section(fresh).evaluate((tile) => {
      const doc = tile.ownerDocument
      const at = tile.getBoundingClientRect()
      const focused = doc.activeElement
      const high = doc.defaultView?.innerHeight ?? 0
      return {
        focus: focused && tile.contains(focused) ? 'tile' : focused?.textContent?.trim() === 'Add a tile' ? 'button' : `${focused?.tagName}`,
        inSight: at.top >= -1 && at.bottom <= high + 1,
      }
    })
    expect.soft(['tile', 'button'], `the focus is on ${after.focus}`).toContain(after.focus)
    expect.soft(after.inSight, 'the new tile is in sight').toBe(true)
    expect.soft(await page.evaluate(() => (window as unknown as { heard: string[] }).heard), 'what was announced').toHaveLength(1)
    await editor.undoTo(before)
  }
})

// ---------------------------------------------------------------- the picture window and the handle

test(`the picture window of a tile is closed by X, beside it, by Escape and by a choice, and the tile stays selected, ${TIMES} times each`, async ({
  editor,
  page,
}) => {
  await editor.addGrid()
  await editor.dragIn('Image', 0)
  const ways: Record<string, () => Promise<void>> = {
    'the X': () => editor.closeWithX(),
    'the Escape key': () => page.keyboard.press('Escape'),
    'a press beside it': () => page.mouse.click(12, 450),
    'another picture': async () => {
      const other = editor.pictureWindow.locator('[data-tile]:not([data-disabled="true"]):not([data-selected="true"])').first()
      await other.scrollIntoViewIfNeeded()
      const at = middle(await box(other))
      await page.mouse.click(at.x, at.y)
    },
  }
  for (const [how, close] of Object.entries(ways)) {
    for (let round = 0; round < TIMES; round++) {
      await editor.openPicture(0)
      await close()
      await expect(editor.pictureWindow).toBeHidden()
      await editor.kept(0, `${how}, round ${round + 1}`)
    }
  }
})

test(`a picture tile is dragged to two by two after its window was closed, ${TIMES} times, with undo and redo`, async ({ editor, page }) => {
  await editor.addGrid()
  // a tall row with two pictures over a low row with two lines of text
  await editor.dragIn('Image', 0)
  await editor.dragIn('Image', 1)
  const id = (await editor.tileIds())[0]
  const before = await editor.state()
  for (let round = 0; round < TIMES; round++) {
    await editor.openPicture(0)
    await editor.closeWithX()
    await editor.kept(0, `the X, round ${round + 1}`)
    await editor.drag(middle(await box(editor.handle)), await editor.cornerOf(1, 1))
    const sized = editor.section(id as string).locator(':scope > [data-grid-item]')
    await expect(sized, `round ${round + 1}`).toHaveAttribute('data-place', '2x2')
    expect((await editor.cells())[0]).toMatchObject({ column: 0, row: 0, wide: 2, high: 2, picture: true })
    const after = await editor.state()
    await editor.undoTo(before)
    await page.locator('[data-editor-redo]').click()
    await expect.poll(() => editor.state()).toBe(after)
    await editor.undoTo(before)
  }
})

// ---------------------------------------------------------------- what the buyer gets

test('a grid made with the mouse is saved, and published as it was drawn, on a computer and on a phone', async ({ editor, context }) => {
  test.skip(process.env.E2E_ALLOW_PUBLISH !== '1' || !process.env.E2E_BUYER_URL, 'E2E_ALLOW_PUBLISH=1 and E2E_BUYER_URL are not set')
  await editor.addGrid()
  await editor.dragIn('Image', 0)
  await editor.dragIn('Image', 1)
  await editor.openPicture(0)
  await editor.closeWithX()
  await editor.kept(0, 'the X')
  await editor.drag(middle(await box(editor.handle)), await editor.cornerOf(1, 1))
  const drawn = await editor.cells()
  expect(drawn[0]).toMatchObject({ column: 0, row: 0, wide: 2, high: 2, picture: true })
  expect(drawn).toHaveLength(5)
  const made = await editor.state()
  await editor.reload()
  expect(await editor.state(), 'after a reload').toBe(made)
  expect(await editor.cells(), 'after a reload').toEqual(drawn)

  test.info().annotations.push({ type: 'published' })
  await editor.publish()
  for (const width of [1440, 390]) {
    const live = await context.newPage()
    await live.setViewportSize({ width, height: 900 })
    await live.goto(`${process.env.E2E_BUYER_URL}?tiles=${Date.now()}`)
    const zone = live
      .locator(`.block-grid[id$="${editor.grid}"] .grid-items`)
      .or(live.locator('.block-grid .grid-items').filter({ has: live.locator(':scope > :nth-child(5):last-child') }))
      .first()
    await zone.scrollIntoViewIfNeeded()
    // pictures come in as they are scrolled to
    await expect.poll(async () => (await zone.evaluate(cellsOf)).filter(({ picture }) => picture).length, { timeout: 15_000 }).toBe(2)
    const cells = await zone.evaluate(cellsOf)
    if (width > 768) expect(cells, 'the same cells, words and pictures as in the editor').toEqual(drawn)
    else {
      expect(cells.map(({ column, row, wide, high }) => [column, row, wide, high])).toEqual(drawn.map((_, n) => [0, n, 1, 1]))
      expect(cells.map(({ words, picture }) => [words, picture])).toEqual(drawn.map(({ words, picture }) => [words, picture]))
    }
    expect(await live.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `nothing sticks out at ${width}`).toBe(true)
    expect((await live.locator('body').innerText()).toLowerCase(), 'nothing of the editor').not.toMatch(/drag (its|the) corner|add a tile/)
    await expect(live.locator('[data-grid-handle], [data-grid-outline]')).toHaveCount(0)
    await live.close()
  }
})
