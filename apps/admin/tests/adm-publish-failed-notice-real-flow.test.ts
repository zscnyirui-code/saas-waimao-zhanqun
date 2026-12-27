// A6-03 site.publish_failed: a booked publish that does not go out is announced once per booking to the members who
// should act, with what to do, through their preferences. Real runner and migrations; the publisher is stood in for.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('@/server/session', () => ({ currentSession: state.session }))

import { GET as inbox } from '@/app/api/notifications/route'
import copy from '@/components/ui/notification-drawer-messages.en.json'
import { parseNotificationsPayload, toNotificationViewItems } from '@/components/ui/notification-drawer-model'
import { runDueScheduledPublishes } from '@/server/scheduled-publish-runner'

const uid = (n: number) => `a6000000-1353-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, ADMIN, ADMIN2, SALES, OTHER] = [1, 2, 11, 12, 13, 14, 15].map(uid) as string[] as [string, string, string, string, string, string, string]

describe('scheduled publish that did not go out', () => {
  let tdb: TestDb
  const mails: { to: string[]; subject: string }[] = []
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const titles = async (tenantId: string, userId: string) => {
    state.session.mockResolvedValue({ tenantId, userId })
    const parsed = parseNotificationsPayload(await (await inbox()).json())
    return toNotificationViewItems(parsed?.items ?? [], copy).map((i) => [i.title, i.targetHref])
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      mails.push(JSON.parse(init.body))
      return Response.json({ id: `mail-${mails.length}` })
    })
    tdb = await createTestDb()
    state.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'a6p-a'],
      [B, 'a6p-b'],
    ])
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Co', '合成公司', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    for (const [user, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [ADMIN, A, 'ADMIN'],
      [ADMIN2, A, 'ADMIN'],
      [SALES, A, 'SALES'],
      [OTHER, B, 'OWNER'],
    ] as const) {
      await sql(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, 'Member', 'en')`, [user, `${user}@example.invalid`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user, role])
    }
    await sql(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, $2, 'site.publish_failed', '{}')`, [A, OWNER])
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('tells the owner and the booking admin once, mails only who kept e-mail on, and says what to do', async () => {
    await sql(
      `INSERT INTO scheduled_publish (tenant_id, requested_by, scheduled_at, time_zone, locale) VALUES ($1, $2, now() - interval '1 minute', 'UTC', 'en')`,
      [A, ADMIN],
    )
    const worker = createEntryDb(tdb.appDriver, 'worker')
    const publish = async () => ({ kind: 'blocked' as const, code: 'quality' as const, detail: 'unconfirmed_fact' })
    expect(await runDueScheduledPublishes(worker, publish)).toEqual({ published: 0, notPublished: 1 })
    expect(await runDueScheduledPublishes(worker, publish)).toEqual({ published: 0, notPublished: 0 })
    const expected = [['Scheduled publish did not go out: the quality checks did not pass; fix the findings, then publish again', '/site/releases']]
    expect(await titles(A, OWNER)).toEqual(expected)
    expect(await titles(A, ADMIN)).toEqual(expected)
    for (const nobody of [ADMIN2, SALES]) expect(await titles(A, nobody)).toEqual([])
    expect(await titles(B, OTHER)).toEqual([])
    expect(mails.map((m) => [m.to[0], m.subject])).toEqual([[`${ADMIN}@example.invalid`, expected[0]?.[0]]])
  })
})
