// E2 / E3-09: on the live quote page the buyer sees what has been confirmed as received and what is still due, and learns
// that an uploaded slip was not accepted. The reject reason is the seller's internal note and never reaches the buyer.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/tenant-webhooks', () => ({ fireAndForgetTenantWebhookEvent: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session, currentSession: async () => ctx.session }))

import { PATCH as review } from '@/app/api/payment-requests/[requestId]/bank-slips/[slipId]/route'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'
import { handleWireSlipUpload } from '../../storefront-worker/src/wire-slip-upload.ts'

const A = { tenantId: '4a000000-0000-4000-8000-000000000001', userId: '4a000000-0000-4000-8000-000000000011' }
const B = { tenantId: '4b000000-0000-4000-8000-000000000001', userId: '4b000000-0000-4000-8000-000000000011' }
const PAYOUT_A = '4a000000-0000-4000-8000-000000000022'
const INQUIRY_A = '4a000000-0000-4000-8000-000000000031'
const BUYER_EMAIL = 'buyer@nordic.test'
const WIRE = '4a000000-0000-4000-8000-000000000061'
const OTHER_WIRE = '4a000000-0000-4000-8000-000000000062'
const TOKEN = 'tok-b24-quote-00000000001'
const OTHER_TOKEN = 'tok-b24-quote-00000000002'
const TOKEN_B = 'tok-b24-quote-00000000003'
const INTERNAL_NOTE = 'INTERNAL suspect forged screenshot'
const png = (seed: number) => {
  const bytes = new Uint8Array(64)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed])
  return bytes
}

