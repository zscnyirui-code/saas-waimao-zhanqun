// @vitest-environment happy-dom
// A shop whose home page was made before today's samples: the page is stored with all 15 sections the publish leaves out as a
// whole, opened in the real editor, saved with its button and published. Real migrations, rights, save and publish (PGlite, in the
// process); only the signed-in member and the place where files go are supplied here.
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), publish: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: env.publish }))

import { saveDraftAction } from '@/app/editor/actions'
import { AUTOSAVE_DEBOUNCE_MS } from '@/editor/autosave'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { asPlatform, closeDb, eventually, newShop, openDb, openShop, type Shop, serveRoutes } from './c3-pr2299-review1-shop.ts'
import { click, closeEditor, loadParts, settle } from './c3-pr2299-window.ts'
import { type Block, blocksOf, starter, today, WHOLE } from './w3-old-starters-kit.ts'

const files = new Map<string, string>()
const publish = (data: unknown, locale: unknown, target: never) =>
  runPublishRelease(data, locale, {
    target,
    storefrontTarget: {
      siteEngine: {
        validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
        allocatePlatformSubdomain: (_tenant: string, label: string) => `${label}.sites.neutral-host.test`,
        publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
          files.clear()
          for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
          return { storagePrefix: `releases/${input.releaseId}` }
        },
      },
    } as unknown as StorefrontPublishTarget,
  })

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
afterAll(closeDb)
beforeEach(async () => {
  files.clear()
  env.publish.mockReset().mockImplementation(publish)
  await serveRoutes()
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

const draft = async (shop: Shop) => {
  const [row] = await asPlatform<{ version: number; page: PageData }>(
    "SELECT draft_version AS version, draft_data #> '{locales,en}' AS page FROM page WHERE id = $1",
    [shop.pageId],
  )
  if (!row) throw new Error('no page')
  return row
}
let count = 0
/** A shop whose stored home page begins with these sections */
async function shopWith(blocks: Block[]): Promise<Shop> {
  const shop = await newShop(`old-${++count}`)
  await asPlatform(
    `UPDATE page SET draft_version = draft_version + 1, draft_data = jsonb_set(draft_data, '{locales,en,content}', $2::jsonb || (draft_data #> '{locales,en,content}')) WHERE id = $1`,
    [shop.pageId, JSON.stringify(blocks)],
  )
  env.session = shop.owner
  return shop
}
const idOf = (type: string) => `old-${type}`
const OLD = WHOLE.map((type) => starter(type, idOf(type)))
const NEW = WHOLE.map((type) => today(type, 'en', idOf(type)))
const button = (words: string) => [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)

/** What buyers get for each of the 15 on the published home page; null for a section that is not there */
function live(): Record<string, string | null> {
  const html = (files.get('index.html') ?? '').replace(/<link rel="stylesheet"[^>]*>/g, '')
  if (!html) throw new Error('nothing was published')
  const site = new DOMParser().parseFromString(html, 'text/html')
  return Object.fromEntries(
    WHOLE.map((type) => [type, (site.getElementById(idOf(type)) ?? site.querySelector(`[data-block-id="${idOf(type)}"]`))?.outerHTML ?? null]),
  )
}
const present = () => Object.entries(live()).flatMap(([type, html]) => (html === null ? [] : [type]))
/** Publishes the page as it is stored, without an editor */
async function publishStored(shop: Shop) {
  const now = await draft(shop)
  const result = await publish(now.page, 'en', { siteId: shop.siteId, pageId: shop.pageId, expectedDraftVersion: now.version } as never)
  expect(result).toMatchObject({ ok: true, status: 'LIVE' })
  return live()
}
async function pressSave(shop: Shop, from: number) {
  await click(button('Save draft'))
  await eventually(async () => (await draft(shop)).version > from, 'the save')
  await settle(100)
}
async function pressPublish() {
  await click(button('Publish'))
  await eventually(() => files.size > 0, 'the publish', 20_000)
  expect(await env.publish.mock.results.at(-1)?.value).toMatchObject({ ok: true, status: 'LIVE' })
}

it('opened, saved and published: 15 of 15 are on the site, the same as a page made today', async () => {
  const shop = await shopWith(OLD)
  const before = await draft(shop)
  await openShop(shop)
  await pressSave(shop, before.version)
  const after = await draft(shop)
  expect(after.version).toBe(before.version + 1)
  expect(blocksOf(after.page).slice(0, WHOLE.length)).toEqual(NEW)
  expect(blocksOf(after.page).slice(WHOLE.length)).toEqual(blocksOf(before.page).slice(WHOLE.length))
  await pressPublish()
  expect(present()).toEqual([...WHOLE])
  const filled = live()

  // the same save a second time, as when a browser sends it again: refused, and nothing is stored twice
  expect(await saveDraftAction(shop.pageId, 'en', before.version, after.page)).toMatchObject({ ok: false, conflict: true })
  expect(await draft(shop)).toEqual(after)
  await closeEditor()

  // ---- a shop that puts the same sections on its page today
  const other = await shopWith(NEW)
  expect(filled).toEqual(await publishStored(other))
}, 120_000)

it('a section the merchant has edited keeps the words and is published as before; the others are filled', async () => {
  const mine: Record<string, Block> = {
    Announcement: starter('Announcement', idOf('Announcement'), { text: 'Closed on Monday' }),
    // only its title: the publish shows it with an empty list, today as before
    CompanyTimeline: starter('CompanyTimeline', idOf('CompanyTimeline'), { title: 'Since the first lamp' }),
    // the publish does not count these names as content, so it leaves the section out, today as before
    ComparisonTable: starter('ComparisonTable', idOf('ComparisonTable'), { columns: ['LED', 'Halogen'] }),
  }
  const shop = await shopWith(WHOLE.map((type) => mine[type] ?? starter(type, idOf(type))))
  const asBefore = await publishStored(shop)
  expect(asBefore.Announcement).toContain('Closed on Monday')
  expect(asBefore.CompanyTimeline).toContain('Since the first lamp')
  expect(present()).toEqual(['Announcement', 'CompanyTimeline'])

  const before = await draft(shop)
  files.clear()
  await openShop(shop)
  await pressSave(shop, before.version)
  const stored = blocksOf((await draft(shop)).page)
  expect(stored.slice(0, WHOLE.length)).toEqual(WHOLE.map((type, n) => mine[type] ?? NEW[n]))
  await pressPublish()
  expect(present()).toEqual(WHOLE.filter((type) => type !== 'ComparisonTable'))
  const now = live()
  for (const type of Object.keys(mine)) expect(now[type], type).toEqual(asBefore[type])
}, 120_000)

it('only opened: the stored page and its version stay, and it publishes as before', async () => {
  const shop = await shopWith(OLD)
  const before = await draft(shop)
  const asBefore = await publishStored(shop)
  expect(present()).toEqual([])
  env.publish.mockClear()
  await openShop(shop)
  await settle(AUTOSAVE_DEBOUNCE_MS + 1_000)
  await closeEditor()
  await settle(200)
  expect(await draft(shop)).toEqual(before)
  expect(env.publish).not.toHaveBeenCalled()
  expect(await publishStored(shop)).toEqual(asBefore)
}, 120_000)

it('one shop fills its page; the page of another shop stays as it is, and neither can write into the other', async () => {
  const neighbour = await shopWith(OLD)
  const theirs = await draft(neighbour)
  const shop = await shopWith(OLD)
  const before = await draft(shop)
  await openShop(shop)
  await pressSave(shop, before.version)
  const filled = await draft(shop)
  expect(blocksOf(filled.page).slice(0, WHOLE.length)).toEqual(NEW)
  expect(await draft(neighbour)).toEqual(theirs)
  // signed in to this shop, with the address of the other one's page
  expect(await saveDraftAction(neighbour.pageId, 'en', theirs.version, filled.page)).toMatchObject({ ok: false })
  expect(await draft(neighbour)).toEqual(theirs)
}, 120_000)
