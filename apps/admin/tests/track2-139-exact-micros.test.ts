import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getWallet } from '../src/app/api/merchant/wallet/route'
import { GET as getUsage } from '../src/app/api/merchant/wallet/usage/route'
import { formatWalletLedgerAmount, normalizeMerchantWalletOverview, normalizeUsageLedgerPage } from '../src/app/wallet/usage-ledger/wallet-live-model'
import { WalletLiveWorkbench } from '../src/app/wallet/usage-ledger/wallet-live-workbench'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => `a5390000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) }
const B = { tenantId: id(2), userId: id(21) }
const STAFF = id(91)
const LIST = id(101)
const ITEM = id(102)
const ORIGIN = 'https://merchant.example.test'

describe('Track 2 #139 exact ledger micros', () => {
  let fx: TestDb
  let db: Db
  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'micros-a', 'Micros A', 'A', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'micros-b', 'Micros B', 'B', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${A.userId}', 'a@micros.example', 'A'), ('${B.userId}', 'b@micros.example', 'B'), ('${STAFF}', 's@micros.example', 'S');
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'PLATFORM_ADMIN');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO price_list (id, version, effective_from) VALUES ('${LIST}', 99, now());
      INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
      VALUES ('${ITEM}', '${LIST}', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5200);
      UPDATE price_list SET status = 'PUBLISHED', published_by = '${STAFF}' WHERE id = '${LIST}';
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES
        ('${A.tenantId}', 'USD', '${A.userId}'), ('${B.tenantId}', 'USD', '${B.userId}');
      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES
        ('${A.tenantId}', 'USD', 1000123, 'Synthetic service credit', '${STAFF}', 'micros-a-credit'),
        ('${B.tenantId}', 'USD', 2000000, 'Synthetic service credit', '${STAFF}', 'micros-b-credit');
      COMMIT;
    `)
    // One existing settled synthetic charge, not a payment or a provider call.
    await db.asTenant({ ...A, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO usage_charge (tenant_id,currency,idempotency_key,charge_kind,task_key,price_list_id,price_item_id,
                                   quantity,cost_micros,markup_bps,price_micros,amount_micros)
         VALUES ($1,'USD','micros-a-charge','THIRD_PARTY','social.publish',$2,$3,1,4000,3000,5200,5200)`,
        [A.tenantId, LIST, ITEM],
      ),
    )
    getDb.mockResolvedValue(db)
  }, 180_000)
  afterAll(() => fx?.close())

  it('retains 5200 micros and the exact 994923 micros balance over repeated reads and UI; B sees no A charge', async () => {
    currentSession.mockResolvedValue(A)
    const read = async () => {
      const [wr, ur] = await Promise.all([
        getWallet(new Request(ORIGIN + '/api/merchant/wallet')),
        getUsage(new Request(ORIGIN + '/api/merchant/wallet/usage')),
      ])
      expect(wr.status).toBe(200)
      expect(ur.status).toBe(200)
      return { w: await wr.json(), u: await ur.json() }
    }
    const a = await read()
    expect(a.w).toMatchObject({
      currency: 'USD',
      availableBalanceMicros: '994923',
      monthlyUsageMicros: '5200',
      availableBalanceMinor: '99',
      monthlyUsageMinor: '0',
    })
    expect(a.w.adjustments).toMatchObject([{ deltaMicros: '1000123' }])
    expect(a.u.items).toMatchObject([{ deductedMicros: '5200', balanceAfterMicros: '994923', deductedMinor: '0', balanceAfterMinor: '99' }])
    const w = normalizeMerchantWalletOverview(a.w)
    const u = normalizeUsageLedgerPage(a.u)
    expect(w.availableBalanceMicros).toBe(994923n)
    expect(w.monthlyUsageMicros).toBe(5200n)
    expect(u.items[0]?.deductedMicros).toBe(5200n)
    expect(u.items[0]?.balanceAfterMicros).toBe(994923n)
    expect(formatWalletLedgerAmount(u.items[0]?.balanceAfterMicros, u.items[0]?.balanceAfterMinor, 'en', 'USD')).toBe('USD 0.994923')
    const html = renderToStaticMarkup(h(WalletLiveWorkbench, { locale: 'en', autoFetch: false, initialWallet: a.w, initialUsagePage: a.u }))
    expect(html).toContain('USD 0.0052')
    expect(html).toContain('USD 0.994923')
    expect(html).toContain('USD 1.000123')
    const row = await db.asTenant({ ...A, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ debit: string; balance: string }>(
        "SELECT (-amount_micros)::text AS debit,balance_after_micros::text AS balance FROM wallet_ledger WHERE tenant_id=$1 AND kind='USAGE'",
        [A.tenantId],
      ),
    )
    expect(row.rows).toEqual([{ debit: '5200', balance: '994923' }])
    expect(await read()).toEqual(a)
    currentSession.mockResolvedValue(B)
    const b = await read()
    expect(b.w.availableBalanceMicros).toBe('2000000')
    expect(b.u.items).toEqual([])
  })

  it('does not confuse a positive sub-cent balance with zero and preserves legacy minor-only amount formatting', () => {
    const w = normalizeMerchantWalletOverview({ connected: true, currency: 'USD', availableBalanceMinor: '0', availableBalanceMicros: '5200' })
    expect(w.isZeroBalance).toBe(false)
    expect(formatWalletLedgerAmount(w.availableBalanceMicros, w.availableBalanceMinor, 'en', 'USD')).toBe('USD 0.0052')
    expect(formatWalletLedgerAmount(null, 123n, 'en', 'USD')).toBe('USD 1.23')
    expect(formatWalletLedgerAmount(1n, 0n, 'en', 'VND')).toBe('VND 0.000001')
  })
})
