// Lane "large pages", L1 and L3: a page of 500 parts in two languages on its whole way: autosave, preview, publish over HTTP,
// reading back what is stored and what is online. Real actions and route, real migrations (PGlite with row level security),
// the real compiler. Part 501 is refused at each of these doors, in the language of the console.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { bytesOf, countParts, LARGE, type LargeLocale, largePage, libraryPart, marksIn } from '../../renderer/tests/w2-large-page.ts'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), ui: 'en' }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => env.ui }))

import { POST } from '@/app/api/editor/publish/route'
import { previewAction, publishAction, saveDraftAction } from '@/app/editor/actions'
import { requiredBlockIdsOf } from '@/editor/puck-data'
import { createSitePage, restorePageVersion } from '@/server/editor-lifecycle'
import { getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'
import nextConfig from '../next.config'

const ORIGIN = 'https://admin.neutral-host.test'
const KB = 1024
/** What Next takes in the body of a server action when the configuration says nothing */
const ACTION_BODY = 1024 * KB

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  resetDefaultStorefrontPublishBundle()
}, 120_000)
beforeEach(() => {
  env.ui = 'en'
})
afterAll(async () => {
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
})

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
const asPlatform = <T>(work: (query: Query) => Promise<T>) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return work((sql, params) => tx.query<Record<string, unknown>>(sql, params))
  })

interface Shop {
  session: { tenantId: string; userId: string }
  siteId: string
  pageId: string
  version: number
  /** the inquiry entries of the page the shop starts with: no page may lose them */
  keeps: PageData['content']
}
async function openShop(slug: string): Promise<Shop> {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  await asPlatform(async (query) => {
    await query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Large Lighting', 'Large Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [session.tenantId, slug],
    )
    await query("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [session.userId, `owner@${slug}.test`])
    await query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
    await query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
  })
  env.session = session
  await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  await asPlatform((query) =>
    query(`UPDATE site SET locales = ARRAY['en','zh-CN'], settings = jsonb_set(settings, '{locales}', '["en","zh-CN"]') WHERE tenant_id = $1`, [
      session.tenantId,
    ]),
  )
  const loaded = await loadHomeDraft(db, session, 'en')
  if (loaded.status !== 'ok' || !loaded.page) throw new Error('no draft')
  const needed = new Set(requiredBlockIdsOf(loaded.page))
  const keeps = loaded.page.content.filter((block) => needed.has(String(block.props.id)))
  if (keeps.length !== needed.size) throw new Error('an inquiry entry is nested')
  return { session, siteId: loaded.siteId, pageId: loaded.pageId, version: loaded.draftVersion, keeps }
}

/** A page of exactly `parts` parts that keeps the inquiry entries of this shop */
function pageFor(shop: Shop, locale: LargeLocale, parts = LARGE, wordy = false): PageData {
  const page = largePage({ locale, parts: parts - shop.keeps.length + 1, wordy, title: locale === 'en' ? 'Large page' : '很长的页面' })
  const content = [...page.content.slice(0, -1), ...shop.keeps] as PageData['content']
  const whole = { ...page, content }
  if (countParts(whole).total !== parts) throw new Error(`made ${countParts(whole).total} parts`)
  return whole
}
async function save(shop: Shop, locale: LargeLocale, page: PageData): Promise<number> {
  const saved = await saveDraftAction(shop.pageId, locale, shop.version, page)
  if (!saved.ok) throw new Error(JSON.stringify(saved).slice(0, 400))
  shop.version = saved.draftVersion
  return saved.draftVersion
}
const stored = async (shop: Shop, locale: LargeLocale) => {
  const loaded = await loadHomeDraft(db, shop.session, locale)
  return loaded.status === 'ok' ? loaded.page : null
}

