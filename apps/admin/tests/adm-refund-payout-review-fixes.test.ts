// Ledger #73 ADMIN:/payments/refund-payout, review follow-ups: one bank transfer is never counted twice, a part payment is shown as
// one, and sandbox payments disappear once the workspace is live. Real handlers, migrations and `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as reconcileRoute } from '@/app/api/payments/bank-slips/[id]/reconcile/route'
import { GET as overviewRoute } from '@/app/api/payments/refund-payout/overview/route'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `7c000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const SHOP = id(1)
const LIVE = id(2)
const OWNER = id(11)
const LIVE_OWNER = id(12)
const CONNECTION = id(21)
const SANDBOX_PAYMENT = id(901)
const LIVE_PAYMENT = id(902)

/** A sent quote with one plan; amounts are its milestones */
const quoteSql = (tenant: string, owner: string, n: number, amounts: readonly number[], account?: string) => `
  INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id)
    VALUES ('${id(n)}', '${tenant}', 'PROFORMA', 'USD', ${account ? `'${account}'` : 'NULL'});
  INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
    VALUES ('${tenant}', '${id(n)}', 'Panel', 1, ${amounts.reduce((a, b) => a + b, 0)}, 'MANUAL');
  UPDATE quote SET status = 'SENT', approved_by = '${owner}', valid_until = now() + interval '30 days',
    public_token_hash = sha256(convert_to('review-fixes-${n}', 'UTF8')) WHERE id = '${id(n)}';
  INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${tenant}', '${id(n)}', '{"seller":"x"}');
  SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
  SET CONSTRAINTS quote_issued_has_version DEFERRED;
  INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
    VALUES ('${id(n + 1)}', '${tenant}', '${id(n)}', 'USD', ${amounts.reduce((a, b) => a + b, 0)},
      '${JSON.stringify(amounts.map((amount_minor, i) => ({ seq: i + 1, kind: 'CUSTOM', label: `Part ${i + 1}`, amount_minor })))}', '${owner}');`

const cardSql = (request: string, seq: number) => `
  INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
      currency, amount_minor, expires_at, idempotency_key, created_by)
    VALUES ('${request}', '${LIVE}', '${id(801)}', '${id(800)}', ${seq}, 'CUSTOM', 'x', 'PSP', '${CONNECTION}', 'AIRWALLEX',
      'USD', 1, now() + interval '14 days', 'idem-review-card-0000${seq}', '${LIVE_OWNER}');
  RESET ROLE;
  SET ROLE app_platform;
  UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${request}';
  RESET ROLE;`

describe('#73 bank slips and live mode, review follow-ups', () => {
  let tdb: TestDb

  const stored = async <T extends object>(sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  /** A 1,000.00 bank transfer request with one buyer slip per entry; returns the slip ids */
  const request = async (n: number, slips: readonly { amount: number; reference: string }[]) => {
    await tdb.admin.exec(`
      SET ROLE app_user;
      SET app.tenant_id = '${SHOP}';
      SET app.user_id = '${OWNER}';
      ${quoteSql(SHOP, OWNER, n, [100000], id(22))}
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id,
          transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${id(n + 2)}', '${SHOP}', '${id(n + 1)}', '${id(n)}', 1, 'CUSTOM', 'x', 'BANK_TRANSFER', '${id(22)}',
          'WIRE-000${n}', 'USD', 1, now() + interval '14 days', 'idem-review-wire-00${n}', '${OWNER}');
      RESET ROLE;
      SET ROLE app_platform;
      ${slips
        .map(
          (s, i) => `INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, currency, amount_minor, payer_reference,
            slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes)
          VALUES ('${id(n + 10 + i)}', '${SHOP}', '${id(n + 2)}', 'USD', ${s.amount}, '${s.reference}', 'slips/${n}/${i}.pdf',
            repeat('${i}a', 32), 'application/pdf', 2048);`,
        )
        .join('\n')}
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;`)
    return slips.map((_s, i) => id(n + 10 + i))
  }
  const confirm = (slip: string | undefined, serial: string, amount: string, extra: Record<string, unknown> = {}) =>
    reconcileRoute(
      new Request(`${ORIGIN}/api/payments/bank-slips/${slip}/reconcile`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ bankSerialNumber: serial, receivedCurrency: 'USD', receivedMinor: amount, voucherVerified: true, ...extra }),
      }),
      { params: Promise.resolve({ id: slip ?? '' }) },
    )
  const overview = async () => {
    const res = await overviewRoute()
    expect(res.status).toBe(200)
    return (await res.json()) as { livemode: boolean; payments: { id: string }[]; bankSlips: { id: string }[] }
  }
  const state = (n: number) =>
    stored<{ status: string; confirmed: string }>(
      `SELECT p.status, (SELECT coalesce(sum(c.amount_minor), 0)::text FROM bank_transfer_claim c
                          WHERE c.payment_request_id = p.id AND c.status = 'ACCEPTED') AS confirmed
         FROM payment_request p WHERE p.id = $1`,
      [id(n + 2)],
    )

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${SHOP}', 'review-shop', 'Shop', 'Shop', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${LIVE}', 'review-live', 'Live', 'Live', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER}', 'owner@review.test', 'Owner'), ('${LIVE_OWNER}', 'live@review.test', 'Live owner');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${SHOP}', '${OWNER}', 'OWNER', 'ACTIVE'), ('${LIVE}', '${LIVE_OWNER}', 'OWNER', 'ACTIVE');
      RESET ROLE;
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_user;
      SET app.tenant_id = '${SHOP}';
      SET app.user_id = '${OWNER}';
      INSERT INTO payout_account (id, tenant_id, label, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
          status, created_by, created_mfa_at, created_at, cooling_off_until, activated_at)
        VALUES ('${id(22)}', '${SHOP}', 'USD', 'Shop', 'Bank', 'MY', 'USD', '8899', decode(repeat('b2', 40), 'hex'), sha256('bank'::bytea),
          'ACTIVE', '${OWNER}', now(), now() - interval '3 days', now() - interval '2 days', now() - interval '2 days');
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
      RESET app.tenant_id;
      RESET app.user_id;`)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('does not count one bank transfer for two slips', async () => {
    ctx.session = { tenantId: SHOP, userId: OWNER }
    const [first, second] = await request(100, [
      { amount: 50000, reference: 'BUYER-REF-1' },
      { amount: 50000, reference: 'BUYER-REF-2' },
    ])
    expect((await confirm(first, 'SWIFT-ONE-0001', '50000')).status).toBe(200)
    const again = await confirm(second, 'SWIFT-ONE-0001', '50000')
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ code: 'conflict' })
    expect(await state(100)).toEqual([{ status: 'PENDING', confirmed: '50000' }])

    // The refused slip is still open and its own transfer completes the request; an equal second amount has to be confirmed
    expect((await confirm(second, 'SWIFT-TWO-0002', '50000', { confirmDuplicate: true })).status).toBe(200)
    expect(await state(100)).toEqual([{ status: 'SUCCEEDED', confirmed: '100000' }])
  })

  it('confirms two slips that both carry the same reference', async () => {
    ctx.session = { tenantId: SHOP, userId: OWNER }
    const slips = await request(200, [
      { amount: 50000, reference: 'PO-2026-0301' },
      { amount: 50000, reference: 'PO-2026-0301' },
    ])
    // Two real transfers of one amount under one order number: the second one has to be confirmed as such
    expect((await confirm(slips[0], 'PO-2026-0301', '50000')).status).toBe(200)
    expect((await confirm(slips[1], 'PO-2026-0301', '50000', { confirmDuplicate: true })).status).toBe(200)
    expect(await state(200)).toEqual([{ status: 'SUCCEEDED', confirmed: '100000' }])
  })

  it('tells a part payment apart from the amount due', async () => {
    ctx.session = { tenantId: SHOP, userId: OWNER }
    const [slip] = await request(300, [{ amount: 40000, reference: 'PART-REF-1' }])
    expect((await overview()).bankSlips.find((s) => s.id === slip)).toMatchObject({ amountDueMinor: '100000', expectedAmountMinor: '40000' })

    const res = await confirm(slip, 'PART-REF-1', '40000')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ paymentRequest: { status: 'PENDING', remainingMinor: '60000' } })
    expect(await state(300)).toEqual([{ status: 'PENDING', confirmed: '40000' }])
  })

  it('drops sandbox payments once the workspace is live', async () => {
    ctx.session = { tenantId: LIVE, userId: LIVE_OWNER }
    const asOwner = `SET ROLE app_user; SET app.tenant_id = '${LIVE}'; SET app.user_id = '${LIVE_OWNER}';`
    await tdb.admin.exec(`
      ${asOwner}
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
        VALUES ('${CONNECTION}', '${LIVE}', 'AIRWALLEX', 'DIRECT', decode(repeat('a1', 32), 'hex'), 'AW99', '${LIVE_OWNER}');
      RESET ROLE;
      SET ROLE app_platform;
      INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES
        ('${LIVE}', '${CONNECTION}', 'PAYMENTS', 'ACTIVE'), ('${LIVE}', '${CONNECTION}', 'METHOD:CARD', 'ACTIVE');
      RESET ROLE;
      ${asOwner}
      ${quoteSql(LIVE, LIVE_OWNER, 800, [30000, 70000])}
      ${cardSql(SANDBOX_PAYMENT, 1)}
      RESET app.tenant_id;
      RESET app.user_id;`)
    expect((await overview()).payments.map((p) => p.id)).toEqual([SANDBOX_PAYMENT])

    await tdb.admin.exec(`
      ${asOwner}
      UPDATE psp_connection SET mode = 'LIVE' WHERE id = '${CONNECTION}';
      ${cardSql(LIVE_PAYMENT, 2)}
      RESET app.tenant_id;
      RESET app.user_id;`)
    const live = await overview()
    expect(live.livemode).toBe(true)
    expect(live.payments.map((p) => p.id)).toEqual([LIVE_PAYMENT])
  })
})
