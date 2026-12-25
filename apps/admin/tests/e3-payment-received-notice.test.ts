// E3-08: money marked as received reaches the merchant (in-app) and the buyer (receipt mail), and one transfer counts once.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session, currentSession: async () => ctx.session }))

import { POST as markOffline } from '@/app/api/payment-requests/[requestId]/mark-offline/route'

const A = { tenantId: '3a000000-0000-4000-8000-000000000001', userId: '3a000000-0000-4000-8000-000000000011' }
const B = { tenantId: '3b000000-0000-4000-8000-000000000001', userId: '3b000000-0000-4000-8000-000000000011' }
const WIRE_A = '3a000000-0000-4000-8000-000000000061'
const LINK_A = '3a000000-0000-4000-8000-000000000062'
const LINK_B = '3b000000-0000-4000-8000-000000000061'
const WIRE_REFERENCE = 'BT-7Q4M9XK2'
const URL_A = 'https://buy.stripe.com/acme-link-1'
const URL_B = 'https://buy.stripe.com/other-link-1'

describe('E3-08 payment received', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const mails: { to: string[]; subject: string; text: string }[] = []
  const providerStatus = 200

  const post = (session: typeof A, requestId: string, bankReference: string, receivedAmountMinor: string) => {
    ctx.session = session
    return markOffline(
      new Request(`http://localhost/api/payment-requests/${requestId}/mark-offline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost' },
        body: JSON.stringify({ bankReference, receivedAmountMinor, note: 'seen on the statement' }),
      }),
      { params: Promise.resolve({ requestId }) },
    )
  }
  const stored = async (requestId: string) =>
    db.asTenant({ ...A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ status: string; accepted: string; notified: number }>(
        `SELECT p.status,
                (SELECT coalesce(sum(c.amount_minor), 0)::text FROM bank_transfer_claim c WHERE c.tenant_id = p.tenant_id AND c.payment_request_id = p.id AND c.status = 'ACCEPTED') AS accepted,
                (SELECT count(*)::int FROM notification n WHERE n.tenant_id = p.tenant_id AND n.event_type = 'payment.succeeded' AND n.payload->>'payment_request_id' = p.id::text) AS notified
           FROM payment_request p WHERE p.id = $1::uuid`,
        [requestId],
      )
      return res.rows[0]
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)

    const quote = (t: typeof A, id: string, token: string, total: number, extraCols = '', extraVals = '') => `
      INSERT INTO quote (id, tenant_id, kind, currency${extraCols}) VALUES ('${id}', '${t.tenantId}', 'PROFORMA', 'USD'${extraVals});
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${t.tenantId}', '${id}', 'Panel light', 1, ${total}, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${t.userId}', valid_until = now() + interval '30 days',
        public_token_hash = sha256(convert_to('${token}', 'UTF8')) WHERE id = '${id}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${t.tenantId}', '${id}', '{"seller":"x"}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;`
    const QUOTE_A = '3a000000-0000-4000-8000-000000000041'
    const QUOTE_B = '3b000000-0000-4000-8000-000000000041'
    const PLAN_A = '3a000000-0000-4000-8000-000000000051'
    const PLAN_B = '3b000000-0000-4000-8000-000000000051'
    const PAYOUT_A = '3a000000-0000-4000-8000-000000000022'
    const PAYLINK_A = '3a000000-0000-4000-8000-000000000023'
    const PAYLINK_B = '3b000000-0000-4000-8000-000000000023'
    const INQUIRY_A = '3a000000-0000-4000-8000-000000000031'

    await tdb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'acme', 'Acme', 'Acme', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'other', 'Other', 'Other', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${A.userId}', 'owner@acme.test', 'Acme owner'), ('${B.userId}', 'owner@other.test', 'Other owner');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING;
      INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_country, message, idempotency_key)
        VALUES ('${INQUIRY_A}', '${A.tenantId}', 'EMAIL', 'Nordic Lumen', 'buyer@nordic.test', 'DE', 'Need 500 panels', 'idem-real-inquiry-0001');
      RESET ROLE;

      SET ROLE app_user;
      SET app.tenant_id = '${A.tenantId}';
      SET app.user_id = '${A.userId}';
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${PAYOUT_A}', '${A.tenantId}', 'Acme', 'Test Bank', 'VN', 'USD', '8899', decode(repeat('b2', 40), 'hex'), sha256('acme-bank'::bytea), '${A.userId}', now(), now());
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAYLINK_A}', '${A.tenantId}', 'URL', 'Acme link', '${URL_A}', '${A.userId}');
      RESET ROLE;
      -- The 24-hour cooling-off of a new bank account is not under test here.
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
        activated_at = now() - interval '1 hour', activated_by = '${A.userId}' WHERE id = '${PAYOUT_A}';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;

      SET ROLE app_user;
      ${quote(A, QUOTE_A, 'tok-acme-quote-0000000001', 150000, ', inquiry_id, payout_account_id', `, '${INQUIRY_A}', '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN_A}', '${A.tenantId}', '${QUOTE_A}', 'USD', 150000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Wire deposit","amount_minor":100000},{"seq":2,"kind":"BALANCE","label":"Link balance","amount_minor":50000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${WIRE_A}', '${A.tenantId}', '${PLAN_A}', '${QUOTE_A}', 1, 'DEPOSIT', 'Wire deposit', 'BANK_TRANSFER', '${PAYOUT_A}', '${WIRE_REFERENCE}', 'USD', 100000, now() + interval '14 days', 'idem-real-wire-000001', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${LINK_A}', '${A.tenantId}', '${PLAN_A}', '${QUOTE_A}', 2, 'BALANCE', 'Link balance', 'PAYMENT_LINK', '${PAYLINK_A}', 'USD', 50000, now() + interval '14 days', 'idem-real-link-000001', '${A.userId}');

      SET app.tenant_id = '${B.tenantId}';
      SET app.user_id = '${B.userId}';
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAYLINK_B}', '${B.tenantId}', 'URL', 'Other link', '${URL_B}', '${B.userId}');
      ${quote(B, QUOTE_B, 'tok-other-quote-000000001', 77700)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN_B}', '${B.tenantId}', '${QUOTE_B}', 'USD', 77700, '[{"seq":1,"kind":"DEPOSIT","label":"Other deposit","amount_minor":77700}]', '${B.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${LINK_B}', '${B.tenantId}', '${PLAN_B}', '${QUOTE_B}', 1, 'DEPOSIT', 'Other deposit', 'PAYMENT_LINK', '${PAYLINK_B}', 'USD', 77700, now() + interval '14 days', 'idem-real-other-00001', '${B.userId}');
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
  }, 120_000)

  beforeEach(() => {
    const fakeValue = 'x'.repeat(8)
    vi.stubEnv('RESEND_API_KEY', fakeValue)
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      if (providerStatus === 200) mails.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ id: 'msg-1' }), { status: providerStatus })
    })
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('tells the merchant and mails the buyer a receipt for a first instalment', async () => {
    expect((await post(A, LINK_A, 'WIRE0001', '20000')).status).toBe(200)
    expect(await stored(LINK_A)).toEqual({ status: 'PENDING', accepted: '20000', notified: 1 })
    expect(mails).toHaveLength(1)
    expect(mails[0]?.to).toEqual(['buyer@nordic.test'])
    expect(mails[0]?.text).toContain('Amount received: USD 200.00')
    expect(mails[0]?.text).toContain('Still due: USD 300.00')
  })

  it('refuses the same bank reference a second time', async () => {
    expect((await post(A, LINK_A, 'wire0001', '20000')).status).toBe(409)
    expect(await stored(LINK_A)).toEqual({ status: 'PENDING', accepted: '20000', notified: 1 })
    expect(mails).toHaveLength(1)
  })

  it('marks the request paid with the second instalment and sends the final receipt', async () => {
    expect((await post(A, LINK_A, 'WIRE0002', '30000')).status).toBe(200)
    expect(await stored(LINK_A)).toEqual({ status: 'SUCCEEDED', accepted: '50000', notified: 2 })
    expect(mails[1]?.text).toContain('Nothing further is due')
  })

  it('records nothing for another workspace', async () => {
    expect((await post(B, WIRE_A, 'WIRE0003', '100')).status).toBe(404)
    expect(mails).toHaveLength(2)
    expect(await stored(WIRE_A)).toEqual({ status: 'PENDING', accepted: '0', notified: 0 })
  })
})
