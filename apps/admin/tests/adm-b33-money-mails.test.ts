// The hourly mails about a buyer's bank slip and an accepted quote must say which record, and link to it.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { sweepNotifications } from '@/server/notification-sweep'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const uid = (n: number) => `b3300000-1228-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, QUOTE, REQUEST] = [uid(1), uid(2), uid(3), uid(4)]
const sent: Array<{ subject: string; text: string }> = []
let tdb: TestDb
let quoteNumber = ''

beforeAll(async () => {
  tdb = await createTestDb()
  await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
  const PLAN = uid(5)
  const PAYOUT = uid(6)
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${TENANT}', 'b33-mail', 'Synthetic Co', '合成公司', 'CN', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ('${OWNER}', 'owner@example.invalid', 'Member', 'en');
    INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${TENANT}', '${OWNER}', 'OWNER', 'ACTIVE');
    RESET ROLE;
    SET ROLE app_user;
    SET app.tenant_id = '${TENANT}';
    SET app.user_id = '${OWNER}';
    INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
      VALUES ('${PAYOUT}', '${TENANT}', 'Synthetic Co', 'Test Bank', 'VN', 'USD', '8899', decode(repeat('b2', 40), 'hex'), sha256('b33-bank'::bytea), '${OWNER}', now(), now());
    RESET ROLE;
    -- the cooling-off of a new bank account is not under test here
    ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
    SET ROLE app_platform;
    UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
      activated_at = now() - interval '1 hour', activated_by = '${OWNER}' WHERE id = '${PAYOUT}';
    RESET ROLE;
    ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
    SET ROLE app_user;
    INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id) VALUES ('${QUOTE}', '${TENANT}', 'PROFORMA', 'USD', '${PAYOUT}');
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
      VALUES ('${TENANT}', '${QUOTE}', 'Panel light', 1, 1000, 'MANUAL');
    UPDATE quote SET status = 'SENT', approved_by = '${OWNER}', valid_until = now() + interval '30 days',
      public_token_hash = sha256('b33-mail-token'::bytea) WHERE id = '${QUOTE}';
    INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${TENANT}', '${QUOTE}', '{"seller":"x"}');
    -- checked now, while the tenant context that can read the version is still set
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
      VALUES ('${PLAN}', '${TENANT}', '${QUOTE}', 'USD', 1000, '[{"seq":1,"kind":"DEPOSIT","label":"Deposit","amount_minor":1000}]', '${OWNER}');
    INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
      VALUES ('${REQUEST}', '${TENANT}', '${PLAN}', '${QUOTE}', 1, 'DEPOSIT', 'Deposit', 'BANK_TRANSFER', '${PAYOUT}', 'BT-B33M0001', 'USD', 1000, now() + interval '14 days', 'idem-b33-mail-000001', '${OWNER}');
    RESET ROLE;
    RESET app.tenant_id;
    RESET app.user_id;
  `)
  const number = await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<{ number: string }>('SELECT number FROM quote WHERE id = $1', [QUOTE])).rows[0]?.number
  })
  quoteNumber = number ?? ''
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [event, payload] of [
      ['quote.accepted', { quote_id: QUOTE }],
      ['payment.slip_uploaded', { payment_request_id: REQUEST }],
      ['payment.succeeded', { payment_request_id: REQUEST }],
    ] as const) {
      const note = await tx.query<{ id: string }>(
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
         VALUES ($1, $2, $3, $4::jsonb, 'DELIVERED', $3, $3) RETURNING id`,
        [TENANT, OWNER, event, JSON.stringify(payload)],
      )
      await tx.query(`INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key) VALUES ($1, $2, 'EMAIL', $3)`, [
        TENANT,
        note.rows[0]?.id,
        `${event}:mail`,
      ])
    }
  })
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body))
    return Response.json({ id: `mail-${sent.length}` })
  })
  vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
  vi.stubEnv('ADMIN_CONTROL_PLANE_DOMAIN', 'admin.example.test')
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
})

it('names the quote and links to the record', async () => {
  await sweepNotifications(createEntryDb(tdb.appDriver, 'worker'))
  const by = (word: string) => sent.find((mail) => mail.subject.includes(word))
  expect(quoteNumber).toMatch(/^PI-\d{4}-\d+$/)
  expect(by('accepted')?.subject).toContain(quoteNumber)
  expect(by('accepted')?.text).toContain(`https://admin.example.test/quotes/editor/${QUOTE}`)
  expect(by('bank slip')?.subject).toContain(quoteNumber)
  expect(by('bank slip')?.text).toContain(`https://admin.example.test/quotes/payments/${REQUEST}`)
  expect(by('received')?.subject).toContain(quoteNumber)
  expect(by('received')?.text).toContain(`https://admin.example.test/quotes/payments/${REQUEST}`)
})
