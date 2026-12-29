// Batch 41 review: a colleague can put any address on the do-not-send list by marking a made-up inquiry as spam. That
// must not stop a security alert; a bounce, a complaint or an unsubscribe still does.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { sendDueNotificationMails } from '../src/server/notification-sweep.ts'

describe('batch 41 security alerts and the do-not-send list', () => {
  let tdb: TestDb
  let tenant = ''
  const users: Record<string, string> = {}
  const reasons = ['MANUAL', 'HARD_BOUNCE', 'COMPLAINT', 'UNSUBSCRIBE'] as const
  const sent: { to: string[]; subject: string }[] = []
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const one = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''

  beforeAll(async () => {
    tdb = await createTestDb()
    tenant = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('blockco', 'm', 'm', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [],
    )
    await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
    for (const reason of reasons) {
      const email = `${reason.toLowerCase().replace('_', '-')}@x.test`
      users[reason] = await one("INSERT INTO user_account (email, display_name) VALUES ($1, 'm')", [email])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'ADMIN', 'ACTIVE')", [tenant, users[reason]])
      await sql('INSERT INTO suppression_list (tenant_id, email, reason, created_by) VALUES ($1::uuid, $2, $3, $4::uuid)', [
        tenant,
        email,
        reason,
        users[reason],
      ])
    }
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `m-${Math.random()}` })
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('mails a security alert to a hand-blocked address only', async () => {
    for (const reason of reasons) {
      await sql('SELECT a6_emit($1::uuid, \'security.alert\', \'k-\' || $2, \'{"kind":"sign_in_method","event":"added"}\'::jsonb, ARRAY[]::text[], $2::uuid)', [
        tenant,
        users[reason],
      ])
      // any other notice to a hand-blocked address stays unsent
      await sql("SELECT a6_emit($1::uuid, 'site.published', 's-' || $2, '{}'::jsonb, ARRAY[]::text[], $2::uuid)", [tenant, users[reason]])
    }
    await sql("UPDATE notification_delivery SET not_before = now() WHERE status = 'QUEUED'")
    await sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'))
    expect(sent.map((mail) => mail.to.join())).toEqual(['manual@x.test'])
  })

  it('does the same when a payout account notice is claimed at once', async () => {
    const account = '00000000-0000-4000-8000-0000000000aa'
    for (const reason of reasons) {
      const note = await one(
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
         VALUES ($1::uuid, $2::uuid, 'security.alert', '{"kind":"payout_account"}'::jsonb, 'DELIVERED', 'payout_account.added:${account}', 'security.alert')`,
        [tenant, users[reason]],
      )
      await sql("INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key) VALUES ($1::uuid, $2::uuid, 'EMAIL', $2)", [
        tenant,
        note,
      ])
    }
    const claimed = await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: tenant, userId: users.MANUAL ?? '', actor: 'MEMBER' }, (tx) =>
      tx.query<{ to_email: string }>("SELECT to_email FROM e2_claim_payout_mails($1::uuid, 'added', 'resend')", [account]),
    )
    expect(claimed.rows.map((row) => row.to_email)).toEqual(['manual@x.test'])
  })
})
