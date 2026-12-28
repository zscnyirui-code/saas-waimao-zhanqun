// The Chinese page takes the saved zh-CN copy. A merchant with Chinese names but no such copy is told before publishing
// and takes the names in one action, through the copy editor's own save. Real migrations and publish.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import { PUT } from '@/app/api/merchant/products/[productId]/copy/[locale]/route'
import { adoptedCopy } from '@/app/products/chinese-names/adopted-copy'
import ChineseNamesPage from '@/app/products/chinese-names/page'
import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { listDraftLanguageNotices } from '@/server/site-releases'

type Shop = { tenantId: string; userId: string; slug: string }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

const openShop = async (slug: string): Promise<Shop> => {
  const shop = { tenantId: randomUUID(), userId: randomUUID(), slug }
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text || ' Lighting', $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `owner@${slug}.test`])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  return shop
}
const generate = (shop: Shop, locale: 'en' | 'zh-CN') =>
  generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale })

const captured = () => {
  const files = new Map<string, string>()
  const target = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
        return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  return { files, target }
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

const ORIGIN = 'https://merchant.example.test'
const save = async (productId: string, nameZh: string) =>
  PUT(
    new Request(`${ORIGIN}/api/merchant/products/${productId}/copy/zh-CN`, {
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(adoptedCopy(nameZh)),
    }),
    { params: Promise.resolve({ productId, locale: 'zh-CN' }) },
  )
const product = async (shop: Shop, slug: string, nameZh: string, sku: string) => {
  const [row] = await asPlatform<{ id: string }>("INSERT INTO product (tenant_id, name_zh, slug, status, sku) VALUES ($1, $2, $3, 'ACTIVE', $4) RETURNING id", [
    shop.tenantId,
    nameZh,
    slug,
    sku,
  ])
  return row?.id as string
}
const copy = (shop: Shop, productId: string, locale: string, title: string) =>
  asPlatform("INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type, edited_by) VALUES ($1, $2, $3, $4, 'USER', $5)", [
    shop.tenantId,
    productId,
    locale,
    title,
    shop.userId,
  ])
const titles = (productId: string) =>
  asPlatform<{ locale: string; title: string }>('SELECT locale, title FROM product_copy WHERE product_id = $1 ORDER BY locale', [productId])
const notice = async (shop: Shop, ui: 'en' | 'zh-CN') =>
  (await listDraftLanguageNotices(db, shop, ui)).filter((n) => n.href === '/products/chinese-names').map((n) => n.text)
const rowsShown = async (shop: Shop) => {
  env.session = shop
  return JSON.stringify(await ChineseNamesPage()).match(/"englishName":"[^"]*"/g) ?? []
}

describe('Chinese names the merchant has and has not saved as copy', () => {
  it('are said before publishing, taken in one action without overwriting, and only by the workspace’s own editors', async () => {
    const shop = await openShop('adopt')
    env.session = shop
    await asPlatform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en', 'zh-CN'])", [shop.tenantId])
    await generate(shop, 'en')
    const lamp = await product(shop, 'highbay', '高棚灯', 'HB150')
    await copy(shop, lamp, 'en', 'HighBay 150')
    const rail = await product(shop, 'rail', '轨道灯内部名', 'RL1')
    await copy(shop, rail, 'en', 'Rail Light')
    await copy(shop, rail, 'zh-CN', '展架轨道灯')

    expect(await notice(shop, 'en')).toEqual(['1 product shows its English name on the Chinese page: HB150.'])
    expect(await notice(shop, 'zh-CN')).toEqual(['1 个商品在中文页面上显示英文名称：HB150。'])
    expect(await rowsShown(shop)).toEqual(['"englishName":"HighBay 150"'])

    // another workspace sees none of it and changes nothing
    const other = await openShop('other')
    await asPlatform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en', 'zh-CN'])", [other.tenantId])
    expect(await notice(other, 'en')).toEqual([])
    expect(await rowsShown(other)).toEqual([])
    expect((await save(lamp, '别家的名字')).status).toBe(404)

    // a viewer may not save
    const viewer = { ...shop, userId: randomUUID() }
    await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [viewer.userId, 'viewer@adopt.test'])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [shop.tenantId, viewer.userId])
    env.session = viewer
    expect((await save(lamp, '高棚灯')).status).toBe(403)
    expect(await titles(lamp)).toEqual([{ locale: 'en', title: 'HighBay 150' }])

    env.session = shop
    expect((await save(lamp, '高棚灯')).status).toBe(200)
    // copy that is there already is not overwritten
    expect((await save(rail, '轨道灯内部名')).status).toBe(409)
    expect(await titles(lamp)).toEqual([
      { locale: 'en', title: 'HighBay 150' },
      { locale: 'zh-CN', title: '高棚灯' },
    ])
    expect(await titles(rail)).toContainEqual({ locale: 'zh-CN', title: '展架轨道灯' })
    expect(await asPlatform('SELECT 1 FROM product_revision WHERE product_id = $1', [lamp])).toHaveLength(1)
    expect(await asPlatform("SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'product_copy.save'", [shop.tenantId])).toHaveLength(1)
    expect(await notice(shop, 'en')).toEqual([])
    // saving published nothing
    expect(await asPlatform('SELECT 1 FROM site_release WHERE tenant_id = $1', [shop.tenantId])).toEqual([])

    const [home] = await asPlatform<{ id: string; draft_version: number; doc: PageData; site_id: string }>(
      `SELECT id, draft_version, draft_data -> 'locales' -> 'en' AS doc, site_id FROM page WHERE tenant_id = $1 AND page_type = 'HOME'`,
      [shop.tenantId],
    )
    const { files, target } = captured()
    expect(
      await runPublishRelease(toPuckData(home?.doc as PageData), 'en', {
        target: { siteId: home?.site_id as string, pageId: home?.id as string, expectedDraftVersion: home?.draft_version as number },
        storefrontTarget: target,
      }),
    ).toMatchObject({ ok: true })
    expect(files.get('zh-CN/products/highbay/index.html')).toContain('<h1>高棚灯</h1>')
  })
})
