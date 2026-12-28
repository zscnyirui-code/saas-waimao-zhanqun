// The mails about a business verification and a closed support ticket say what happened.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { sweepNotifications } from '@/server/notification-sweep'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const uid = (n: number) => `b3400000-1228-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER] = [uid(1), uid(2)]
// one workspace per verification outcome, each with a case holding the reviewers' internal basis and, mostly, a note for the merchant
const INTERNAL = 'INTERNAL: looks like a fake scan.'
const CASES = [
  { n: 11, status: 'REJECTED', note: 'The licence has expired.\nSend the current one.' },
  { n: 12, status: 'NEEDS_INFO', note: 'Upload a clearer copy.' },
  { n: 13, status: 'APPROVED', note: 'Welcome.' },
  { n: 14, status: 'REJECTED', note: null },
  { n: 15, status: 'NEEDS_INFO', note: '' },
] as const
const sent: Array<{ subject: string; text: string }> = []
let tdb: TestDb

beforeAll(async () => {
  tdb = await createTestDb()
  await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
  // the review state machine is not under test here
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ('${OWNER}', 'owner@example.invalid', 'Member', 'en');
  `)
  for (const [tenant, slug] of [[TENANT, 'b34-mail'], ...CASES.map((c) => [uid(c.n), `b34-mail-${c.n}`])]) {
    await tdb.admin.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Synthetic Co', '合成公司', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenant, slug],
    )
    await tdb.admin.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant, OWNER])
  }
  await tdb.admin.exec(`
    RESET ROLE;
    ALTER TABLE kyb_case DISABLE TRIGGER USER;
    ALTER TABLE kyb_case DISABLE ROW LEVEL SECURITY;
  `)
  for (const c of CASES) {
    await tdb.admin.query(
      `INSERT INTO kyb_case (id, tenant_id, status, submitted_at, registration_country, registration_no, legal_name, legal_representative,
          registered_address, decided_at, decision_reason, merchant_request, approved_at)
       VALUES ($1, $2, $3, now(), 'CN', 'R-1', 'Synthetic Co', 'A Person', '1 Test Street', now(), $4, $5::jsonb, CASE WHEN $3 = 'APPROVED' THEN now() END)`,
      [uid(c.n + 100), uid(c.n), c.status, INTERNAL, c.note === null ? null : JSON.stringify({ items: [], note: c.note })],
    )
  }
  await tdb.admin.exec(`
    ALTER TABLE kyb_case ENABLE ROW LEVEL SECURITY;
    ALTER TABLE kyb_case ENABLE TRIGGER USER;
  `)
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    // the verification notices are raised by a6_scan in the sweep itself
    for (const [key, tenant, event, payload] of [
      ['resolved', TENANT, 'ticket.closed', { status: 'RESOLVED' }],
      ['closed', TENANT, 'ticket.closed', { status: 'CLOSED' }],
    ] as const) {
      const note = await tx.query<{ id: string }>(
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
         VALUES ($1, $2, $3, $4::jsonb, 'DELIVERED', $5, $3) RETURNING id`,
        [tenant, OWNER, event, JSON.stringify(payload), key],
      )
      await tx.query(`INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key) VALUES ($1, $2, 'EMAIL', $3)`, [
        tenant,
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

it('gives the note written for the merchant, never the internal basis, and says resolved or closed', async () => {
  await sweepNotifications(createEntryDb(tdb.appDriver, 'worker'))
  expect(sent.map((mail) => mail.subject).sort()).toEqual([
    'Business verification approved',
    'Business verification needs more information',
    'Business verification needs more information: Upload a clearer copy.',
    'Business verification refused',
    'Business verification refused: The licence has expired. Send the current one.',
    'Your support ticket was closed',
    'Your support ticket was marked resolved',
  ])
  expect(JSON.stringify(sent)).not.toContain('INTERNAL')
  const stored = await tdb.admin.query<{ payload: string }>('SELECT payload::text AS payload FROM notification')
  expect(JSON.stringify(stored.rows)).not.toContain('INTERNAL')
})
