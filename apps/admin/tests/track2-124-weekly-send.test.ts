// Page item #124 /site/share-preview, Monday delivery: each workspace with the report on gets last week's figures once,
// from its own records; a switched-off one gets nothing; a failed send is retried the same day; without a mail key it is recorded as not sent.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { sendDueWeeklyReports } from '@/server/weekly-report-send'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

// 2026-12-21 is a Monday; the workspaces use the default Asia/Kuala_Lumpur (UTC+8)
const MONDAY_9 = new Date('2026-12-21T01:00:00Z')
const MONDAY_7 = new Date('2026-12-20T23:00:00Z')

describe('#124 Monday weekly report', () => {
  let tdb: TestDb
  const tenants: Record<string, string> = {}
  const mails: { to: string[]; subject: string; text: string }[] = []
  let accept = true

  const sql = <T>(query: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(query, params)).rows
    })
  const run = (at: Date) => sendDueWeeklyReports(createEntryDb(tdb.appDriver, 'worker'), at)
  const stubValue = ['fake', 'mail', 'transport'].join('-')
  const fakeMail = () => {
    vi.stubEnv('RESEND_API_KEY', stubValue)
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      if (accept) mails.push(JSON.parse(init.body))
      return { ok: accept, json: async () => ({ id: 'fake-message' }) }
    })
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    for (const slug of ['acme', 'bolt', 'quiet']) {
      const [t] = await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      tenants[slug] = String(t?.id)
      for (const [role, locale] of [
        ['OWNER', 'en'],
        ['SALES', 'zh-CN'],
      ]) {
        const email = `${role?.toLowerCase()}@${slug}.test`
        const [u] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name, preferred_locale) VALUES ($1, $1, $2) RETURNING id', [
          email,
          locale,
        ])
        await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenants[slug], u?.id, role])
      }
    }
    await sql(
      `INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by)
       SELECT $1::uuid, user_id, user_id FROM membership WHERE tenant_id = $1::uuid AND role = 'SALES'`,
      [tenants.acme],
    )
    await sql("INSERT INTO notification_pref (tenant_id, event_type, channels) VALUES ($1, 'weekly.report', '{}')", [tenants.quiet])
    // two inquiries in the reported week (14 to 20 December local), one from this week and one test inquiry
    for (const [at, test] of [
      ['2026-12-14T00:00:00+08:00', false],
      ['2026-12-20T23:00:00+08:00', false],
      ['2026-12-21T01:00:00+08:00', false],
      ['2026-12-16T10:00:00+08:00', true],
    ]) {
      await sql(
        `INSERT INTO inquiry (tenant_id, channel, message, buyer_email, received_at, is_test)
         VALUES ($1, 'WEB_FORM', 'Please quote', 'buyer@example.com', $2, $3)`,
        [tenants.acme, at, test],
      )
    }
  }, 120_000)

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it('records a report as not sent without a mail service, only on Monday morning, and retries a failed send', async () => {
    expect(await run(MONDAY_7)).toEqual({ sent: 0, failed: 0, mail: false })
    expect(await sql('SELECT 1 FROM weekly_report')).toHaveLength(0)
    const notSent = { status: 'FAILED', error: 'not sent: no mail service is configured', sent_at: null }
    for (let i = 0; i < 2; i += 1) {
      expect(await run(MONDAY_9)).toEqual({ sent: 0, failed: 0, mail: false })
      expect(await sql('SELECT status, error, sent_at FROM weekly_report')).toEqual([notSent, notSent])
    }
    expect(mails).toHaveLength(0)
    fakeMail()
    // neither before 08:00 on Monday nor on any later day
    expect(await run(MONDAY_7)).toEqual({ sent: 0, failed: 0, mail: true })
    expect(await run(new Date('2026-12-22T01:00:00Z'))).toEqual({ sent: 0, failed: 0, mail: true })
    accept = false
    expect(await run(MONDAY_9)).toEqual({ sent: 0, failed: 3, mail: true })
    expect(await sql('SELECT DISTINCT status FROM weekly_report')).toEqual([{ status: 'FAILED' }])
  })

  it("sends each workspace its own figures once, to owners and added members, in each reader's language", async () => {
    fakeMail()
    accept = true
    expect(await run(MONDAY_9)).toEqual({ sent: 3, failed: 0, mail: true })
    const byTo = Object.fromEntries(mails.map((m) => [m.to[0], m]))
    expect(Object.keys(byTo).sort()).toEqual(['owner@acme.test', 'owner@bolt.test', 'sales@acme.test'])
    expect(byTo['owner@acme.test']?.text).toBe('Week of 2026-12-14 (7 days)\nNew inquiries: 2\nSite visitors: not collected\nAccepted quotes: 0')
    expect(byTo['sales@acme.test']?.text).toContain('新询盘：2')
    expect(byTo['owner@bolt.test']?.text).toContain('New inquiries: 0')
    expect(await sql("SELECT status, to_char(week_start, 'YYYY-MM-DD') AS week FROM weekly_report ORDER BY tenant_id")).toEqual([
      { status: 'SENT', week: '2026-12-14' },
      { status: 'SENT', week: '2026-12-14' },
    ])
    expect(await run(MONDAY_9)).toEqual({ sent: 0, failed: 0, mail: true })
    expect(mails).toHaveLength(3)
  })
})
