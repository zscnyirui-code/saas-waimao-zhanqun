// Ops day one: once the platform publishes a price list, the transfer page must stop saying that no rate is announced (real migrations).
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: null as null | { tenantId: string; userId: string } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/wallet/transfer' }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getRequestConfig: (config: unknown) => config }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import TransferPage from '@/app/wallet/transfer/page'

const uid = (n: number) => `f1430000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, STAFF, LIST] = [uid(1), uid(2), uid(3), uid(4)]

describe('published prices on the transfer page', () => {
  let tdb: TestDb
  const platform = (run: (tx: { query: (sql: string, params?: readonly unknown[]) => Promise<unknown> }) => Promise<void>) =>
    tdb.db.asPlatform({ staffId: STAFF, reason: 'a workspace and a price list for a test' }, run)
  const page = async () => renderToStaticMarkup((await TransferPage()) as never)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    browser.session = { tenantId: TENANT, userId: OWNER }
    await platform(async (tx) => {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@example.test', 'o'), ($2, 's@example.test', 's')`, [OWNER, STAFF])
      await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         SELECT $1, 'price-shown', 'price-shown', 'price-shown', 'MY', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
        [TENANT],
      )
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT, OWNER])
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('says pending only while no price list is in effect, then links to the prices', async () => {
    expect(await page()).toContain('Pending announcement')

    await platform(async (tx) => {
      await tx.query('INSERT INTO price_list (id, version, effective_from) VALUES ($1, 9001, now())', [LIST])
      await tx.query(
        `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
         VALUES ($1, 3000, 'THIRD_PARTY', 'sms:my', 'COUNT', 'SMS', 50000, 65000)`,
        [LIST],
      )
      await tx.query("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1", [LIST, STAFF])
    })
    const html = await page()
    expect(html).not.toContain('Pending announcement')
    expect(html).toContain('data-published-rates')
    expect(html).toContain('See the prices in force on Wallet &amp; Usage')
  })
})
