// The budget page shows the published price list versions, and the refund page shows the grants behind the non-refundable amount.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as loadBudgetPage } from '../src/app/api/wallet/budget-invoice/route'
import { GET as loadRefundPage } from '../src/app/api/wallet/refunds/route'
import { parseWalletBudgetInvoiceApiResponse } from '../src/app/wallet/budget-invoice/wallet-budget-invoice-model'
import { normalizeWorkbenchSnapshot } from '../src/app/wallet/refund-invoice-sample/wallet-refund-invoice-model'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))

const uid = (n: number) => `a5190000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B] = [uid(1), uid(2)]
const [OWNER_A, VIEWER_A, ADMIN_A, OWNER_B, STRANGER, STAFF] = [uid(11), uid(12), uid(13), uid(21), uid(31), uid(91)]

describe('wallet rate schedules and non-refundable grants', () => {
  let fx: TestDb
  let adminDb: Db

  const publish = async (n: number, version: number, from: string, price: number, note: string, publishIt = true) => {
    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO price_list (id, version, effective_from, change_note) VALUES ('${uid(n)}', ${version}, ${from}, '${note}');
      INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
      VALUES ('${uid(n)}', 3000, 'THIRD_PARTY', 'sms:my', 'COUNT', 'SMS', ${price}, ${Math.ceil(price * 1.3)});
      ${publishIt ? `UPDATE price_list SET status = 'PUBLISHED', published_by = '${STAFF}' WHERE id = '${uid(n)}';` : ''}
      COMMIT;
    `)
  }

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'rates-alpha', 'Rates Alpha Sdn. Bhd.', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'rates-bravo', 'Rates Bravo Ltd.', '乙', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER_A}', 'owner.a@rates.example', 'A'), ('${VIEWER_A}', 'viewer.a@rates.example', 'V'),
        ('${OWNER_B}', 'owner.b@rates.example', 'B'), ('${STRANGER}', 'stranger@rates.example', 'S'),
        ('${STAFF}', 'staff@platform.example', 'Staff'), ('${ADMIN_A}', 'admin.a@rates.example', 'Ad');
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'PLATFORM_ADMIN');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_A}', '${OWNER_A}', 'OWNER', 'ACTIVE'), ('${TENANT_A}', '${VIEWER_A}', 'VIEWER', 'ACTIVE'), ('${TENANT_A}', '${ADMIN_A}', 'ADMIN', 'ACTIVE'),
        ('${TENANT_B}', '${OWNER_B}', 'OWNER', 'ACTIVE');
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('${TENANT_A}', 'USD', '${OWNER_A}'), ('${TENANT_B}', 'USD', '${OWNER_B}');
      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES
        ('${TENANT_A}', 'USD', 15000000, 'Outage compensation', '${STAFF}', 'grant-rates-a-1'),
        ('${TENANT_A}', 'USD', 5000000, 'Launch goodwill', '${STAFF}', 'grant-rates-a-2'),
        ('${TENANT_B}', 'USD', 7000000, 'Bravo only', '${STAFF}', 'grant-rates-b-1');
      COMMIT;
    `)
    await publish(101, 1, 'now()', 1000, 'First list')
    await publish(102, 2, 'now()', 800, 'Cheaper SMS')
    await publish(103, 3, "now() + interval '40 days'", 900, 'SMS rises')
    await publish(104, 4, "now() + interval '90 days'", 2000, 'Draft only', false)
    getDb.mockResolvedValue(adminDb)
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  const as = (tenantId: string, userId: string) => currentSession.mockResolvedValue({ tenantId, userId })
  const budget = async () => {
    const res = await loadBudgetPage()
    expect(res.status).toBe(200)
    const parsed = parseWalletBudgetInvoiceApiResponse(await res.json())
    if (!parsed) throw new Error('unreadable budget page response')
    return parsed
  }

  it('lists published versions as current, upcoming and past, without drafts', async () => {
    for (const [tenant, user] of [
      [TENANT_A, OWNER_A],
      [TENANT_A, ADMIN_A],
      [TENANT_B, OWNER_B],
    ] as const) {
      as(tenant, user)
      const versions = (await budget()).rateVersions
      expect(versions.map((v) => [v.version, v.status, v.items[0]?.unitPriceMicros, v.items[0]?.changeKind])).toEqual([
        ['v2', 'active', 1040n, 'decrease_immediate'],
        ['v3', 'upcoming', 1170n, 'increase_30d_notice'],
        ['v1', 'past', 1300n, 'unchanged'],
      ])
      expect(versions[0]?.items[0]).toMatchObject({ currency: 'USD', titleEn: 'SMS message (MY)' })
    }
    // Spec 00, 5.2: a viewer has no wallet at all, like a stranger
    for (const user of [VIEWER_A, STRANGER]) {
      as(TENANT_A, user)
      expect((await loadBudgetPage()).status).toBe(403)
    }
  })

  it('shows the grants that make up the non-refundable amount, for this workspace only', async () => {
    const load = async () => normalizeWorkbenchSnapshot(await (await loadRefundPage()).json()).refundQuote
    as(TENANT_A, OWNER_A)
    const a = await load()
    expect(a?.nonRefundableGrantDisplay).toBe('USD 20.00')
    expect(a?.nonRefundableItems.map((g) => [g.label, g.amountDisplay]).sort()).toEqual([
      ['Launch goodwill', 'USD 5.00'],
      ['Outage compensation', 'USD 15.00'],
    ])
    expect(a?.nonRefundableItems[0]?.reason).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    as(TENANT_B, OWNER_B)
    expect((await load())?.nonRefundableItems.map((g) => g.label)).toEqual(['Bravo only'])
    as(TENANT_A, STRANGER)
    expect((await loadRefundPage()).status).toBe(403)
  })
})
