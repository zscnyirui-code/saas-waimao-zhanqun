// The budget page shows the same six-decimal amounts as the other wallet pages.
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: null as null | { tenantId: string; userId: string } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/wallet' }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getRequestConfig: (config: unknown) => config,
  getTranslations: async () => (key: string) => key,
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { GET } from '@/app/api/wallet/budget-invoice/route'
import BudgetInvoicePage from '@/app/wallet/budget-invoice/page'

const uid = (n: number) => `f0270000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B, VIEWER_A, STAFF, LIST, ITEM] = [uid(1), uid(2), uid(3), uid(4), uid(5), uid(6), uid(7), uid(8)]

describe('wallet walk faults', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>

  const rows = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const as = (userId: string) => {
    browser.session = { tenantId: userId === OWNER_B ? TENANT_B : TENANT_A, userId }
  }
  const page = async (render: () => Promise<unknown>) => renderToStaticMarkup((await render()) as never)
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'two workspaces for a test' }, async (tx) => {
      for (const [n, user] of [OWNER_A, OWNER_B, VIEWER_A, STAFF].entries()) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `u${n}@example.test`])
      }
      await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         SELECT v.id, v.slug, v.slug, v.slug, 'MY', p.pack_code, p.version, 'ACTIVE'
           FROM (SELECT pack_code, version FROM pack_version LIMIT 1) p, (VALUES ($1::uuid, 'b27-a'), ($2::uuid, 'b27-b')) v(id, slug)`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($3, $4, 'OWNER', 'ACTIVE'), ($1, $5, 'VIEWER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, TENANT_B, OWNER_B, VIEWER_A],
      )
      await tx.query('INSERT INTO price_list (id, version, effective_from) VALUES ($1, 9001, now())', [LIST])
      await tx.query(
        `INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
         VALUES ($1, $2, 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 6600000, 8580000)`,
        [ITEM, LIST],
      )
      await tx.query("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1", [LIST, STAFF])
      for (const tenant of [TENANT_A, TENANT_B]) {
        await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [tenant])
        await tx.query(`INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1, 'USD', 'MANUAL', 100000)`, [tenant])
        await tx.query(`UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3 WHERE tenant_id = $1`, [tenant, `B27-${tenant}`, STAFF])
      }
      // USD 10.00 cap; the saved warning line of A is 95 percent
      await tx.query(
        `INSERT INTO budget (tenant_id, scope, period, currency, limit_micros, warning_ratio_pct, zero_balance_inbox_enabled)
         VALUES ($1, 'TOTAL', 'MONTHLY', 'USD', 10000000, 95, true), ($2, 'TOTAL', 'MONTHLY', 'USD', 10000000, 80, false)`,
        [TENANT_A, TENANT_B],
      )
    })
    // each workspace spends USD 8.58, 86 percent of the cap
    for (const [tenantId, userId] of [
      [TENANT_A, OWNER_A],
      [TENANT_B, OWNER_B],
    ] as const) {
      await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
        tx.query(
          `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, price_list_id, price_item_id,
                                     quantity, cost_micros, markup_bps, price_micros, amount_micros)
           VALUES ($1, 'USD', $4, 'THIRD_PARTY', 'social.publish', 'SOCIAL', $2, $3, 1, 6600000, 3000, 8580000, 8580000)`,
          [tenantId, LIST, ITEM, `b27-spend-${tenantId}`],
        ),
      )
    }
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('keeps the fraction of a cent in the balance and the month usage', async () => {
    as(OWNER_A)
    await rows(
      `INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
       VALUES ($1, 'USD', 39276, 'refund of one AI charge', $2, 'six-decimals-grant')`,
      [TENANT_A, STAFF],
    )
    const body = (await (await GET()).json()) as Record<string, unknown>
    // USD 1,000 topped up, 8.58 spent, 0.039276 granted back
    expect(body).toMatchObject({ availableBalanceMinor: '99145', availableBalanceMicros: '991459276', monthUsedMinor: '858' })
    expect(body.monthUsedMicros).toBeUndefined()
    const html = await page(BudgetInvoicePage)
    expect(html).toContain('991.459276')
    expect(html).not.toContain('>USD 991.45<')
  })
})
