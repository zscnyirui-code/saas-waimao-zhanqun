// Batch 33: an attribute the merchant named reads by that name wherever facts are shown. Real routes and pages.
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const now = vi.hoisted(() => ({ session: null as unknown, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: now.getDb, hasConfiguredDatabaseUrl: () => true }))
vi.mock('@/server/session', () => ({ currentSession: async () => now.session, requireSession: async () => now.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => now.locale, getTranslations: async () => (key: string) => key }))
vi.mock('next-intl', () => ({ useLocale: () => now.locale, useTranslations: () => (key: string) => key }))
vi.mock('next/image', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh() {}, push() {} }),
  usePathname: () => '/facts',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { POST as defineAttribute } from '@/app/api/catalog/custom-attributes/route'
import { POST as addFact } from '@/app/api/merchant/facts/route'
import { PATCH } from '@/app/api/merchant/products/[productId]/basic/route'
import AdjudicatePage from '@/app/facts/adjudicate/page'
import FactsPage from '@/app/facts/page'

const ORIGIN = 'https://admin.neutral-host.test'
const KEY = 'x_err9dv'
let tdb: TestDb
let productId = ''
let mine: { tenantId: string; userId: string }
let other: { tenantId: string; userId: string }

const one = async (text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return String((await tx.query<{ id: string }>(text, params)).rows[0]?.id)
  })

async function workspace(slug: string) {
  const tenantId = await one(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    [slug],
  )
  const userId = await one(`INSERT INTO user_account (email, display_name) VALUES ($1, 'o') RETURNING id`, [`o@${slug}.test`])
  await one(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE') RETURNING id`, [tenantId, userId])
  return { tenantId, userId }
}

const json = (url: string, method: string, body: unknown) =>
  new Request(`${ORIGIN}${url}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://pglite.invalid/test')
  vi.stubEnv('ADMIN_SESSION_SECRET', 'batch-33-own-names-secret-0123456789')
  tdb = await createTestDb()
  now.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  mine = await workspace('names-co')
  other = await workspace('other-co')
  now.session = mine
  productId = await one(`INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, '面板灯', 'panel', 'DRAFT') RETURNING id`, [mine.tenantId])
  const defined = await defineAttribute(
    json('/api/catalog/custom-attributes', 'POST', { key: KEY, names: { 'zh-CN': '灯珠品牌' }, valueType: 'text', subjectTypes: ['PRODUCT'] }),
  )
  expect(defined.status).toBeLessThan(300)
  const added = await addFact(
    json('/api/merchant/facts', 'POST', {
      subjectType: 'PRODUCT',
      subjectId: productId,
      attributeKey: KEY,
      value: { t: 'text', text: 'Sanan' },
      validUntil: null,
    }),
  )
  expect(added.status).toBeLessThan(300)
}, 120_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

/** The specNames a server page hands to its workbench. */
function namesGiven(node: unknown): Record<string, string> | undefined {
  if (Array.isArray(node)) return node.map(namesGiven).find(Boolean)
  const props = (node as ReactElement<{ specNames?: Record<string, string>; children?: unknown }> | null)?.props
  return props ? (props.specNames ?? namesGiven(props.children)) : undefined
}

describe('the name the merchant gave a field', () => {
  it('is what the fact ledger shows, in both screen languages', async () => {
    for (const locale of ['en', 'zh-CN']) {
      now.locale = locale
      const html = renderToStaticMarkup((await FactsPage()) as ReactElement)
      expect(html).toContain('灯珠品牌')
      expect(html).not.toContain('err9dv')
    }
  })

  it('is given to the adjudication screen, and to no other workspace', async () => {
    now.locale = 'en'
    expect(namesGiven(await AdjudicatePage())?.[KEY]).toBe('灯珠品牌')
    now.session = other
    expect(namesGiven(await AdjudicatePage())?.[KEY]).toBeUndefined()
    now.session = mine
  })

  it('names the field when putting the product live is refused', async () => {
    const res = await PATCH(json(`/api/merchant/products/${productId}/basic`, 'PATCH', { status: 'ACTIVE' }), {
      params: Promise.resolve({ productId }),
    })
    expect(res.status).toBe(409)
    expect(JSON.stringify(await res.json())).toContain('"en":["灯珠品牌"],"zh-CN":["灯珠品牌"]')
  })
})
