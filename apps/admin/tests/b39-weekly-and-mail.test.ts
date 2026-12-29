// Batch 39: no weekly report for a week before the workspace existed; an accepted quote, a buyer's message and a bank slip
// are mailed by the per-minute job, once. Real migrations and jobs; only the mail provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { PROMPT_EVENTS, sendDueNotificationMails, sweepNotifications } from '../src/server/notification-sweep.ts'
import { sendDueWeeklyReports } from '../src/server/weekly-report-send.ts'

describe('batch 39 mails', () => {
  let tdb: TestDb
  const mails: string[] = []
  const ids: Record<string, string> = {}
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const worker = () => createEntryDb(tdb.appDriver, 'worker')
  const one = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''

  beforeAll(async () => {
    tdb = await createTestDb()
    for (const [name, created] of [
      ['old', '2026-12-01T00:00:00Z'],
      // signed up on the Monday the job runs, 08:00 in Kuala Lumpur
      ['new', '2026-12-21T00:00:00Z'],
    ] as const) {
      ids[name] = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, time_zone, created_at)
         VALUES ($1::text, $1::text, $1::text, 'MY', 'lighting', '1.0', 'ACTIVE', 'Asia/Kuala_Lumpur', $2)`,
        [name, created],
      )
      ids[`${name}User`] = await one('INSERT INTO user_account (email, display_name) VALUES ($1::text, $1::text)', [`${name}@x.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [ids[name], ids[`${name}User`]])
    }
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      mails.push((JSON.parse(init.body) as { subject: string }).subject)
      return Response.json({ id: `m${mails.length}` })
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('sends no report to a workspace that did not exist in the reported week', async () => {
    await sendDueWeeklyReports(worker(), new Date('2026-12-21T01:00:00Z'))
    const rows = await sql<{ tenant_id: string }>('SELECT tenant_id::text AS tenant_id FROM weekly_report')
    expect(rows.map((r) => r.tenant_id)).toEqual([ids.old])
  })

  it('mails what a buyer did in the per-minute job, once, and leaves the rest to the hourly job', async () => {
    mails.length = 0
    for (const event of [...PROMPT_EVENTS, 'site.published']) {
      const id = await one(
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
         VALUES ($1::uuid, $2::uuid, $3, '{}'::jsonb, 'DELIVERED', $3, $3)`,
        [ids.old, ids.oldUser, event],
      )
      await sql(
        `INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, not_before)
         VALUES ($1::uuid, $2::uuid, 'EMAIL', $2::text || ':EMAIL', now())`,
        [ids.old, id],
      )
    }
    expect(await sendDueNotificationMails(worker(), PROMPT_EVENTS)).toMatchObject({ sent: 3, failed: 0 })
    expect(await sendDueNotificationMails(worker(), PROMPT_EVENTS)).toMatchObject({ sent: 0 })
    await sweepNotifications(worker())
    expect(mails).toHaveLength(4)
  })
})
