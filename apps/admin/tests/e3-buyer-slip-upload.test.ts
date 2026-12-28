import { createHash } from 'node:crypto'
import { type AddressInfo, createServer } from 'node:net'
// E3-09: the buyer uploads the bank slip itself; the seller is told, reads it as a download, and typed money above what
// is due is only recorded after a confirmation.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), webhook: vi.fn() }))
vi.mock('@/server/tenant-webhooks', () => ({ fireAndForgetTenantWebhookEvent: ctx.webhook }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session, currentSession: async () => ctx.session }))

import { POST as ledgerMatch } from '@/app/api/merchant/ledger/matches/route'
import { GET as inbox } from '@/app/api/notifications/route'
import { GET as download } from '@/app/api/payment-requests/[requestId]/bank-slips/[slipId]/file/route'
import { PATCH as review } from '@/app/api/payment-requests/[requestId]/bank-slips/[slipId]/route'
import { POST as recordSlip } from '@/app/api/payment-requests/[requestId]/bank-slips/route'
import { POST as markOffline } from '@/app/api/payment-requests/[requestId]/mark-offline/route'
import { POST as deskReconcile } from '@/app/api/payments/bank-slips/[id]/reconcile/route'
import { handleWireSlipUpload } from '../../storefront-worker/src/wire-slip-upload.ts'

const A = { tenantId: '3a000000-0000-4000-8000-000000000001', userId: '3a000000-0000-4000-8000-000000000011' }
const B = { tenantId: '3b000000-0000-4000-8000-000000000001', userId: '3b000000-0000-4000-8000-000000000011' }
const WIRE_A = '3a000000-0000-4000-8000-000000000061'
const LINK_A = '3a000000-0000-4000-8000-000000000062'
const WIRE_C = '3a000000-0000-4000-8000-000000000063'
const TOKEN_C = 'tok-acme-quote-0000000002'
const WIRE_D = '3a000000-0000-4000-8000-000000000064'
const TOKEN_D = 'tok-acme-quote-0000000003'
const DESK = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ id: `3a000000-0000-4000-8000-00000000007${i}`, token: `tok-acme-quote-000000000${4 + i}` }))
const LINK_B = '3b000000-0000-4000-8000-000000000061'
const WIRE_REFERENCE = 'BT-7Q4M9XK2'
const URL_A = 'https://buy.stripe.com/acme-link-1'
const URL_B = 'https://buy.stripe.com/other-link-1'

const FINANCE = '3a000000-0000-4000-8000-000000000012'
const AUTHOR = '3a000000-0000-4000-8000-000000000013'
const OTHER_SALES = '3a000000-0000-4000-8000-000000000014'
const TOKEN_A = 'tok-acme-quote-0000000001'
const TOKEN_B = 'tok-other-quote-000000001'
const png = (seed: number, size = 64) => {
  const bytes = new Uint8Array(size)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed])
  return bytes
}

