// The mails about a business verification and a closed support ticket say what happened.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { sweepNotifications } from '@/server/notification-sweep'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const uid = (n: number) => `b3400000-1228-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, CASE] = [uid(1), uid(2), uid(3)]
const sent: Array<{ subject: string; text: string }> = []
let tdb: TestDb

beforeAll(async () => {
  tdb = await createTestDb()
  await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
  // the review state machine is not under test here
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${TENANT}', 'b34-mail', 'Synthetic Co', '合成公司', 'CN', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ('${OWNER}', 'owner@example.invalid', 'Member', 'en');
    INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${TENANT}', '${OWNER}', 'OWNER', 'ACTIVE');
    RESET ROLE;
    ALTER TABLE kyb_case DISABLE TRIGGER USER;
    ALTER TABLE kyb_case DISABLE ROW LEVEL SECURITY;
    INSERT INTO kyb_case (id, tenant_id, status, submitted_at, registration_country, registration_no, legal_name, legal_representative,
        registered_address, decided_at, decision_reason)
      VALUES ('${CASE}', '${TENANT}', 'REJECTED', now(), 'CN', 'R-1', 'Synthetic Co', 'A Person', '1 Test Street', now(),
        E'The licence has expired.\\nSend the current one.');
    ALTER TABLE kyb_case ENABLE ROW LEVEL SECURITY;
    ALTER TABLE kyb_case ENABLE TRIGGER USER;
  `)
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [key, event, payload] of [
      ['refused', 'kyb.decided', { case_id: CASE, result: 'REJECTED' }],
      ['approved', 'kyb.decided', { case_id: CASE, result: 'APPROVED' }],
      ['resolved', 'ticket.closed', { status: 'RESOLVED' }],
      ['closed', 'ticket.closed', { status: 'CLOSED' }],
    ] as const) {
      const note = await tx.query<{ id: string }>(
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
         VALUES ($1, $2, $3, $4::jsonb, 'DELIVERED', $5, $3) RETURNING id`,
        [TENANT, OWNER, event, JSON.stringify(payload), key],
      )
      await tx.query(`INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key) VALUES ($1, $2, 'EMAIL', $3)`, [
        TENANT,
        note.rows[0]?.id,
        `${key}:mail`,
      ])
    }
  })
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body))
    return Response.json({ id: `mail-${sent.length}` })
  })
  vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
})

it('says approved or refused with the reason, and resolved or closed', async () => {
  await sweepNotifications(createEntryDb(tdb.appDriver, 'worker'))
  const subjects = sent.map((mail) => mail.subject)
  expect(subjects).toContain('Business verification refused: The licence has expired. Send the current one.')
  expect(subjects).toContain('Business verification approved')
  expect(subjects).toContain('Your support ticket was marked resolved')
  expect(subjects).toContain('Your support ticket was closed')
})
