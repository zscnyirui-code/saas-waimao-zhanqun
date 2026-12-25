// /wallet/refund-invoice-sample lists what the workspace has sent (refund, dispute, invoice) with the current status.
// Real route handlers and migrations on PGlite; only the session is chosen by the test.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

import { POST as requestInvoice } from '@/app/api/wallet/invoices/route'
import { GET, POST as requestRefund } from '@/app/api/wallet/refunds/route'
import { POST as disputeUsage } from '@/app/api/wallet/usage/[usageId]/disputes/route'

const ORIGIN = 'https://admin.zhanqun.test'
const uid = (n: number) => `a5190000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const EDITOR = { tenantId: uid(1), userId: uid(12) }
const B = { tenantId: uid(2), userId: uid(21) }
const CHARGE = uid(301)

describe('the workspace sees its own wallet requests and their status', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    await tdb.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'own-a', 'Own A', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'own-b', 'Own B', '乙', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'a@own.test', 'A'), ('${EDITOR.userId}', 'e@own.test', 'E'), ('${B.userId}', 'b@own.test', 'B');
      INSERT INTO staff_account (user_id, role) VALUES ('${A.userId}', 'PLATFORM_ADMIN');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${A.tenantId}', '${EDITOR.userId}', 'EDITOR', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO price_list (id, version, effective_from) VALUES ('${uid(101)}', 97, now());
      INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
      VALUES ('${uid(102)}', '${uid(101)}', 3000, 'THIRD_PARTY', 'aggregator_post_own', 'COUNT', 'AGGREGATOR_POST', 4000, 5200);
      UPDATE price_list SET status = 'PUBLISHED', published_by = '${A.userId}' WHERE id = '${uid(101)}';
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('${A.tenantId}', 'USD', '${A.userId}'), ('${B.tenantId}', 'USD', '${B.userId}');
      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, slip_storage_key, created_by)
      VALUES ('${uid(201)}', '${A.tenantId}', 'USD', 'MANUAL', 10000, 'wallets/a/slip.pdf', '${A.userId}');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'OWN-A', credited_by = '${A.userId}' WHERE id = '${uid(201)}';
      COMMIT;
    `)
    const db = createEntryDb(tdb.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    await db.asTenant({ ...A, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO usage_charge (id, tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, user_id,
           price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros)
         VALUES ('${CHARGE}', '${A.tenantId}', 'USD', 'usage-own-requests-0001', 'THIRD_PARTY', 'social.post', 'SOCIAL', '${A.userId}',
           '${uid(101)}', '${uid(102)}', 1, 400000, 3000, 520000, 520000)`,
      ),
    )
  }, 180_000)

  afterAll(async () => {
    await tdb.close()
  })

  const post = (path: string, body: unknown) =>
    new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) })
  const list = async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    return ((await res.json()) as { requests: Array<{ number: string; kind: string; status: string; amountDisplay: string | null }> }).requests
  }
  const staff = async (sql: string) => {
    await tdb.admin.exec(`BEGIN; SET LOCAL ROLE app_platform; ${sql}; COMMIT;`)
  }

  it('lists each request under the receipt number, shows a status set by staff, and only to its own workspace', async () => {
    currentSession.mockResolvedValue(A)
    const dispute = (await (
      await disputeUsage(post(`/api/wallet/usage/${CHARGE}/disputes`, { reason: 'This post was never sent out' }), {
        params: Promise.resolve({ usageId: CHARGE }),
      })
    ).json()) as { ticketNo: string }
    const invoice = (await (
      await requestInvoice(post('/api/wallet/invoices', { taxId: 'C25845632000', invoiceTitle: 'Own A', amountRangeNote: 'December charges' }))
    ).json()) as { registrationNo: string }
    const refund = (await (await requestRefund(post('/api/wallet/refunds', { note: 'Closing' }))).json()) as { applicationNo: string }

    const first = await list()
    expect(first.map((r) => [r.number, r.kind, r.status])).toEqual([
      [refund.applicationNo, 'REFUND', 'REQUESTED'],
      [invoice.registrationNo, 'INVOICE', 'OPEN'],
      [dispute.ticketNo, 'DISPUTE', 'OPEN'],
    ])
    expect(first[2]?.amountDisplay).toBe('USD 0.52')

    await staff(
      `UPDATE refund_request SET status = 'REJECTED', decision_note = 'Pending usage', decided_at = now(), decided_by = '${A.userId}' WHERE tenant_id = '${A.tenantId}'`,
    )
    await staff(`UPDATE ticket SET status = 'WAITING_CUSTOMER' WHERE tenant_id = '${A.tenantId}' AND category = 'BILLING_DISPUTE'`)
    expect((await list()).map((r) => r.status)).toEqual(['REJECTED', 'OPEN', 'WAITING_CUSTOMER'])

    currentSession.mockResolvedValue(B)
    expect(await list()).toEqual([])

    currentSession.mockResolvedValue(EDITOR)
    expect((await GET()).status).toBe(403)
  })
})
