// /wallet/budget-invoice and /wallet/transfer both save the monthly budget (A5-13, A5-14). Real handlers, schema and `admin`
// database entry, read with the parsers the page uses: a save is confirmed, and a reload shows what was saved.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as putBudget } from '../src/app/api/wallet/budget/route'
import { GET as getBudgetInvoice } from '../src/app/api/wallet/budget-invoice/route'
import { parseBudgetSaveConfirmation, parseWalletBudgetInvoiceApiResponse } from '../src/app/wallet/budget-invoice/wallet-budget-invoice-model'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => `a5130000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) }
const VIEWER = { tenantId: id(1), userId: id(12) }
const B = { tenantId: id(2), userId: id(21) }
const ORIGIN = 'https://merchant.example.test'

const put = (body: Record<string, unknown>) =>
  putBudget(
    new Request(`${ORIGIN}/api/wallet/budget`, {
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

/** What the form on /wallet/budget-invoice sends */
const pageBody = (cap: number, low: number, hardStop: boolean) => ({
  currency: 'USD',
  monthlyCapMinor: String(cap),
  warningRatioPct: 80,
  lowBalanceThresholdMinor: String(low),
  hardStopOnCap: hardStop,
  zeroBalanceToastEnabled: true,
  zeroBalanceInboxEnabled: true,
})

/** What the page shows after a reload */
const reload = async (session: typeof A) => {
  currentSession.mockResolvedValue(session)
  const res = await getBudgetInvoice()
  expect(res.status).toBe(200)
  const budget = parseWalletBudgetInvoiceApiResponse(await res.json())?.budget
  return { cap: budget?.monthlyCapMinor, low: budget?.lowBalanceThresholdMinor, hardStop: budget?.hardStopOnCap }
}

describe('monthly budget settings', () => {
  let fx: TestDb
  let db: Db

  const asPlatform = <R>(sql: string, params: unknown[] = []) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(sql, params)).rows
    })
  const stored = (tenantId: string) =>
    asPlatform<{ cap: string; freeze: boolean; low: string }>(
      `SELECT b.limit_micros::text AS cap, b.freeze_100_enabled AS freeze, w.low_balance_threshold_micros::text AS low
         FROM budget b JOIN wallet w ON w.tenant_id = b.tenant_id WHERE b.tenant_id = $1::uuid`,
      [tenantId],
    )

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'budget-a', 'Budget A', 'A', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'budget-b', 'Budget B', 'B', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${A.userId}', 'a@budget.example', 'A'), ('${VIEWER.userId}', 'v@budget.example', 'V'), ('${B.userId}', 'b@budget.example', 'B');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${A.tenantId}', '${VIEWER.userId}', 'VIEWER', 'ACTIVE'),
        ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES
        ('${A.tenantId}', 'USD', '${A.userId}'), ('${B.tenantId}', 'USD', '${B.userId}');
      COMMIT;
    `)
    getDb.mockResolvedValue(db)
  }, 180_000)

  afterAll(() => fx?.close())
  beforeEach(async () => {
    await asPlatform('DELETE FROM budget')
    await asPlatform('UPDATE wallet SET low_balance_threshold_micros = 0')
    currentSession.mockResolvedValue(A)
  })

  it('confirms a successful save to the page instead of "no confirmation receipt returned"', async () => {
    const res = await put(pageBody(50_000, 2_500, true))
    expect(res.status).toBe(200)
    const confirmation = parseBudgetSaveConfirmation({
      status: res.status,
      rawBody: await res.json(),
      submitted: {
        monthlyCapMinor: 50_000n,
        warningRatioPct: 80,
        lowBalanceThresholdMinor: 2_500n,
        hardStopOnCap: true,
        zeroBalanceToastEnabled: true,
        zeroBalanceInboxEnabled: true,
      },
    })
    expect(confirmation).toMatchObject({ confirmed: true, budget: { monthlyCapMinor: 50_000n, lowBalanceThresholdMinor: 2_500n } })
  })

  it('shows the saved low-balance line after a reload, in that workspace only', async () => {
    expect((await put(pageBody(50_000, 2_500, true))).status).toBe(200)
    currentSession.mockResolvedValue(B)
    expect((await put(pageBody(70_000, 900, true))).status).toBe(200)

    expect(await reload(A)).toEqual({ cap: 50_000n, low: 2_500n, hardStop: true })
    expect(await reload(B)).toEqual({ cap: 70_000n, low: 900n, hardStop: true })
  })

  it('stores "do not pause at the cap" and shows it after a reload', async () => {
    expect((await put(pageBody(50_000, 2_500, false))).status).toBe(200)
    expect(await stored(A.tenantId)).toEqual([{ cap: '500000000', freeze: false, low: '25000000' }])
    expect(await reload(A)).toEqual({ cap: 50_000n, low: 2_500n, hardStop: false })
  })

  it('keeps the low-balance line when the cap is saved on /wallet/transfer, which does not send one', async () => {
    expect((await put(pageBody(50_000, 2_500, true))).status).toBe(200)
    const transferPage = { currency: 'USD', monthlyCapMinor: 80_000, warning80Enabled: true, freeze100Enabled: false }
    expect((await put(transferPage)).status).toBe(200)
    expect(await stored(A.tenantId)).toEqual([{ cap: '800000000', freeze: false, low: '25000000' }])
  })

  it('leaves one setting when the same save is sent again, and refuses a viewer', async () => {
    for (let i = 0; i < 3; i++) expect((await put(pageBody(50_000, 2_500, true))).status).toBe(200)
    currentSession.mockResolvedValue(VIEWER)
    const refused = await put(pageBody(1, 1, false))
    expect(refused.status).toBe(403)
    expect(await stored(A.tenantId)).toEqual([{ cap: '500000000', freeze: true, low: '25000000' }])
  })
})
