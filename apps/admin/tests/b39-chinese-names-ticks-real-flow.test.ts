// @vitest-environment happy-dom
// Only the ticked products get their Chinese name saved: the screen, the copy route and the database together.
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

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { PUT } from '@/app/api/merchant/products/[productId]/copy/[locale]/route'
import ChineseNamesPage from '@/app/products/chinese-names/page'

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

const ORIGIN = 'https://merchant.example.test'

describe('ticking Chinese names', () => {
  it('saves the ticked product and leaves the unticked one without Chinese copy', async () => {
    const shop = await openShop('ticks')
    env.session = shop
    await asPlatform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en', 'zh-CN'])", [shop.tenantId])
    const ids: string[] = []
    for (const [slug, nameZh, sku, english] of [
      ['highbay', '高棚灯', 'HB150', 'HighBay 150'],
      ['rail', '内部样品勿用', 'RL1', 'Rail Light'],
    ] as const) {
      const [row] = await asPlatform<{ id: string }>(
        "INSERT INTO product (tenant_id, name_zh, slug, status, sku) VALUES ($1, $2, $3, 'ACTIVE', $4) RETURNING id",
        [shop.tenantId, nameZh, slug, sku],
      )
      ids.push(row?.id as string)
      await asPlatform("INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type, edited_by) VALUES ($1, $2, 'en', $3, 'USER', $4)", [
        shop.tenantId,
        row?.id,
        english,
        shop.userId,
      ])
    }
    const fetcher = async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      headers.set('origin', ORIGIN)
      // happy-dom drops Origin from a constructed request; the server gets it from the network
      const request = new Request(ORIGIN + url, init)
      Object.defineProperty(request, 'headers', { value: headers })
      return PUT(request, { params: Promise.resolve({ productId: url.split('/')[4] as string, locale: 'zh-CN' }) })
    }
    vi.stubGlobal('fetch', fetcher)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const page = await ChineseNamesPage()
    // the workbench itself, without the console shell around it
    await act(async () => root.render(createElement('div', null, (page.props as { children: React.ReactNode }).children)))
    await act(async () => host.querySelector<HTMLInputElement>(`input[type="checkbox"][value="${ids[0]}"]`)?.click())
    await act(async () => host.querySelector('button')?.click())
    await vi.waitFor(async () =>
      expect(await asPlatform("SELECT product_id FROM product_copy WHERE tenant_id = $1 AND locale = 'zh-CN'", [shop.tenantId])).not.toEqual([]),
    )
    await vi.waitFor(() => expect(host.querySelector('[role="status"]')?.textContent).toContain('HB150'))
    expect(await asPlatform<{ product_id: string }>("SELECT product_id FROM product_copy WHERE tenant_id = $1 AND locale = 'zh-CN'", [shop.tenantId])).toEqual([
      { product_id: ids[0] },
    ])
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }, 60_000)
})
