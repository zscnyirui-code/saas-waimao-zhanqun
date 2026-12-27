// The routes behind /wallet/usage-ledger, on the real schema as the admin app's own database role.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as dispute } from '../src/app/api/merchant/billing/disputes/route'
import { POST as invoice } from '../src/app/api/merchant/invoices/route'
import { GET as getWallet } from '../src/app/api/merchant/wallet/route'
import { GET as getUsage } from '../src/app/api/merchant/wallet/usage/route'
import { normalizeMerchantWalletOverview, normalizeUsageLedgerPage } from '../src/app/wallet/usage-ledger/wallet-live-model'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => `a5190000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) }
const VIEWER = { tenantId: id(1), userId: id(12) }
const B = { tenantId: id(2), userId: id(21) }
const NEW = { tenantId: id(3), userId: id(31) }
const STAFF = id(91)
const LIST = id(101)
const ITEM = id(102)
const HOLD_SETTLED = id(201)
const HOLD_OPEN = id(202)

const ORIGIN = 'https://merchant.example.test'
const wallet = async () => (await getWallet(new Request(`${ORIGIN}/api/merchant/wallet`))).json()
const usage = async (query = '') => normalizeUsageLedgerPage(await (await getUsage(new Request(`${ORIGIN}/api/merchant/wallet/usage${query}`))).json())
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('usage ledger page data', () => {
  let fx: TestDb
  let db: Db

  const charge = (who: typeof A, n: number, task: string, hold: string | null = null) =>
    db.asTenant({ ...who, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO usage_charge (id, tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id,
                                   quantity, cost_micros, markup_bps, price_micros, amount_micros, hold_id)
         VALUES ($1::uuid, $2, 'USD', $1::uuid::text, 'THIRD_PARTY', $3, $4, $5, 1, 1000000, 3000, 1300000, 1300000, $6)`,
        [`${String(n).padStart(4, '0')}0000-0000-4000-8000-00000000${String(n).padStart(4, '0')}`, who.tenantId, task, LIST, ITEM, hold],
      ),
    )

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'usage-a', 'Usage A', 'A', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'usage-b', 'Usage B', 'B', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${NEW.tenantId}', 'usage-new', 'Usage New', 'N', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${A.userId}', 'a@usage.example', 'A'), ('${VIEWER.userId}', 'v@usage.example', 'V'), ('${B.userId}', 'b@usage.example', 'B'),
        ('${NEW.userId}', 'n@usage.example', 'N'), ('${STAFF}', 's@usage.example', 'S');
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'PLATFORM_ADMIN');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${A.tenantId}', '${VIEWER.userId}', 'VIEWER', 'ACTIVE'),
        ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE'), ('${NEW.tenantId}', '${NEW.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO price_list (id, version, effective_from) VALUES ('${LIST}', 99, now());
      INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
      VALUES ('${ITEM}', '${LIST}', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 1000000, 1300000);
      UPDATE price_list SET status = 'PUBLISHED', published_by = '${STAFF}' WHERE id = '${LIST}';
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('${A.tenantId}', 'USD', '${A.userId}'), ('${B.tenantId}', 'USD', '${B.userId}');
      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES
        ('${A.tenantId}', 'USD', 100000000, 'Service credit', '${STAFF}', 'grant-a'),
        ('${B.tenantId}', 'USD', 50000000, 'Service credit', '${STAFF}', 'grant-b');
      INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('${A.tenantId}', 'USD', 'TOTAL', 'MONTHLY', 20000000);
      COMMIT;
    `)
    await db.asTenant({ ...A, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO hold (id, tenant_id, currency, amount_micros, idempotency_key, task_key)
         VALUES ($1, $3, 'USD', 5000000, 'h1', 'inquiry.summarize'), ($2, $3, 'USD', 5000000, 'h2', 'inquiry.summarize')`,
        [HOLD_SETTLED, HOLD_OPEN, A.tenantId],
      ),
    )
    await charge(A, 1, 'social.publish')
    await charge(A, 2, 'inquiry.summarize', HOLD_SETTLED)
    await charge(A, 3, 'inquiry.draft', HOLD_OPEN)
    await charge(B, 4, 'site.other')
    await db.asTenant({ ...A, actor: 'MEMBER' }, (tx) =>
      tx.query("UPDATE hold SET status = 'SETTLED' WHERE tenant_id = $1 AND id = $2", [A.tenantId, HOLD_SETTLED]),
    )
  }, 180_000)

  afterAll(() => fx?.close())
  beforeEach(() => {
    currentSession.mockReset().mockResolvedValue(A)
    getDb.mockReset().mockResolvedValue(db)
  })

  it('shows the balance, spend and deducted charges of the signed-in workspace only', async () => {
    const own = normalizeMerchantWalletOverview(await wallet())
    // 100.00 credit, two charges of 1.30 deducted, 5.00 still held
    expect(own).toMatchObject({ connected: true, canWrite: true, currency: 'USD', availableBalanceMinor: 9240n, monthlyUsageMinor: 260n })
    expect(own.monthlyBudgetCapMinor).toBe(2000n)
    expect(own.adjustments).toMatchObject([{ direction: 'CREDIT', deltaMinor: 10000n, reason: 'Service credit' }])

    const page = await usage()
    expect(page.totalItems).toBe(2)
    expect(page.items.map((i) => [i.summary, i.deductedMinor, i.balanceAfterMinor, i.unitPriceLabel])).toEqual([
      ['inquiry.summarize', 130n, 9740n, 'USD 1.30 × 1'],
      ['social.publish', 130n, 9870n, 'USD 1.30 × 1'],
    ])

    currentSession.mockResolvedValue(B)
    expect(normalizeMerchantWalletOverview(await wallet()).availableBalanceMinor).toBe(4870n)
    expect((await usage()).items.map((i) => i.summary)).toEqual(['site.other'])
  })

  it('pages through the charges and refuses bad page numbers', async () => {
    const second = await usage('?page=2&pageSize=1')
    expect(second).toMatchObject({ page: 2, totalPages: 2, hasPrevPage: true, hasNextPage: false })
    expect(second.items.map((i) => i.summary)).toEqual(['social.publish'])
    expect((await getUsage(new Request(`${ORIGIN}/api/merchant/wallet/usage?page=0`))).status).toBe(400)
  })

  it('shows a zero balance for a workspace without a wallet, and needs a session', async () => {
    currentSession.mockResolvedValue(NEW)
    expect(normalizeMerchantWalletOverview(await wallet())).toMatchObject({ connected: true, availableBalanceMinor: 0n })
    expect((await usage()).items).toEqual([])
    currentSession.mockResolvedValue(null)
    expect((await getWallet(new Request(`${ORIGIN}/api/merchant/wallet`))).status).toBe(401)
    expect((await getUsage(new Request(`${ORIGIN}/api/merchant/wallet/usage`))).status).toBe(401)
  })

  it('files a dispute for an own charge, and none for another workspace or a read-only member', async () => {
    const send = (usageRef: string) => dispute(post('/api/merchant/billing/disputes', { usageRef, reasonCode: 'FAILED_TASK_CHARGED', detail: '任务没有产出' }))
    const target = (await usage()).items.find((i) => i.summary === 'social.publish')
    const ref = target?.shortId ?? ''

    currentSession.mockResolvedValue(VIEWER)
    // Spec 00 "钱包、充值与预算": a read-only member sees nothing, not even the balance or the usage rows
    for (const [get, path] of [
      [getWallet, '/api/merchant/wallet'],
      [getUsage, '/api/merchant/wallet/usage'],
    ] as const) {
      const refused = await get(new Request(`${ORIGIN}${path}`))
      expect(refused.status).toBe(403)
      expect(await refused.text()).not.toMatch(/Micros|Minor|balance|items/i)
    }
    expect((await send(ref)).status).toBe(403)
    currentSession.mockResolvedValue(B)
    expect((await send(ref)).status).toBe(404)

    currentSession.mockResolvedValue(A)
    const filed = await send(ref)
    expect(filed.status).toBe(201)
    expect(((await filed.json()) as { ticketId: string }).ticketId).toMatch(/^TCK-/)
    expect((await usage()).items.map((i) => i.status)).toEqual(['SETTLED', 'DISPUTED'])
  })

  it('pages back to adjustment entries older than the newest 50, for the own workspace only', async () => {
    await fx.admin.exec(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
      SELECT '${A.tenantId}', 'USD', 10000, 'Later credit ' || n, '${STAFF}', 'grant-later-' || n FROM generate_series(1, 50) n;
      COMMIT;`)
    const read = async (query = '') => normalizeMerchantWalletOverview(await (await getWallet(new Request(`${ORIGIN}/api/merchant/wallet${query}`))).json())

    const first = await read()
    expect(first).toMatchObject({ adjustmentsPage: 1, adjustmentsTotalPages: 2 })
    expect(first.adjustments).toHaveLength(50)
    expect(first.adjustments.map((a) => a.reason)).not.toContain('Service credit')

    const older = await read('?adjustmentsPage=2')
    expect(older).toMatchObject({ adjustmentsPage: 2, adjustmentsTotalPages: 2 })
    expect(older.adjustments.map((a) => [a.reason, a.deltaMinor])).toEqual([['Service credit', 10000n]])

    // Spec 00 "钱包、充值与预算": a read-only member has no wallet, older pages included
    currentSession.mockResolvedValue(VIEWER)
    expect((await getWallet(new Request(`${ORIGIN}/api/merchant/wallet?adjustmentsPage=2`))).status).toBe(403)
    currentSession.mockResolvedValue(B)
    expect((await read('?adjustmentsPage=2')).adjustments).toEqual([])
    expect((await read()).adjustments.map((a) => a.deltaMinor)).toEqual([5000n])

    for (const query of ['?adjustmentsPage=0', `?tenantId=${A.tenantId}`]) {
      expect((await getWallet(new Request(`${ORIGIN}/api/merchant/wallet${query}`))).status).toBe(400)
    }
  })

  it('files an invoice request with the amount and recipient', async () => {
    const res = await invoice(
      post('/api/merchant/invoices', {
        invoiceTitle: 'Usage A',
        taxId: '91310000MA1K35XX8A',
        amountMinor: '205',
        currency: 'USD',
        recipientEmail: 'books@usage.example',
      }),
    )
    expect(res.status).toBe(201)
    const ticket = await db.asTenant({ ...A, actor: 'MEMBER' }, (tx) =>
      tx.query<{ note: string }>("SELECT context->>'amountRangeNote' AS note FROM ticket WHERE tenant_id = $1 AND category = 'PAYMENT'", [A.tenantId]),
    )
    expect(ticket.rows).toEqual([{ note: 'Amount: USD 2.05; send to: books@usage.example' }])
  })
})
