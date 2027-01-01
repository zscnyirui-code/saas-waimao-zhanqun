// biome-ignore-all lint/performance/useDomNodeTextContent: a person reads what is on the screen, not what the markup holds
// Real-browser acceptance of old pages: a page made before today's samples is opened, its untouched old sections show the
// samples of today with one note about it, and after Save draft and Publish buyers see them. What the merchant edited stays.
//
// Environment: E2E_BASE_URL, E2E_ADMIN_SESSION or E2E_STORAGE_STATE, E2E_ALLOW_PUBLISH=1 and E2E_BUYER_URL as in
// editor-beginner.spec.ts, and a page of a demo shop, never a live merchant's:
//   E2E_OLD_STARTER_PAGE_ID   without it the page at /old-starters of the shop is used
// That page is in English. It holds, with the ids `old-<Type>` and the registry's own defaults (FULL_BLOCK_REGISTRY), the 15
// types of WHOLE_BLOCK in apps/renderer/src/unfilled-examples.ts, a Section `area` with such a Heading `old-Heading` inside, a
// StaticMap `edited` at "12 Harbour Road", and an InquiryForm. Put it there afresh before every run: the last test stores the
// samples, and after that there is nothing old to find.
import { type BrowserContext, expect, type FrameLocator, type Page, test } from '@playwright/test'

const session = process.env.E2E_ADMIN_SESSION
const mayPublish = process.env.E2E_ALLOW_PUBLISH === '1'
const ROUTE = '/old-starters'

/** Of each old section, words it was created with (when it had any) and words of today's sample */
const SECTIONS: Readonly<Record<string, readonly [old: string | null, now: string]>> = {
  Announcement: ['Free samples available', 'Have a question? Send us a message.'],
  ArticleList: ['Industry Insights', 'Title of your article'],
  ArticleBody: ['Technical Guide', 'How to write a clear inquiry'],
  Catalog: [null, 'All products'],
  CompanyTimeline: ['Company Milestones', 'Our history'],
  ComparisonTable: ['Model Comparison', 'What to send us'],
  DownloadList: ['Datasheets & Certificates', 'Name of your file'],
  GlobalTrade: ['Global Trade Capabilities', 'For buyers abroad'],
  Pricing: ['Standard', 'How would you like to order?'],
  Purchase: ['Sample & Trade Order', 'Ask about a sample'],
  RichText: [null, 'Looking for something in particular?'],
  Showcase: [null, 'Find your way around'],
  TeamGrid: ['Engineering & Sales Team', 'Name of a colleague'],
  TradeShows: ['Upcoming Trade Shows', 'Name of the trade show'],
  Video: [null, 'Your video'],
  Heading: [null, 'Have a look around'],
}
const COUNT = Object.keys(SECTIONS).length
const NOTE = new RegExp(`(?<!\\d)${COUNT} example sections\\b|(?<!\\d)${COUNT}\\s*个[^。]{0,12}示例|示例[^。]{0,12}${COUNT}\\s*个`, 'i')
/** A theme may show a title in capitals */
const has = (text: string, words: string) => text.replace(/\s+/g, ' ').toLowerCase().includes(words.toLowerCase())

async function readJson<T>(context: BrowserContext, path: string): Promise<T> {
  const answer = await context.request.get(path)
  expect(answer.ok(), `${path} answers ${answer.status()}`).toBe(true)
  return (await answer.json()) as T
}
interface Own {
  id: string
  route: string
}
async function oldPage(context: BrowserContext): Promise<Own> {
  const { pages } = await readJson<{ pages: { id: string; route?: string; path?: string }[] }>(context, '/api/merchant/pages')
  const wanted = process.env.E2E_OLD_STARTER_PAGE_ID
  const found = pages.find((one) => (wanted ? one.id === wanted : (one.route ?? one.path) === ROUTE))
  if (!found) throw new Error(`the shop has no page ${wanted ?? ROUTE}: see the top of this file`)
  return { id: found.id, route: found.route ?? found.path ?? ROUTE }
}
const versionNow = async (context: BrowserContext, id: string) =>
  (await readJson<{ currentDraftVersion: number }>(context, `/api/merchant/pages/${id}/saved-versions`)).currentDraftVersion

const canvasOf = (page: Page) => page.frameLocator('#preview-frame')
async function open(page: Page, id: string): Promise<FrameLocator> {
  await page.goto(`/editor?pageId=${id}`)
  await expect(page.locator('[data-editor-window]')).toBeVisible({ timeout: 45_000 })
  const canvas = canvasOf(page)
  await expect(canvas.locator('[data-puck-component]').first()).toBeVisible({ timeout: 45_000 })
  return canvas
}
const textOf = (canvas: FrameLocator, id: string) => canvas.locator(`[data-puck-component="${id}"]`).innerText()
async function showsSamples(canvas: FrameLocator): Promise<void> {
  for (const [type, [old, now]] of Object.entries(SECTIONS)) {
    await expect.poll(async () => has(await textOf(canvas, `old-${type}`), now), { message: `${type} shows "${now}"` }).toBe(true)
    if (old && !has(now, old)) expect(has(await textOf(canvas, `old-${type}`), old), `${type} no longer shows "${old}"`).toBe(false)
  }
  expect(await textOf(canvas, 'edited')).toContain('12 Harbour Road')
}