describe('buyer quote page: received, still due and a rejected slip', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const mails: { to: string[]; subject: string; text: string }[] = []
  const edge = () => createEntryDb(tdb.appDriver, 'edge')

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      mails.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ id: 'msg-1' }), { status: 200 })
    })
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)

    const quote = (t: typeof A, n: number, token: string, amount: number, requestId: string | null) => {
      const tail = String(n).padStart(12, '0')
      const prefix = t.tenantId.slice(0, 2)
      const id = `${prefix}000000-0000-4000-8000-${tail}`
      const plan = `${prefix}000000-0000-4000-9000-${tail}`
      return `
        INSERT INTO quote (id, tenant_id, kind, currency${requestId ? ', payout_account_id' : ''}${n === 41 ? ', inquiry_id' : ''})
          VALUES ('${id}', '${t.tenantId}', 'PROFORMA', 'USD'${requestId ? `, '${PAYOUT_A}'` : ''}${n === 41 ? `, '${INQUIRY_A}'` : ''});
        INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
          VALUES ('${t.tenantId}', '${id}', 'Panel light', 1, ${amount}, 'MANUAL');
        UPDATE quote SET status = 'SENT', approved_by = '${t.userId}', valid_until = now() + interval '30 days',
          public_token_hash = sha256(convert_to('${token}', 'UTF8')) WHERE id = '${id}';
        INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${t.tenantId}', '${id}', '{"seller":"x"}');
        SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
        SET CONSTRAINTS quote_issued_has_version DEFERRED;
        ${
          requestId
            ? `INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
                 VALUES ('${plan}', '${t.tenantId}', '${id}', 'USD', ${amount},
                   '[{"seq":1,"kind":"BALANCE","label":"70% balance","amount_minor":${amount}}]', '${t.userId}');
               INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
                 VALUES ('${requestId}', '${t.tenantId}', '${plan}', '${id}', 1, 'BALANCE', '70% balance', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-B24000${n}', 'USD', ${amount}, now() + interval '14 days', 'idem-b24-wire-00000${n}', '${t.userId}');`
            : ''
        }`
    }

    await tdb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'acme', 'Acme', 'Acme', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'other', 'Other', 'Other', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'owner@acme.test', 'Acme owner'), ('${B.userId}', 'owner@other.test', 'Other owner');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_country, message, idempotency_key)
        VALUES ('${INQUIRY_A}', '${A.tenantId}', 'EMAIL', 'Nordic Lumen', '${BUYER_EMAIL}', 'DE', 'Need 500 panels', 'idem-b24-inquiry-0001');
      RESET ROLE;
      SET ROLE app_user;
      SET app.tenant_id = '${A.tenantId}';
      SET app.user_id = '${A.userId}';
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${PAYOUT_A}', '${A.tenantId}', 'Acme', 'Test Bank', 'VN', 'USD', '8899', decode(repeat('b2', 40), 'hex'), sha256('acme-bank'::bytea), '${A.userId}', now(), now());
      RESET ROLE;
      -- The 24-hour cooling-off of a new bank account is not under test here.
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
        activated_at = now() - interval '1 hour', activated_by = '${A.userId}' WHERE id = '${PAYOUT_A}';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;

      SET ROLE app_user;
      ${quote(A, 41, TOKEN, 129500, WIRE)}
      ${quote(A, 42, OTHER_TOKEN, 50000, OTHER_WIRE)}
      SET app.tenant_id = '${B.tenantId}';
      SET app.user_id = '${B.userId}';
      ${quote(B, 44, TOKEN_B, 70000, null)}
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const upload = async (seed: number, amountMinor: string) => {
    const form = new FormData()
    for (const [key, value] of Object.entries({ buyerToken: TOKEN, paymentRequestId: WIRE, currency: 'USD', amountMinor })) form.set(key, value)
    form.set('slip', new Blob([png(seed) as BlobPart]), 'slip.png')
    const res = await handleWireSlipUpload(new Request('https://shop.test/_api/payments/wire-slip/file', { method: 'POST', body: form }), edge(), A.tenantId)
    expect(res.status).toBe(202)
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const rows = await tx.query<{ id: string }>(`SELECT id FROM bank_transfer_claim WHERE status = 'SUBMITTED' AND payment_request_id = '${WIRE}'`)
      return rows.rows.at(-1)?.id ?? ''
    })
  }
  const decide = async (slipId: string, body: Record<string, unknown>) => {
    ctx.session = A
    const res = await review(
      new Request(`http://localhost/api/payment-requests/${WIRE}/bank-slips/${slipId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ requestId: WIRE, slipId }) },
    )
    expect(res.status).toBe(200)
  }
  const buyerSees = async () => {
    const quote = await readPublicQuoteByTokenInDb(edge(), { tenantId: A.tenantId }, TOKEN)
    expect(JSON.stringify(quote)).not.toContain(INTERNAL_NOTE)
    return quote.paymentRequests[0]
  }

  it('counts only confirmed money as received', async () => {
    const slip = await upload(1, '100000')
    expect(await buyerSees()).toMatchObject({ receivedMinor: '0', stillDueMinor: '129500', slipRejected: false })
    await decide(slip, { status: 'ACCEPTED' })
    expect(await buyerSees()).toMatchObject({ status: 'PENDING', receivedMinor: '100000', stillDueMinor: '29500', slipRejected: false })
  })

  it('tells the buyer about a rejected slip, on the page and by one mail, without the internal note', async () => {
    const slip = await upload(2, '29500')
    mails.length = 0
    await decide(slip, { status: 'REJECTED', reviewNote: INTERNAL_NOTE })
    expect(await buyerSees()).toMatchObject({ receivedMinor: '100000', stillDueMinor: '29500', slipRejected: true })
    expect(mails).toHaveLength(1)
    expect(mails[0]?.to).toEqual([BUYER_EMAIL])
    expect(mails[0]?.subject).toContain('not accepted')
    expect(mails[0]?.text).toContain('upload')
    expect(JSON.stringify(mails)).not.toContain(INTERNAL_NOTE)
  })

  it('drops the old rejection once a later slip waits or is confirmed', async () => {
    const slip = await upload(3, '29500')
    expect(await buyerSees()).toMatchObject({ slipRejected: false })
    await decide(slip, { status: 'ACCEPTED' })
    expect(await buyerSees()).toMatchObject({ status: 'SUCCEEDED', receivedMinor: '129500', stillDueMinor: '0', slipRejected: false })
  })

  const asBuyer = (tenantId: string, token: string | null, sql: string) =>
    edge().asPublic({ tenantId }, async (tx) => {
      if (token) await tx.query("SELECT set_config('app.buyer_token', $1, true)", [token])
      return (await tx.query(sql)).rows
    })
  const OUTCOMES = `SELECT * FROM e3_buyer_slip_outcomes()`

  it('gives only the token of that quote the outcome rows, and only five columns of them', async () => {
    const rows = await asBuyer(A.tenantId, TOKEN, OUTCOMES)
    expect(rows).toHaveLength(3)
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(['amount_minor', 'created_at', 'payment_request_id', 'source', 'status'])
    expect(await asBuyer(A.tenantId, OTHER_TOKEN, OUTCOMES)).toEqual([])
    expect(await asBuyer(B.tenantId, TOKEN_B, OUTCOMES)).toEqual([])
    expect(await asBuyer(B.tenantId, TOKEN, OUTCOMES)).toEqual([])
    expect(await asBuyer(A.tenantId, 'tok-b24-revoked-000000000', OUTCOMES)).toEqual([])
    expect(await asBuyer(A.tenantId, null, OUTCOMES)).toEqual([])
  })

  it('returns nothing once the quote of the token has expired', async () => {
    const validUntil = (sql: string) =>
      tdb.admin.exec(`ALTER TABLE quote DISABLE TRIGGER USER; SET ROLE app_platform;
        UPDATE quote SET status = 'SENT', valid_until = ${sql} WHERE public_token_hash = sha256(convert_to('${TOKEN}', 'UTF8'));
        RESET ROLE; ALTER TABLE quote ENABLE TRIGGER USER;`)
    await validUntil(`now() - interval '1 day'`)
    expect(await asBuyer(A.tenantId, TOKEN, OUTCOMES)).toEqual([])
    await validUntil(`now() + interval '30 days'`)
    expect(await asBuyer(A.tenantId, TOKEN, OUTCOMES)).toHaveLength(3)
  })

  it('keeps the slip table itself closed to the buyer', async () => {
    for (const sql of [
      'SELECT 1 FROM bank_transfer_claim',
      'SELECT review_note FROM bank_transfer_claim',
      `UPDATE bank_transfer_claim SET status = 'ACCEPTED'`,
      'DELETE FROM bank_transfer_claim',
    ]) {
      await expect(asBuyer(A.tenantId, TOKEN, sql)).rejects.toThrow(/permission denied/i)
    }
    await expect(db.asTenant({ ...A, actor: 'MEMBER' }, (tx) => tx.query(OUTCOMES))).rejects.toThrow(/permission denied/i)
  })

  it('b45: tells the buyer on every visit that a slip waits, with its date and nothing else of it; the seller has it once', async () => {
    const other = async () =>
      (await readPublicQuoteByTokenInDb(edge(), { tenantId: A.tenantId }, OTHER_TOKEN)).paymentRequests[0] as { slipSentAtIso?: string } | undefined
    const form = new FormData()
    for (const [key, value] of Object.entries({ buyerToken: OTHER_TOKEN, paymentRequestId: OTHER_WIRE, currency: 'USD', amountMinor: '50000' }))
      form.set(key, value)
    form.set('slip', new Blob([png(9) as BlobPart]), 'slip.png')
    const send = () => handleWireSlipUpload(new Request('https://shop.test/_api/payments/wire-slip/file', { method: 'POST', body: form }), edge(), A.tenantId)
    expect((await other())?.slipSentAtIso).toBeUndefined()
    expect((await send()).status).toBe(202)
    expect((await send()).status).toBe(202)
    const seen = await other()
    expect(seen?.slipSentAtIso).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(JSON.stringify(seen)).not.toMatch(/db\/|sha256|slip\.png|image\/png/)
    // yes or no only: the 500.00 asked for is covered by the slip, and no amount of it is shown as received
    expect(seen).toMatchObject({ slipCoversDue: true, receivedMinor: '0', stillDueMinor: '50000' })
    await tdb.admin.exec(`ALTER TABLE bank_transfer_claim DISABLE TRIGGER USER; SET ROLE app_platform;
      UPDATE bank_transfer_claim SET amount_minor = 19300 WHERE payment_request_id = '${OTHER_WIRE}';
      RESET ROLE; ALTER TABLE bank_transfer_claim ENABLE TRIGGER USER;`)
    expect(await other()).toMatchObject({ slipCoversDue: false, receivedMinor: '0', stillDueMinor: '50000' })
    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query('SELECT id FROM bank_transfer_claim WHERE payment_request_id = $1', [OTHER_WIRE])).rows
    })
    expect(rows).toHaveLength(1)
    // the seller's decision ends it
    await tdb.admin.exec(`SET ROLE app_user; SET app.tenant_id = '${A.tenantId}'; SET app.user_id = '${A.userId}';
      UPDATE bank_transfer_claim SET status = 'REJECTED', reviewed_by = '${A.userId}', review_note = 'x' WHERE payment_request_id = '${OTHER_WIRE}';
      RESET ROLE; RESET app.tenant_id; RESET app.user_id;`)
    expect((await other())?.slipSentAtIso).toBeUndefined()
  })
})
