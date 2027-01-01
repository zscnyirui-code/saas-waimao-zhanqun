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
  constructor(readonly page: Page) {}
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
    await expect(this.page.locator('[data-section-card]').first()).toBeVisible({ timeout: 45_000 })
    await this.settled()
  }
  /** Sections glide to their new place */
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
        { intervals: [200], timeout: 15_000 },
      )
      .toBe(true)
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

  async undoTo(state: string): Promise<void> {
    // a change becomes a step of its own a moment after it was made
    await this.page.waitForTimeout(600)
    await this.page.locator('[data-editor-undo]').click()
    await expect.poll(() => this.state(), { message: 'one undo takes all of it back' }).toBe(state)
    await this.settled()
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

  async drag(from: Point, to: Point, beforeDrop?: () => Promise<void>): Promise<void> {
    const { mouse } = this.page
    await mouse.move(from.x, from.y, { steps: 5 })
    await this.page.waitForTimeout(150)
    await mouse.down()
    await this.page.waitForTimeout(250)
    await mouse.move(from.x + (to.x > from.x ? 8 : -8), from.y + 4, { steps: 3 })
    await mouse.move(to.x, to.y, { steps: 25 })
    await this.page.waitForTimeout(500)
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
    async ({ page, context, baseURL }, use, info) => {
      const url = baseURL as string
      await context.addCookies([...(session ? [{ name: 'admin_session', value: session, url }] : []), { name: 'locale', value: 'en', url }])
      const version = await versionNow(page)
      const editor = new GridEditor(page)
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
    await editor.drag(middle(a), { x: b.x + b.width * 0.7, y: b.y + b.height / 2 }, async () => {
      during = await box(frame)
    })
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
