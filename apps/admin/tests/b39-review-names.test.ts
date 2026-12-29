// Batch 39 review: the Chinese names are product names, so a role that may not read products is shown none of them, and
// the notice list they are part of still loads. Real migrations.
import { randomUUID } from 'node:crypto'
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

import ChineseNamesPage from '@/app/products/chinese-names/page'
import { listUntakenChineseNames } from '@/server/chinese-name-notice'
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
beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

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
describe('batch 39 Chinese names and the product read permission', () => {
  it('says and shows nothing to FINANCE, which the product list refuses', async () => {
    const shop = await openShop('finance')
    await asPlatform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en', 'zh-CN'])", [shop.tenantId])
    const lamp = await product(shop, 'highbay', '高棚灯', 'HB150')
    await copy(shop, lamp, 'en', 'HighBay 150')
    const finance = { ...shop, userId: randomUUID() }
    await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [finance.userId, 'finance@names.test'])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'FINANCE', 'ACTIVE')", [shop.tenantId, finance.userId])

    await expect(listUntakenChineseNames(db, shop)).resolves.toHaveLength(1)
    await expect(listUntakenChineseNames(db, finance)).rejects.toMatchObject({ code: 'forbidden' })
    expect((await listDraftLanguageNotices(db, finance, 'en')).filter((n) => n.href === '/products/chinese-names')).toEqual([])
    env.session = finance
    const page = JSON.stringify(await ChineseNamesPage())
    expect(page).not.toContain('HighBay 150')
    expect(page).toContain('data-role-gate')
  })
})