function request(body: string, origin = ORIGIN): Request {
  const req = new Request(`${ORIGIN}/api/editor/publish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
  const read = req.headers.get.bind(req.headers)
  Object.defineProperty(req.headers, 'get', { value: (name: string) => (name.toLowerCase() === 'origin' ? origin : read(name)) })
  return req
}
const publishBody = (shop: Shop, locale: LargeLocale, page: PageData) =>
  JSON.stringify({ data: page, locale, target: { siteId: shop.siteId, pageId: shop.pageId, expectedDraftVersion: shop.version } })
async function publish(shop: Shop, locale: LargeLocale, page: PageData) {
  const res = await POST(request(publishBody(shop, locale, page)))
  const body = (await res.json()) as { ok?: boolean; issues?: string[]; storagePrefix?: string; hostname?: string }
  return { status: res.status, body, text: JSON.stringify(body).slice(0, 600) }
}
async function online(shop: Shop, prefix: string | undefined, file: string): Promise<string> {
  const object = await getDefaultStorefrontPublishBundle()?.storage.getObject({
    tenantId: shop.session.tenantId,
    path: `${String(prefix).replace(/\/+$/, '')}/${file}`,
  })
  const body = (object as { body?: unknown } | null)?.body
  if (body === undefined) throw new Error(`nothing online at ${prefix}/${file}`)
  return typeof body === 'string' ? body : Buffer.from(body as Uint8Array).toString('utf8')
}
/** Equal part for part; a difference is told by its first part, not by printing both pages */
function expectSame(found: PageData | null, page: PageData): void {
  expect(found ? countParts(found).total : 0).toBe(countParts(page).total)
  expect(found?.root).toEqual(page.root)
  expect(found?.content.find((part, n) => !isDeepStrictEqual(part, page.content[n]))).toBeUndefined()
}
const main = (html: string) => /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? ''
/** Parts of which at least one sentence can be read */
const partsIn = (text: string) => new Set([...marksIn(text)].map((mark) => mark.slice(1, 3)))

describe('a page of 500 parts in two languages', () => {
  let shop: Shop
  const pages = {} as Record<LargeLocale, PageData>
  beforeAll(async () => {
    shop = await openShop('large-page')
    for (const locale of ['en', 'zh-CN'] as const) pages[locale] = pageFor(shop, locale)
  }, 120_000)

  it('is as large as such pages are, and what the editor sends fits into the body of an action', () => {
    const sizes = { en: bytesOf(pages.en), zh: bytesOf(pages['zh-CN']) }
    // 500 parts of the pages the two lighting and appliance templates start with are 180 to 320 KB in one language
    for (const size of Object.values(sizes)) {
      expect(size).toBeGreaterThan(200 * KB)
      expect(size).toBeLessThan(330 * KB)
    }
    const limit = (nextConfig as { experimental?: { serverActions?: { bodySizeLimit?: number | string } } }).experimental?.serverActions?.bodySizeLimit
    const unit = { kb: KB, mb: KB * KB } as const
    const said = /^(\d+(?:\.\d+)?)\s*(kb|mb)$/i.exec(String(limit ?? '1mb'))
    const allowed = typeof limit === 'number' ? limit : Number(said?.[1]) * unit[(said?.[2] ?? 'mb').toLowerCase() as 'kb' | 'mb']
    // the editor sends the page of one language with its id, its version and the chosen colours
    const wordy = bytesOf([shop.pageId, 'en', 12, pageFor(shop, 'en', LARGE, true), true])
    expect(wordy).toBeLessThan(allowed)
    expect(allowed).toBeGreaterThanOrEqual(ACTION_BODY)
    expect(allowed).toBeLessThanOrEqual(4 * ACTION_BODY)
  })

  it('is saved in both languages and read back part for part', async () => {
    await save(shop, 'en', pages.en)
    await save(shop, 'zh-CN', pages['zh-CN'])
    expectSame(await stored(shop, 'en'), pages.en)
    expectSame(await stored(shop, 'zh-CN'), pages['zh-CN'])
  }, 60_000)

  it('the same save sent twice is stored once', async () => {
    const at = shop.version
    await save(shop, 'en', pages.en)
    expect(await saveDraftAction(shop.pageId, 'en', at, pages.en)).toEqual({ ok: false, conflict: true, currentVersion: at + 1 })
    const versions = await asPlatform((query) => query('SELECT count(*)::int AS n FROM page_version WHERE page_id = $1 AND version > $2', [shop.pageId, at]))
    expect(versions.rows).toEqual([{ n: 1 }])
  }, 60_000)

  it('is shown in the preview with the words of every part, and needs nothing from outside', async () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const seen = await previewAction(pages[locale], locale, undefined, shop.pageId, shop.version)
      if (!seen.ok) throw new Error(seen.message)
      expect(partsIn(main(seen.html)).size).toBeGreaterThan(250)
      // the code of the blocks on it came along
      expect(/<script[^>]+src="\/assets|<link[^>]+rel="stylesheet"/.test(seen.html)).toBe(false)
      expect(seen.html.includes('[data-tab-list]')).toBe(true)
    }
  }, 90_000)

  it('goes online in both languages with the words the preview showed', async () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const seen = await previewAction(pages[locale], locale, undefined, shop.pageId, shop.version)
      const out = await publish(shop, locale, pages[locale])
      expect(out.status, out.text).toBe(200)
      expect(out.body.ok).toBe(true)
      const html = await online(shop, out.body.storagePrefix, locale === 'en' ? 'index.html' : 'zh-CN/index.html')
      const shown = seen.ok ? partsIn(main(seen.html)) : new Set<string>()
      expect(shown.size).toBeGreaterThan(250)
      expect([...shown].filter((part) => !partsIn(main(html)).has(part))).toEqual([])
      expect(out.body.hostname).toBeTruthy()
    }
  }, 120_000)

  it('an earlier version of it is brought back whole', async () => {
    const at = shop.version
    const shorter = { ...pages.en, content: pages.en.content.slice(-40) } as PageData
    await save(shop, 'en', shorter)
    const back = await restorePageVersion(db, shop.session, { pageId: shop.pageId, targetVersion: at, baseVersion: shop.version })
    expect(back, JSON.stringify(back)).toMatchObject({ ok: true })
    expectSame(await stored(shop, 'en'), pages.en)
    const now = await loadHomeDraft(db, shop.session, 'en')
    shop.version = now.status === 'ok' ? now.draftVersion : shop.version
  }, 60_000)

  it('another shop neither sees nor changes it', async () => {
    const mine = { ...shop }
    const other = await openShop('large-page-other')
    expect(await saveDraftAction(mine.pageId, 'en', mine.version, pages.en)).toEqual({ ok: false, issues: ['page not found'] })
    expect(await previewAction(pages.en, 'en', undefined, mine.pageId, mine.version)).toEqual({ ok: false, message: 'page not found' })
    const out = await publish({ ...other, siteId: mine.siteId, pageId: mine.pageId, version: mine.version }, 'en', pages.en)
    expect(out.body.ok, out.text).not.toBe(true)
    env.session = mine.session
    expectSame(await stored(mine, 'en'), pages.en)
  }, 60_000)
})

it('the preview of a page brings the code of its own blocks along, whatever the other pages of the site need', async () => {
  const shop = await openShop('large-preview-code')
  const title = { root: { props: { title: 'Videos' } } }
  const video = { type: 'Video', props: { id: 'film', _v: 1, video: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' }, title: 'Film' } }
  const other = { ...title, content: [video, ...shop.keeps.map((block) => ({ ...block, props: { ...block.props, id: `${block.props.id}-2` } }))] }
  await createSitePage(db, shop.session, { route: '/film', pageType: 'CUSTOM', locale: 'en', title: 'Film', templatePage: other as unknown as PageData })
  const page = { ...title, content: [libraryPart('Tabs', 1, 'en'), ...shop.keeps] } as unknown as PageData
  const seen = await previewAction(page, 'en', undefined, shop.pageId, await save(shop, 'en', page))
  if (!seen.ok) throw new Error(seen.message)
  const has = (text: string) => seen.html.includes(text)
  expect({ tabs: has('role="tablist"'), code: has('[data-tab-list]'), left: has('<script src="/assets'), others: has('[data-video-trigger]') }).toEqual({
    tabs: true,
    code: true,
    left: false,
    others: false,
  })
}, 60_000)

describe('a page of 500 parts with a lot to read', () => {
  it('is published over HTTP when the editor could save it', async () => {
    const shop = await openShop('large-words')
    const page = pageFor(shop, 'en', LARGE, true)
    const body = publishBody(shop, 'en', page)
    expect(Buffer.byteLength(body)).toBeGreaterThan(550 * KB)
    expect(Buffer.byteLength(body)).toBeLessThan(ACTION_BODY)
    await save(shop, 'en', page)
    const out = await publish(shop, 'en', page)
    expect(out.status, out.text).toBe(200)
    expect(partsIn(main(await online(shop, out.body.storagePrefix, 'index.html'))).size).toBeGreaterThan(250)
  }, 120_000)

  it('a request far larger than any page is still refused before it is read', async () => {
    const shop = await openShop('large-refused')
    const before = await stored(shop, 'en')
    const body = JSON.stringify({ data: { root: { props: { title: 'x'.repeat(2 * KB * KB) } }, content: [] }, locale: 'en' })
    const res = await POST(request(body))
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ code: 'invalid_input' })
    expect(await stored(shop, 'en')).toEqual(before)
  }, 60_000)
})

describe('part 501', () => {
  let shop: Shop
  beforeAll(async () => {
    shop = await openShop('large-501')
  }, 60_000)
  const HAN = /[\u4e00-\u9fff]/
  /** Says the limit in the language of the console, in words and not as a path into the data */
  const clear = (ui: string, said: string | undefined) => {
    expect(said).toMatch(/\b500\b|500/)
    expect(HAN.test(String(said)), said).toBe(ui === 'zh-CN')
    expect(said).not.toMatch(/\/content|\bitems\b|\barray\b/)
  }

  it.each(['en', 'zh-CN'])(
    'is refused on save, in the preview and when publishing, and nothing is stored (%s)',
    async (ui) => {
      env.ui = ui
      const over = pageFor(shop, 'en', LARGE + 1)
      const before = await stored(shop, 'en')

      const saved = await saveDraftAction(shop.pageId, 'en', shop.version, over)
      if (saved.ok || !('issues' in saved)) throw new Error('saved')
      expect(saved.issues).toHaveLength(1)
      clear(ui, saved.issues[0])

      const seen = await previewAction(over, 'en', undefined, shop.pageId)
      if (seen.ok) throw new Error('shown')
      clear(ui, seen.message)

      const checked = await publishAction(over, 'en')
      if (checked.ok) throw new Error('passed the check')
      clear(ui, checked.issues[0])

      const out = await publish(shop, 'en', over)
      expect([out.status, out.body.ok], out.text).toEqual([422, false])
      clear(ui, out.body.issues?.[0])

      expect(await stored(shop, 'en')).toEqual(before)
    },
    60_000,
  )

  it('is the limit for one list and for one container as well: 500 pass, 501 do not', async () => {
    const small = (count: number) => Array.from({ length: count }, (_, n) => ({ type: 'Spacer', props: { id: `s${n}`, _v: 1, size: 'sm', divider: false } }))
    const titled = (content: object[]) => ({ root: { props: { title: 'Page' } }, content: [...content, ...shop.keeps] }) as unknown as PageData
    const free = LARGE - shop.keeps.length
    const grid = (count: number) => [{ type: 'Grid', props: { id: 'grid', _v: 1, columns: 3, gap: 'md', items: small(count) } }]
    for (const [fits, over] of [
      [titled(small(free)), titled(small(free + 1))],
      [titled(grid(free - 1)), titled(grid(free))],
    ] as const) {
      expect(countParts(fits).total).toBe(LARGE)
      await save(shop, 'en', fits)
      const refused = await saveDraftAction(shop.pageId, 'en', shop.version, over)
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, issues: [expect.stringContaining('500')] })
    }
  }, 60_000)

  it('sections in four levels are saved, a fifth is refused', async () => {
    const nested = (levels: number): object =>
      levels === 1
        ? { type: 'Spacer', props: { id: 'bottom', _v: 1, size: 'sm', divider: false } }
        : { type: 'Section', props: { id: `l${levels}`, _v: 1, background: 'default', width: 'container', padding: 'normal', children: [nested(levels - 1)] } }
    const titled = (levels: number) => ({ root: { props: { title: 'Page' } }, content: [nested(levels), ...shop.keeps] }) as unknown as PageData
    await save(shop, 'en', titled(4))
    const refused = await saveDraftAction(shop.pageId, 'en', shop.version, titled(5))
    expect(refused).toMatchObject({ ok: false, issues: [expect.stringMatching(/\b4\b/)] })
    expect(await stored(shop, 'en')).toEqual(titled(4))
  }, 60_000)
})
