// C6-01 / C3: the release console sends the language of the admin interface. A merchant whose home page exists only in
// English and who works in the Chinese interface must still publish their own home page, never the built-in sample one.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'zh-CN', getTranslations: async () => (key: string) => key }))

import { POST as postRelease } from '@/app/api/releases/route'
import { demoHomePage } from '@/app/editor/demo-page'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'

interface Shop {
  readonly tenantId: string
  readonly userId: string
  readonly siteId: string
  readonly slug: string
  readonly homeId: string
}

const homePage = (headline: string, formId = 'form-1'): PageData => ({
  root: { props: { title: `${headline} | Home`, description: `${headline} description` } },
  content: [
    { type: 'Hero', props: { id: 'hero-1', _v: 1, headline, subheadline: 'OEM supply', media: { kind: 'none' }, align: 'start' } },
    {
      type: 'InquiryForm',
      props: {
        id: formId,
        _v: 1,
        title: 'Request a quotation',
        extraFields: ['company', 'country'],
        submitLabel: 'Send RFQ',
        consentText: 'We use your contact details solely to reply to this inquiry.',
        successMessage: 'Thank you. We will reply soon.',
      },
    },
  ],
})

/** The headline of the built-in sample home page: it must not reach a merchant's site. */
const sampleHeadline = (): string => {
  const hero = (demoHomePage('zh-CN').content as Array<{ type: string; props: Record<string, unknown> }>).find((b) => b.type === 'Hero')
  const headline = hero?.props.headline
  if (typeof headline !== 'string' || headline.length < 4) throw new Error('sample home page has no plain headline to look for')
  return headline
}

describe('publishing from the Chinese admin interface', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const insert = async (text: string, params: readonly unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id)
  const signIn = (tenantId: string, userId: string) => mocks.session.mockResolvedValue({ tenantId, userId })

  async function openShop(slug: string, locales: readonly string[], headline: string): Promise<Shop> {
    const tenantId = await insert(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`owner@${slug}.test`, slug])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', $2::text[], 'DRAFT')", [
      tenantId,
      locales,
    ])
    await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
      `${slug}.sites.neutral-host.test`,
      tenantId,
      siteId,
    ])
    const { pageId } = await createHomeDraft(db, { tenantId, userId }, siteId, 'en', homePage(headline))
    return { slug, tenantId, userId, siteId, homeId: pageId }
  }

  /** Every HTML file of the release the public address points at, as the storefront server reads it. */
  async function servedHtml(shop: Shop): Promise<Map<string, string>> {
    const route = JSON.parse(await readFile(path.join(staticRoot, 'routes', `${shop.slug}.sites.neutral-host.test.json`), 'utf8')) as {
      storagePrefix: string
    }
    const root = path.join(staticRoot, 'objects', route.storagePrefix)
    const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith('.html'))
    return new Map(await Promise.all(files.map(async (f) => [f, await readFile(path.join(root, f), 'utf8')] as const)))
  }
  const filesShowing = (html: Map<string, string>, text: string) => [...html].filter(([, body]) => body.includes(text)).map(([file]) => file)

  const publish = (locale: 'en' | 'zh-CN') =>
    postRelease(
      new Request(`${ORIGIN}/api/releases`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ locale }),
      }),
    )
  const liveSpec = async (shop: Shop) =>
    (
      await sql<{ spec: string }>(
        `SELECT v.spec::text AS spec FROM site s JOIN site_release r ON r.id = s.current_release_id
           JOIN site_spec_version v ON v.id = r.spec_version_id WHERE s.tenant_id = $1::uuid`,
        [shop.tenantId],
      )
    )[0]?.spec ?? ''

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'publish-language-static-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('SESSION_SECRET', 'test-only-release-secret-0123456789')
    resetDefaultStorefrontPublishBundle()
  }, 120_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  it('an English-only site stays the merchant’s own English site, also when published twice', async () => {
    const shop = await openShop('lang-en-only', ['en'], 'Brass Valves Direct')
    signIn(shop.tenantId, shop.userId)
    for (let round = 0; round < 2; round += 1) {
      expect((await publish('zh-CN')).status).toBe(200)
      const html = await servedHtml(shop)
      expect(html.get('index.html')).toContain('Brass Valves Direct')
      expect(filesShowing(html, sampleHeadline())).toEqual([])
      expect([...html.keys()].filter((f) => f.startsWith('zh-CN'))).toEqual([])
      expect(await liveSpec(shop)).not.toContain(sampleHeadline())
    }
  }, 180_000)

  it('Chinese is enabled but has no home page yet: the sample home page is not published in its place', async () => {
    const other = await openShop('lang-neighbour', ['en'], 'Neighbour Pumps')
    signIn(other.tenantId, other.userId)
    expect((await publish('en')).status).toBe(200)
    const before = await servedHtml(other)

    const shop = await openShop('lang-zh-missing', ['en', 'zh-CN'], 'Steel Flanges Direct')
    signIn(shop.tenantId, shop.userId)
    expect((await publish('zh-CN')).status).toBe(200)
    const html = await servedHtml(shop)
    expect(html.get('index.html')).toContain('Steel Flanges Direct')
    expect(filesShowing(html, sampleHeadline())).toEqual([])
    expect(filesShowing(html, 'Neighbour Pumps')).toEqual([])
    expect(await liveSpec(shop)).not.toContain(sampleHeadline())
    // the neighbour's public site did not move
    expect(await servedHtml(other)).toEqual(before)
  }, 180_000)

  it('a Chinese home page the merchant did write is still published, and a sales member is refused', async () => {
    const shop = await openShop('lang-both', ['en', 'zh-CN'], 'Copper Fittings Direct')
    const saved = await saveDraft(
      db,
      { tenantId: shop.tenantId, userId: shop.userId },
      {
        pageId: shop.homeId,
        locale: 'zh-CN',
        baseVersion: 1,
        data: homePage('铜管件工厂直供'),
        requiredBlockIds: [],
      },
    )
    expect(saved).toEqual({ ok: true, draftVersion: 2 })

    const sales = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', ['sales@lang-both.test', 'Sales'])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'SALES', 'ACTIVE')", [shop.tenantId, sales])
    signIn(shop.tenantId, sales)
    expect((await publish('zh-CN')).status).toBe(403)
    expect(await liveSpec(shop)).toBe('')

    signIn(shop.tenantId, shop.userId)
    expect((await publish('zh-CN')).status).toBe(200)
    const html = await servedHtml(shop)
    expect(html.get('index.html')).toContain('Copper Fittings Direct')
    expect(filesShowing(html, '铜管件工厂直供').length).toBeGreaterThan(0)
  }, 180_000)
})