describe('E3-09 buyer bank slip upload', () => {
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
        ('${A.userId}', 'owner@acme.test', 'Acme owner'), ('${FINANCE}', 'fin@acme.test', 'Finance'), ('${AUTHOR}', 'author@acme.test', 'Author'), ('${OTHER_SALES}', 'sales@acme.test', 'Sales'), ('${B.userId}', 'owner@other.test', 'Other owner');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${A.tenantId}', '${FINANCE}', 'FINANCE', 'ACTIVE'), ('${A.tenantId}', '${AUTHOR}', 'SALES', 'ACTIVE'), ('${A.tenantId}', '${OTHER_SALES}', 'SALES', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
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

      ${quote(A, '3a000000-0000-4000-8000-000000000043', TOKEN_C, 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000053', '${A.tenantId}', '3a000000-0000-4000-8000-000000000043', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Second wire","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${WIRE_C}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000053', '3a000000-0000-4000-8000-000000000043', 1, 'DEPOSIT', 'Second wire', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-3N8P2QW7', 'USD', 100000, now() + interval '14 days', 'idem-real-wire-000003', '${A.userId}');

      ${quote(A, '3a000000-0000-4000-8000-000000000044', TOKEN_D, 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000054', '${A.tenantId}', '3a000000-0000-4000-8000-000000000044', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Third wire","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${WIRE_D}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000054', '3a000000-0000-4000-8000-000000000044', 1, 'DEPOSIT', 'Third wire', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-9R4M6TX3', 'USD', 100000, now() + interval '14 days', 'idem-real-wire-000004', '${A.userId}');

      ${quote(A, '3a000000-0000-4000-8000-000000000045', 'tok-acme-quote-0000000004', 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000055', '${A.tenantId}', '3a000000-0000-4000-8000-000000000045', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Desk wire 0","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${DESK[0]?.id}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000055', '3a000000-0000-4000-8000-000000000045', 1, 'DEPOSIT', 'Desk wire 0', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-DESK0000X', 'USD', 100000, now() + interval '14 days', 'idem-real-desk-000000', '${A.userId}');
      ${quote(A, '3a000000-0000-4000-8000-000000000046', 'tok-acme-quote-0000000005', 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000056', '${A.tenantId}', '3a000000-0000-4000-8000-000000000046', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Desk wire 1","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${DESK[1]?.id}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000056', '3a000000-0000-4000-8000-000000000046', 1, 'DEPOSIT', 'Desk wire 1', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-DESK0001X', 'USD', 100000, now() + interval '14 days', 'idem-real-desk-000001', '${A.userId}');
      ${quote(A, '3a000000-0000-4000-8000-000000000047', 'tok-acme-quote-0000000006', 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000057', '${A.tenantId}', '3a000000-0000-4000-8000-000000000047', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Desk wire 2","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${DESK[2]?.id}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000057', '3a000000-0000-4000-8000-000000000047', 1, 'DEPOSIT', 'Desk wire 2', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-DESK0002X', 'USD', 100000, now() + interval '14 days', 'idem-real-desk-000002', '${A.userId}');
      ${quote(A, '3a000000-0000-4000-8000-000000000048', 'tok-acme-quote-0000000007', 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000058', '${A.tenantId}', '3a000000-0000-4000-8000-000000000048', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Desk wire 3","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${DESK[3]?.id}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000058', '3a000000-0000-4000-8000-000000000048', 1, 'DEPOSIT', 'Desk wire 3', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-DESK0003X', 'USD', 100000, now() + interval '14 days', 'idem-real-desk-000003', '${A.userId}');
      ${quote(A, '3a000000-0000-4000-8000-000000000084', 'tok-acme-quote-0000000008', 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000094', '${A.tenantId}', '3a000000-0000-4000-8000-000000000084', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Desk wire 4","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${DESK[4]?.id}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000094', '3a000000-0000-4000-8000-000000000084', 1, 'DEPOSIT', 'Desk wire 4', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-DESK0004X', 'USD', 100000, now() + interval '14 days', 'idem-real-desk-000004', '${A.userId}');
      ${quote(A, '3a000000-0000-4000-8000-000000000085', 'tok-acme-quote-0000000009', 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000095', '${A.tenantId}', '3a000000-0000-4000-8000-000000000085', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Desk wire 5","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${DESK[5]?.id}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000095', '3a000000-0000-4000-8000-000000000085', 1, 'DEPOSIT', 'Desk wire 5', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-DESK0005X', 'USD', 100000, now() + interval '14 days', 'idem-real-desk-000005', '${A.userId}');
      ${quote(A, '3a000000-0000-4000-8000-000000000086', 'tok-acme-quote-00000000010', 100000, ', payout_account_id', `, '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('3a000000-0000-4000-8000-000000000096', '${A.tenantId}', '3a000000-0000-4000-8000-000000000086', 'USD', 100000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Desk wire 6","amount_minor":100000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${DESK[6]?.id}', '${A.tenantId}', '3a000000-0000-4000-8000-000000000096', '3a000000-0000-4000-8000-000000000086', 1, 'DEPOSIT', 'Desk wire 6', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-DESK0006X', 'USD', 100000, now() + interval '14 days', 'idem-real-desk-000006', '${A.userId}');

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
    // The quote was written by a sales member (only that member may name itself, so the seed sets it directly).
    await tdb.admin.exec(`
      ALTER TABLE quote DISABLE TRIGGER USER;
      SET ROLE app_platform;
      UPDATE quote SET created_by = '${AUTHOR}' WHERE id = '${QUOTE_A}';
      RESET ROLE;
      ALTER TABLE quote ENABLE TRIGGER USER;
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

  const edge = () => createEntryDb(tdb.appDriver, 'edge')
  const upload = async (bytes: Uint8Array, over: Record<string, string> = {}, tenantId = A.tenantId) => {
    const form = new FormData()
    const fields = { buyerToken: TOKEN_A, paymentRequestId: WIRE_A, currency: 'USD', amountMinor: '100000', ...over }
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    form.set('slip', new Blob([bytes as BlobPart], { type: 'text/html' }), 'evil.html')
    const res = await handleWireSlipUpload(new Request('https://shop.test/_api/payments/wire-slip/file', { method: 'POST', body: form }), edge(), tenantId)
    return { status: res.status, body: (await res.json()) as { code?: string; accepted?: boolean } }
  }
  const claims = () =>
    db.asTenant({ ...A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ id: string; source: string; slip_mime_type: string; size: string; sha: string }>(
        `SELECT id, source, slip_mime_type, slip_size_bytes::text AS size, btrim(slip_sha256) AS sha FROM bank_transfer_claim
          WHERE payment_request_id = $1::uuid ORDER BY created_at, id`,
        [WIRE_A],
      )
      return res.rows
    })
  const readAdmin = async <T>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })

  it('stores what the buyer sent with type, size and hash from the bytes, and tells owner, finance and author once each', async () => {
    const bytes = png(1, 2048)
    expect((await upload(bytes)).status).toBe(202)
    const [claim] = await claims()
    expect(claim).toMatchObject({ source: 'BUYER', slip_mime_type: 'image/png', size: '2048', sha: createHash('sha256').update(bytes).digest('hex') })
    const rows = await readAdmin<{ user_id: string }>(`SELECT user_id::text FROM notification WHERE event_type = 'payment.slip_uploaded' ORDER BY user_id`)
    expect(rows.map((r) => r.user_id)).toEqual([A.userId, FINANCE, AUTHOR])
    ctx.session = { tenantId: A.tenantId, userId: FINANCE }
    const items = ((await (await inbox()).json()) as { items: { eventType: string; paymentRequestId?: string }[] }).items
    expect(items).toMatchObject([{ eventType: 'payment.slip_uploaded', paymentRequestId: WIRE_A }])
    const [payment] = await readAdmin<{ status: string }>(`SELECT status FROM payment_request WHERE id = '${WIRE_A}'`)
    expect(payment?.status).toBe('PENDING')
  })

  it('refuses another type, a file over 5 MB, a request the token does not see and a request that is not a bank transfer', async () => {
    expect(await upload(new TextEncoder().encode('<script>alert(1)</script>'))).toEqual({ status: 415, body: { code: 'slip_type' } })
    expect(await upload(png(2, 5 * 1024 * 1024 + 1))).toEqual({ status: 413, body: { code: 'slip_too_large' } })
    expect((await upload(png(3), { buyerToken: TOKEN_B })).status).toBe(403)
    expect((await upload(png(3), {}, B.tenantId)).status).toBe(403)
    expect((await upload(png(3), { paymentRequestId: LINK_A })).status).toBe(403)
    expect((await upload(png(3), { currency: 'EUR' })).status).toBe(403)
    expect(await claims()).toHaveLength(1)
  })

  it('keeps one copy of the same file and at most three waiting files, also when they arrive together', async () => {
    expect((await upload(png(1, 2048))).status).toBe(202)
    expect(await claims()).toHaveLength(1)
    const answers = await Promise.all([4, 5, 6, 7].map((seed) => upload(png(seed))))
    expect(answers.map((a) => a.status).sort()).toEqual([202, 202, 409, 409])
    expect(await claims()).toHaveLength(3)
  })

  it('never lets the buyer role read a file back and hides it from another workspace', async () => {
    await expect(edge().asPublic({ tenantId: A.tenantId }, (tx) => tx.query('SELECT content FROM bank_transfer_slip_file'))).rejects.toThrow()
    const other = await db.asTenant(
      { ...B, actor: 'MEMBER', readOnly: true },
      async (tx) => (await tx.query('SELECT claim_id FROM bank_transfer_slip_file')).rows,
    )
    expect(other).toEqual([])
  })

  it('gives the member the file as a download only', async () => {
    const [claim] = await claims()
    const get = (session: typeof A) => {
      ctx.session = session
      return download(new Request('http://localhost/file'), { params: Promise.resolve({ requestId: WIRE_A, slipId: claim?.id ?? '' }) })
    }
    const res = await get(A)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="bank-slip-[0-9a-f]{8}\.png"$/)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png(1, 2048))
    expect((await get(B)).status).toBe(404)

    const clamd = createServer((socket) => socket.once('data', () => socket.end('stream: Test-Signature FOUND\0')))
    await new Promise<void>((resolve) => clamd.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('CLAMD_ADDRESS', `127.0.0.1:${(clamd.address() as AddressInfo).port}`)
    try {
      const infected = await get(A)
      expect(infected.status).toBe(422)
      expect(await infected.json()).toMatchObject({ reason: 'virus_found' })
    } finally {
      vi.unstubAllEnvs()
      clamd.close()
    }
  })

  it('records typed money above what is due only after a confirmation, and tells nobody about a slip the merchant records', async () => {
    const before = (await readAdmin(`SELECT id FROM notification WHERE event_type = 'payment.slip_uploaded'`)).length
    const refused = await post(A, LINK_A, 'OVER0001', '60000')
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ reason: 'over_due' })
    ctx.session = A
    const confirmed = await markOffline(
      new Request(`http://localhost/api/payment-requests/${LINK_A}/mark-offline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost' },
        body: JSON.stringify({ bankReference: 'OVER0001', receivedAmountMinor: '60000', note: 'seen', confirmOverpayment: true }),
      }),
      { params: Promise.resolve({ requestId: LINK_A }) },
    )
    expect(confirmed.status).toBe(200)
    expect(await stored(LINK_A)).toMatchObject({ status: 'SUCCEEDED', accepted: '60000' })
    expect(await readAdmin(`SELECT id FROM notification WHERE event_type = 'payment.slip_uploaded'`)).toHaveLength(before)
  })

  const decide = async (session: typeof A, slipId: string, body: Record<string, unknown>, requestId = WIRE_A) => {
    ctx.session = session
    const res = await review(
      new Request(`http://localhost/api/payment-requests/${requestId}/bank-slips/${slipId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ requestId, slipId }) },
    )
    return { status: res.status, body: (await res.json()) as { reason?: string } }
  }
  const waiting = async () =>
    (
      await readAdmin<{ id: string; amount: string }>(
        `SELECT id, amount_minor::text AS amount FROM bank_transfer_claim WHERE payment_request_id = '${WIRE_A}' AND status = 'SUBMITTED' ORDER BY created_at, id`,
      )
    ).map((row) => row)

  it('lets the merchant reject with a reason and confirm, books a part payment once and keeps others out', async () => {
    const [first] = await waiting()
    const id = first?.id ?? ''
    expect((await decide(B, id, { status: 'ACCEPTED' })).status).toBe(404)
    expect((await decide({ tenantId: A.tenantId, userId: OTHER_SALES }, id, { status: 'ACCEPTED' })).status).toBe(403)
    expect((await decide(A, id, { status: 'REJECTED' })).status).toBe(400)
    expect((await decide(A, id, { status: 'REJECTED', reviewNote: 'not on the statement' })).status).toBe(200)
    expect((await decide(A, id, { status: 'ACCEPTED' })).status).toBe(409)
    expect(await stored(WIRE_A)).toMatchObject({ status: 'PENDING', accepted: '0' })

    expect((await upload(png(8), { amountMinor: '30000' })).status).toBe(202)
    const part = (await waiting()).find((claim) => claim.amount === '30000')?.id ?? ''
    const twice = await Promise.all([decide(A, part, { status: 'ACCEPTED' }), decide(A, part, { status: 'ACCEPTED' })])
    expect(twice.map((answer) => answer.status).sort()).toEqual([200, 409])
    expect(await stored(WIRE_A)).toMatchObject({ status: 'PENDING', accepted: '30000', notified: expect.any(Number) })
    // A part payment is not "payment received" for the merchant's own system.
    expect(ctx.webhook).not.toHaveBeenCalled()
  })

  it('books money on a request that is already paid only when the member says it is extra money', async () => {
    const [second, third] = await waiting()
    expect(await decide(A, second?.id ?? '', { status: 'ACCEPTED' })).toMatchObject({ status: 409, body: { reason: 'over_due' } })
    expect((await decide(A, second?.id ?? '', { status: 'ACCEPTED', confirmOverpayment: true })).status).toBe(200)
    expect(await stored(WIRE_A)).toMatchObject({ status: 'SUCCEEDED', accepted: '130000' })
    expect(ctx.webhook).toHaveBeenCalledTimes(1)
    expect(ctx.webhook.mock.calls[0]?.[0]).toMatchObject({
      eventType: 'payment.received',
      payload: { paymentRequestId: WIRE_A, currency: 'USD', amountMinor: '100000', status: 'SUCCEEDED' },
    })
    const refused = await decide(A, third?.id ?? '', { status: 'ACCEPTED' })
    expect(refused).toMatchObject({ status: 409, body: { reason: 'over_due' } })
    expect(await stored(WIRE_A)).toMatchObject({ accepted: '130000' })
    expect((await decide(A, third?.id ?? '', { status: 'ACCEPTED', confirmOverpayment: true })).status).toBe(200)
    expect(await stored(WIRE_A)).toMatchObject({ status: 'SUCCEEDED', accepted: '230000' })
    expect(ctx.webhook).toHaveBeenCalledTimes(1)
  })

  it('warns before a slip books a transfer that already counted as part payment', async () => {
    expect((await post(A, WIRE_C, 'SERIAL-1', '40000')).status).toBe(200)
    // Only the events of the slip reviews below are under test.
    ctx.webhook.mockClear()
    const send = async (amountMinor: string, seed: number, payerReference?: string) => {
      const over = { buyerToken: TOKEN_C, paymentRequestId: WIRE_C, amountMinor, ...(payerReference ? { payerReference } : {}) }
      expect((await upload(png(seed), over)).status).toBe(202)
      const [row] = await readAdmin<{ id: string }>(
        `SELECT id FROM bank_transfer_claim WHERE payment_request_id = '${WIRE_C}' AND status = 'SUBMITTED' ORDER BY created_at DESC LIMIT 1`,
      )
      return row?.id ?? ''
    }
    // Same amount on the same day as the transfer the member typed.
    const sameAmount = await send('40000', 11)
    expect(await decide(A, sameAmount, { status: 'ACCEPTED' }, WIRE_C)).toMatchObject({ status: 409, body: { reason: 'possible_duplicate' } })
    expect(await stored(WIRE_C)).toMatchObject({ status: 'PENDING', accepted: '40000' })
    expect((await decide(A, sameAmount, { status: 'REJECTED', reviewNote: 'same transfer' }, WIRE_C)).status).toBe(200)
    // Another amount with the same bank reference, written differently.
    const sameReference = await send('10000', 12, ' serial-1 ')
    expect(await decide(A, sameReference, { status: 'ACCEPTED' }, WIRE_C)).toMatchObject({ status: 409, body: { reason: 'possible_duplicate' } })
    expect((await decide(A, sameReference, { status: 'ACCEPTED', confirmDuplicate: true }, WIRE_C)).status).toBe(200)
    expect(await stored(WIRE_C)).toMatchObject({ status: 'PENDING', accepted: '50000' })
    expect(ctx.webhook).not.toHaveBeenCalled()
  })

  it('holds a one-step record to the same checks and sends the payment event once it settles', async () => {
    const record = async (body: Record<string, unknown>) => {
      ctx.session = A
      const res = await recordSlip(
        new Request(`http://localhost/api/payment-requests/${WIRE_C}/bank-slips`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost' },
          body: JSON.stringify({ reconcile: true, reconcileNote: 'on the statement', ...body }),
        }),
        { params: Promise.resolve({ requestId: WIRE_C }) },
      )
      return { status: res.status, body: (await res.json()) as { reason?: string } }
    }
    expect(await record({ amountMinor: '40000', payerReference: 'NEW-1' })).toMatchObject({ status: 409, body: { reason: 'possible_duplicate' } })
    expect(await record({ amountMinor: '60000' })).toMatchObject({ status: 409, body: { reason: 'over_due' } })
    expect(await stored(WIRE_C)).toMatchObject({ status: 'PENDING', accepted: '50000' })
    expect(ctx.webhook).not.toHaveBeenCalled()
    expect((await record({ amountMinor: '60000', confirmOverpayment: true })).status).toBe(201)
    expect(await stored(WIRE_C)).toMatchObject({ status: 'SUCCEEDED', accepted: '110000' })
    expect(ctx.webhook).toHaveBeenCalledTimes(1)
    expect(ctx.webhook.mock.calls[0]?.[0]).toMatchObject({ eventType: 'payment.received', payload: { paymentRequestId: WIRE_C, status: 'SUCCEEDED' } })
  })

  const slipOnD = async (amountMinor: string, seed: number, payerReference?: string) => {
    const over = { buyerToken: TOKEN_D, paymentRequestId: WIRE_D, amountMinor, ...(payerReference ? { payerReference } : {}) }
    expect((await upload(png(seed), over)).status).toBe(202)
    const [row] = await readAdmin<{ id: string }>(
      `SELECT id FROM bank_transfer_claim WHERE payment_request_id = '${WIRE_D}' AND status = 'SUBMITTED' ORDER BY created_at DESC LIMIT 1`,
    )
    return row?.id ?? ''
  }
  const offlineSlip = async (slipId: string, bankReference: string, receivedAmountMinor: string) => {
    ctx.session = A
    const res = await markOffline(
      new Request(`http://localhost/api/payment-requests/${WIRE_D}/mark-offline`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost' },
        body: JSON.stringify({ bankReference, receivedAmountMinor, note: 'seen on the statement', slipId }),
      }),
      { params: Promise.resolve({ requestId: WIRE_D }) },
    )
    return { status: res.status, body: (await res.json()) as { reason?: string } }
  }

  it('holds mark-offline with a chosen slip to the reference, the typed amount and what is still due', async () => {
    const first = await slipOnD('20000', 21)
    const second = await slipOnD('20000', 22)
    // Both at once: one bank transfer counts once.
    const both = await Promise.all([offlineSlip(first, 'FT0001', '20000'), offlineSlip(second, 'ft0001 ', '20000')])
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409])
    expect(both.find((answer) => answer.status === 409)?.body.reason).toBe('serial_recorded')
    expect(await stored(WIRE_D)).toMatchObject({ status: 'PENDING', accepted: '20000' })
    const [open] = await readAdmin<{ id: string }>(`SELECT id FROM bank_transfer_claim WHERE payment_request_id = '${WIRE_D}' AND status = 'SUBMITTED'`)
    expect(await offlineSlip(open?.id ?? '', 'FT0002', '30000')).toMatchObject({ status: 409, body: { reason: 'amount_mismatch' } })
    const large = await slipOnD('99999999', 23)
    expect(await offlineSlip(large, 'FT0003', '99999999')).toMatchObject({ status: 409, body: { reason: 'over_due' } })
    expect(await stored(WIRE_D)).toMatchObject({ status: 'PENDING', accepted: '20000' })
    expect((await decide(A, open?.id ?? '', { status: 'REJECTED', reviewNote: 'same transfer' }, WIRE_D)).status).toBe(200)
  })

  it('asks before accepting any slip above what is still due, also while the request is waiting', async () => {
    const [large] = await readAdmin<{ id: string }>(`SELECT id FROM bank_transfer_claim WHERE payment_request_id = '${WIRE_D}' AND status = 'SUBMITTED'`)
    expect(await decide(A, large?.id ?? '', { status: 'ACCEPTED' }, WIRE_D)).toMatchObject({ status: 409, body: { reason: 'over_due' } })
    expect(await stored(WIRE_D)).toMatchObject({ status: 'PENDING', accepted: '20000' })
  })

  it('books one of two slips with the same reference confirmed at the same time', async () => {
    const [large] = await readAdmin<{ id: string }>(`SELECT id FROM bank_transfer_claim WHERE payment_request_id = '${WIRE_D}' AND status = 'SUBMITTED'`)
    expect((await decide(A, large?.id ?? '', { status: 'REJECTED', reviewNote: 'wrong amount' }, WIRE_D)).status).toBe(200)
    const left = await slipOnD('15000', 24, 'SAME-REF')
    const right = await slipOnD('16000', 25, 'same-ref')
    const both = await Promise.all([left, right].map((id) => decide(A, id, { status: 'ACCEPTED' }, WIRE_D)))
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409])
    expect(both.find((answer) => answer.status === 409)?.body.reason).toBe('possible_duplicate')
    const [booked] = await readAdmin<{ count: number }>(
      `SELECT count(*)::int AS count FROM bank_transfer_claim WHERE payment_request_id = '${WIRE_D}' AND status = 'ACCEPTED'`,
    )
    expect(booked?.count).toBe(2)
  })

  const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as { reason?: string } })
  const jsonPost = (url: string, body: unknown) =>
    new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost' },
      body: JSON.stringify(body),
    })
  /** Two files for one 500.00 transfer */
  const twoSlips = async (desk: number, seed: number, payerReference?: string) => {
    const at = DESK[desk] as (typeof DESK)[number]
    const ids: string[] = []
    for (const n of [seed, seed + 1]) {
      const over = { buyerToken: at.token, paymentRequestId: at.id, amountMinor: '50000', ...(payerReference ? { payerReference } : {}) }
      expect((await upload(png(n), over)).status).toBe(202)
      const [row] = await readAdmin<{ id: string }>(
        `SELECT id FROM bank_transfer_claim WHERE payment_request_id = '${at.id}' AND status = 'SUBMITTED' AND id <> ALL('{${ids.join(',')}}'::uuid[])`,
      )
      ids.push(row?.id ?? '')
    }
    return { id: at.id, first: ids[0] ?? '', second: ids[1] ?? '' }
  }
  const desk = async (slipId: string, bankSerialNumber: string, extra: Record<string, unknown> = {}) => {
    ctx.session = A
    const body = { bankSerialNumber, receivedCurrency: 'USD', receivedMinor: '50000', voucherVerified: true, ...extra }
    return answer(await deskReconcile(jsonPost('http://localhost/api/payments/bank-slips/x/reconcile', body), { params: Promise.resolve({ id: slipId }) }))
  }
  const ledger = async (requestId: string, voucherSerial: string, slipId: string | null, extra: Record<string, unknown> = {}) => {
    ctx.session = A
    const body = { transactionId: requestId, paymentRequestId: requestId, slipId, voucherSerial, voucherFileName: 'advice.pdf', ...extra }
    return answer(await ledgerMatch(jsonPost('http://localhost/api/merchant/ledger/matches', body)))
  }
  const typed = async (requestId: string, bankReference: string, extra: Record<string, unknown> = {}) => {
    ctx.session = A
    const body = { bankReference, receivedAmountMinor: '50000', note: 'seen', ...extra }
    return answer(
      await markOffline(jsonPost(`http://localhost/api/payment-requests/${requestId}/mark-offline`, body), { params: Promise.resolve({ requestId }) }),
    )
  }
  const duplicate = { status: 409, body: { reason: 'possible_duplicate' } }

  it('warns on the refund desk and the ledger desk before a second slip books the same transfer', async () => {
    const slips = await twoSlips(0, 31)
    expect((await decide(A, slips.first, { status: 'ACCEPTED' }, slips.id)).status).toBe(200)
    expect(await desk(slips.second, 'DESK-0001')).toMatchObject(duplicate)
    expect(await ledger(slips.id, 'DESK-0002', slips.second)).toMatchObject(duplicate)
    expect(await stored(slips.id)).toMatchObject({ status: 'PENDING', accepted: '50000' })
    // A genuine second instalment of the same amount still books, once the member says so.
    expect((await ledger(slips.id, 'DESK-0002', slips.second, { confirmDuplicate: true })).status).toBe(201)
    expect(await stored(slips.id)).toMatchObject({ status: 'SUCCEEDED', accepted: '100000' })
  })

  it('warns when both slips carry the serial as their note, on the desk that books them', async () => {
    const slips = await twoSlips(1, 33, 'FT440001')
    expect((await desk(slips.first, 'FT440001')).status).toBe(200)
    expect(await desk(slips.second, 'FT440001')).toMatchObject(duplicate)
    expect(await ledger(slips.id, 'FT440001', slips.second)).toMatchObject(duplicate)
    expect(await stored(slips.id)).toMatchObject({ status: 'PENDING', accepted: '50000' })
    expect((await desk(slips.second, 'FT440001', { confirmDuplicate: true })).status).toBe(200)
    expect(await stored(slips.id)).toMatchObject({ status: 'SUCCEEDED', accepted: '100000' })
  })

  it('warns before a typed amount repeats a slip confirmed the same day, from the request page or the ledger desk', async () => {
    const slips = await twoSlips(2, 35)
    expect((await decide(A, slips.first, { status: 'ACCEPTED' }, slips.id)).status).toBe(200)
    expect(await typed(slips.id, 'FT550001')).toMatchObject(duplicate)
    expect(await ledger(slips.id, 'FT550002', null)).toMatchObject(duplicate)
    expect(await stored(slips.id)).toMatchObject({ status: 'PENDING', accepted: '50000' })
    expect((await typed(slips.id, 'FT550001', { confirmDuplicate: true })).status).toBe(200)
    expect(await stored(slips.id)).toMatchObject({ status: 'SUCCEEDED', accepted: '100000' })
  })

  it('books one transfer once when two desks confirm its two slips at the same time', async () => {
    const slips = await twoSlips(3, 37)
    const both = await Promise.all([desk(slips.first, 'DESK-0031'), decide(A, slips.second, { status: 'ACCEPTED' }, slips.id)])
    expect(both.map((one) => one.status).sort()).toEqual([200, 409])
    expect(both.find((one) => one.status === 409)?.body.reason).toBe('possible_duplicate')
    expect(await stored(slips.id)).toMatchObject({ status: 'PENDING', accepted: '50000' })
  })

  /** Per booked slip: what the audit entry says about an overridden duplicate warning */
  const overridden = async (requestId: string, action: string) => {
    const rows = await readAdmin<{ slip: string; confirmed: string | null }>(
      `SELECT metadata ->> 'slipId' AS slip, metadata ->> 'confirmDuplicate' AS confirmed FROM audit_log WHERE target_id = '${requestId}' AND action = '${action}'`,
    )
    return Object.fromEntries(rows.map((row) => [row.slip, row.confirmed]))
  }

  it('warns on every desk when the second file for a transfer arrives the next day, and records the answer', async () => {
    const slips = await twoSlips(4, 41)
    expect((await decide(A, slips.first, { status: 'ACCEPTED' }, slips.id)).status).toBe(200)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE bank_transfer_claim DISABLE TRIGGER USER')
      // Row security is forced on this table: without the platform role the UPDATE matches no row.
      await tx.query('SET LOCAL ROLE app_platform')
      const aged = await tx.query(`UPDATE bank_transfer_claim SET created_at = created_at - interval '1 day' WHERE id = '${slips.first}' RETURNING id`)
      expect(aged.rows).toHaveLength(1)
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE bank_transfer_claim ENABLE TRIGGER USER')
    })
    expect(await decide(A, slips.second, { status: 'ACCEPTED' }, slips.id)).toMatchObject(duplicate)
    expect(await desk(slips.second, 'DAY-0001')).toMatchObject(duplicate)
    expect(await ledger(slips.id, 'DAY-0002', slips.second)).toMatchObject(duplicate)
    expect(await stored(slips.id)).toMatchObject({ status: 'PENDING', accepted: '50000' })
    expect((await ledger(slips.id, 'DAY-0002', slips.second, { confirmDuplicate: true })).status).toBe(201)
    expect(await overridden(slips.id, 'payment_request.mark_offline')).toEqual({ [slips.second]: 'true' })
  })

  it('records an overridden warning on a review, and nothing when there was none to override', async () => {
    const slips = await twoSlips(5, 43)
    expect((await decide(A, slips.first, { status: 'ACCEPTED', confirmDuplicate: true }, slips.id)).status).toBe(200)
    expect((await decide(A, slips.second, { status: 'ACCEPTED', confirmDuplicate: true }, slips.id)).status).toBe(200)
    expect(await overridden(slips.id, 'bank_slip.review')).toEqual({ [slips.first]: null, [slips.second]: 'true' })
  })

  it('records an overridden warning on a one-step reconcile', async () => {
    const at = DESK[6] as (typeof DESK)[number]
    const record = async (payerReference: string) => {
      ctx.session = A
      const body = { amountMinor: '50000', payerReference, reconcile: true, reconcileNote: 'on the statement', confirmDuplicate: true }
      const res = await recordSlip(jsonPost(`http://localhost/api/payment-requests/${at.id}/bank-slips`, body), {
        params: Promise.resolve({ requestId: at.id }),
      })
      expect(res.status).toBeLessThan(300)
      return ((await res.json()) as { bankSlip: { id: string } }).bankSlip.id
    }
    const first = await record('ONE-STEP-1')
    const second = await record('ONE-STEP-2')
    expect(await overridden(at.id, 'bank_slip.reconcile')).toEqual({ [first]: null, [second]: 'true' })
  })
})
