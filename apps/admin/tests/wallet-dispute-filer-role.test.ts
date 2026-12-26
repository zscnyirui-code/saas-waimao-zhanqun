// A5-18 with the role matrix (spec 00, 5.2): only owner and finance act on the wallet; admin reads it and sales has no
// access, so neither can file a charge dispute or is offered one.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as dispute } from '../src/app/api/merchant/billing/disputes/route'
import { POST as walletDispute } from '../src/app/api/wallet/disputes/route'
import { GET as refundDispute } from '../src/app/api/wallet/refund-dispute/route'
import { normalizeWalletRefundDisputeSnapshot } from '../src/app/wallet/refund-dispute/wallet-refund-dispute-model'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => `a5180000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OWNER = { tenantId: id(1), userId: id(11) }
const SALES = { tenantId: id(1), userId: id(12) }
const ADMIN = { tenantId: id(1), userId: id(13) }
const FINANCE = { tenantId: id(1), userId: id(14) }
const STAFF = id(91)
const LIST = id(101)
const ITEM = id(102)
const CHARGE = 'abcd0000-0000-4000-8000-000000001234'

const ORIGIN = 'https://merchant.example.test'
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('who may dispute a usage charge', () => {
  let fx: TestDb
  let db: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${OWNER.tenantId}', 'filer-a', 'Filer A', 'A', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER.userId}', 'o@filer.example', 'O'), ('${SALES.userId}', 'sa@filer.example', 'SA'), ('${STAFF}', 's@filer.example', 'S'), ('${ADMIN.userId}', 'ad@filer.example', 'AD'), ('${FINANCE.userId}', 'fi@filer.example', 'FI');
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'PLATFORM_ADMIN');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${OWNER.tenantId}', '${OWNER.userId}', 'OWNER', 'ACTIVE'), ('${OWNER.tenantId}', '${SALES.userId}', 'SALES', 'ACTIVE'),
        ('${OWNER.tenantId}', '${ADMIN.userId}', 'ADMIN', 'ACTIVE'), ('${OWNER.tenantId}', '${FINANCE.userId}', 'FINANCE', 'ACTIVE');
      INSERT INTO price_list (id, version, effective_from) VALUES ('${LIST}', 99, now());
      INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
      VALUES ('${ITEM}', '${LIST}', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 1000000, 1300000);
      UPDATE price_list SET status = 'PUBLISHED', published_by = '${STAFF}' WHERE id = '${LIST}';
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('${OWNER.tenantId}', 'USD', '${OWNER.userId}');
      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES
        ('${OWNER.tenantId}', 'USD', 100000000, 'Service credit', '${STAFF}', 'grant-filer');
      COMMIT;
    `)
    await db.asTenant({ ...OWNER, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO usage_charge (id, tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id,
                                   quantity, cost_micros, markup_bps, price_micros, amount_micros)
         VALUES ($1::uuid, $2, 'USD', $1::uuid::text, 'THIRD_PARTY', 'social.publish', $3, $4, 1, 1000000, 3000, 1300000, 1300000)`,
        [CHARGE, OWNER.tenantId, LIST, ITEM],
      ),
    )
    getDb.mockResolvedValue(db)
  }, 180_000)

  afterAll(() => fx?.close())

  const offered = async () => {
    const res = await refundDispute()
    return normalizeWalletRefundDisputeSnapshot((await res.json()) as object).usageCharges.map((c) => c.canDispute)
  }
  const tickets = async () =>
    (await db.asTenant({ ...OWNER, actor: 'MEMBER', readOnly: true }, (tx) => tx.query('SELECT 1 FROM ticket WHERE tenant_id = $1', [OWNER.tenantId]))).rows
      .length

  it.each([
    ['sales', SALES],
    ['admin', ADMIN],
  ])('refuses %s on both filing routes, stores nothing and offers no dispute button', async (_role, who) => {
    currentSession.mockResolvedValue(who)
    const merchant = await dispute(
      post('/api/merchant/billing/disputes', { usageRef: 'USG-ABCD1234', reasonCode: 'FAILED_TASK_CHARGED', detail: 'no output produced' }),
    )
    expect(merchant.status).toBe(403)
    const general = await walletDispute(
      post('/api/wallet/disputes', {
        chargeRef: 'USG-ABCD1234',
        amountMinor: '130',
        currency: 'USD',
        category: 'FAILED_TASK_CHARGED',
        detail: 'no output produced',
      }),
    )
    expect(general.status).toBe(403)
    // Spec 00, 5.2: an admin reads the wallet and is offered no dispute; sales has no wallet page at all
    if (who === SALES) expect((await refundDispute()).status).toBe(403)
    else expect(await offered()).toEqual([false])
    expect(await tickets()).toBe(0)
  })

  it('offers the button to owner and finance', async () => {
    for (const who of [OWNER, FINANCE]) {
      currentSession.mockResolvedValue(who)
      expect(await offered()).toEqual([true])
    }
  })

  it.each([
    ['owner', OWNER],
    ['finance', FINANCE],
  ])('takes a dispute from %s', async (_role, who) => {
    currentSession.mockResolvedValue(who)
    const before = await tickets()
    const general = await walletDispute(
      post('/api/wallet/disputes', {
        chargeRef: 'USG-ABCD1234',
        amountMinor: '130',
        currency: 'USD',
        category: 'FAILED_TASK_CHARGED',
        detail: 'no output produced',
      }),
    )
    expect(general.status).toBe(201)
    expect(await tickets()).toBe(before + 1)
  })

  it('files through the merchant route for the owner', async () => {
    currentSession.mockResolvedValue(OWNER)
    const filed = await dispute(
      post('/api/merchant/billing/disputes', { usageRef: 'USG-ABCD1234', reasonCode: 'FAILED_TASK_CHARGED', detail: 'no output produced' }),
    )
    expect(filed.status).toBe(201)
  })
})