test.describe.configure({ mode: 'serial' })
test.skip(!session && !process.env.E2E_STORAGE_STATE, 'E2E_ADMIN_SESSION or E2E_STORAGE_STATE is not set')
test.setTimeout(240_000)
test.beforeEach(async ({ context, baseURL }) => {
  if (session && baseURL) await context.addCookies([{ name: 'admin_session', value: session, url: baseURL }])
})

test('opening shows the samples and one note, and stores nothing', async ({ page, context }) => {
  const own = await oldPage(context)
  const before = await versionNow(context, own.id)
  const canvas = await open(page, own.id)
  const note = page.getByText(NOTE)
  await expect(note).toBeVisible()
  await expect(note).toHaveCount(1)
  await page.screenshot({ path: `${process.env.BENCH_SHOTS ?? 'test-results'}/old-starters-note.png` })
  await showsSamples(canvas)
  // longer than the editor waits before it saves a change by itself
  await page.waitForTimeout(5_000)
  expect(await versionNow(context, own.id), 'the stored version').toBe(before)

  // leaving now asks first, and leaves the page as it was
  const asked = page.waitForEvent('dialog', { timeout: 15_000 })
  // a browser asks only after the person has done something on the page
  await page.locator('[data-editor-tool="pages"]').click()
  const leaving = page.reload().catch(() => null)
  const dialog = await asked
  expect(dialog.type()).toBe('beforeunload')
  await dialog.accept()
  await leaving
  expect(await versionNow(context, own.id), 'the stored version after leaving').toBe(before)
})

test('Undo takes the samples back in one step, and the old page stays', async ({ page, context }) => {
  const own = await oldPage(context)
  const canvas = await open(page, own.id)
  await showsSamples(canvas)
  const undo = page.locator('[data-editor-undo]')
  await expect(undo).toBeEnabled()
  await undo.click()
  await expect.poll(async () => has(await textOf(canvas, 'old-Announcement'), 'Free samples available')).toBe(true)
  expect(has(await textOf(canvas, 'old-Pricing'), 'How would you like to order?')).toBe(false)
  await expect(undo).toBeDisabled()
  await page.waitForTimeout(5_000)
  page.on('dialog', (dialog) => void dialog.accept())
  // whatever was stored meanwhile is the old page: opened again, all of its sections are still found
  await open(page, own.id)
  await expect(page.getByText(NOTE)).toBeVisible()
})

test('Save draft and Publish: buyers see every sample, and the words of the merchant', async ({ page, context }) => {
  test.skip(!mayPublish, 'E2E_ALLOW_PUBLISH is not 1')
  const own = await oldPage(context)
  const before = await versionNow(context, own.id)
  await open(page, own.id)
  await showsSamples(canvasOf(page))
  await page.getByRole('button', { name: /^(Save draft|保存草稿)$/ }).click()
  await expect.poll(() => versionNow(context, own.id), { message: 'the page is stored', timeout: 30_000 }).toBe(before + 1)

  // opened again there is nothing left to fill in, and nothing waits to be saved
  const again = await open(page, own.id)
  await showsSamples(again)
  await page.waitForTimeout(4_000)
  await expect(page.getByText(NOTE)).toHaveCount(0)
  expect(await versionNow(context, own.id)).toBe(before + 1)

  await page.getByRole('button', { name: /^(Publish|发布)$/ }).click()
  const line = page.locator('[data-publish-line]')
  await expect(line).toBeVisible({ timeout: 120_000 })
  await expect(line).toHaveAttribute('data-publish-line', 'live')

  const { publicHost } = await readJson<{ publicHost?: string }>(context, '/api/releases')
  const shop = process.env.E2E_BUYER_URL ?? (publicHost && `https://${publicHost}`)
  if (!shop) throw new Error('the shop has no public address')
  const buyer = await context.newPage()
  const main = buyer.locator('main')
  await expect
    .poll(
      async () => {
        const url = new URL(own.route, shop)
        // past any cache
        url.searchParams.set('e2e', Date.now().toString(36))
        await buyer.goto(url.href)
        const words = await main.innerText()
        return Object.entries(SECTIONS).flatMap(([type, [, now]]) => (has(words, now) ? [] : [type]))
      },
      { message: 'sections that are missing for buyers', timeout: 60_000, intervals: [500, 2_000, 5_000] },
    )
    .toEqual([])
  const words = await main.innerText()
  expect(words).toContain('12 Harbour Road')
  for (const [type, [old]] of Object.entries(SECTIONS)) if (old && old !== 'Standard') expect(has(words, old), `${type} shows "${old}" to buyers`).toBe(false)
  await buyer.screenshot({ path: `${process.env.BENCH_SHOTS ?? 'test-results'}/old-starters-live.png`, fullPage: true })
  await buyer.close()
})
