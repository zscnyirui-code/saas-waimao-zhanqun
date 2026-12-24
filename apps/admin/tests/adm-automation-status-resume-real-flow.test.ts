// Page item #50 /marketing/kill-switch: status and resume use the stored switches; a staff or platform pause stays.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))

import { POST as pause } from '@/app/api/automation/pause/route'
import { POST as resume } from '@/app/api/automation/resume/route'
import { GET as status } from '@/app/api/automation/status/route'
import { parseKillSwitchStatusResponse, parsePauseMutationResponse, parseResumeMutationResponse } from '@/app/marketing/kill-switch/kill-switch-model'

const ORIGIN = 'https://admin.neutral-host.test'
const counts = { socialPendingCount: 0, followUpScheduledCount: 0, weeklyReportScheduledCount: 0, withdrawnDuringPauseCount: 0 }

describe('#50 kill switch status, pause and resume', () => {
  let tdb: TestDb
  const users: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => {
    who.session = users[name] ?? null
  }
  const post = (path: string) =>
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'all_automation', idempotencyKey: 'ks-test-1' }),
    })
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const read = async () => {
    const res = await status()
    return parseKillSwitchStatusResponse(res.status, await res.json())
  }
  const doPause = async () => {
    const res = await pause(post('/api/automation/pause'))
    return parsePauseMutationResponse(res.status, await res.json(), 'all_automation', counts).outcome
  }
  const doResume = async () => {
    const res = await resume(post('/api/automation/resume'))
    return parseResumeMutationResponse(res.status, await res.json(), counts).outcome
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [name, tenant, role] of [
      ['boss', 'acme', 'OWNER'],
      ['sales', 'acme', 'SALES'],
      ['other', 'other', 'OWNER'],
    ] as const) {
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
        [tenant],
      )
      await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
      const rows = await sql<{ tenant_id: string; user_id: string }>(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2
         RETURNING tenant_id::text, user_id::text`,
        [tenant, `${name}@x.test`, role],
      )
      users[name] = { tenantId: rows[0]?.tenant_id ?? '', userId: rows[0]?.user_id ?? '' }
    }
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('stores a pause, shows it after reload, and lifts it, in this workspace only', async () => {
    as('boss')
    expect(await read()).toMatchObject({ paused: false, actorRole: 'owner' })
    expect(await doPause()).toBe('paused')
    expect(await read()).toMatchObject({ paused: true, activeScope: 'all_automation' })
    as('other')
    expect((await read()).paused).toBe(false)
    as('sales')
    expect(await read()).toMatchObject({ paused: true, actorRole: 'viewer' })
    expect(await doResume()).toBe('forbidden')
    as('boss')
    expect(await doResume()).toBe('resumed')
    expect((await read()).paused).toBe(false)
  })

  it('never lifts a pause set by staff or the platform', async () => {
    const tenantId = users.boss?.tenantId
    await sql(`INSERT INTO automation_switch (tenant_id, scope, paused_by_type, reason) VALUES ($1, 'ALL', 'PLATFORM', 'Abuse review')`, [tenantId])
    await sql(`INSERT INTO platform_automation_switch (scope_type, scope_key, reason) VALUES ('FEATURE', 'social.post', 'Provider incident')`)
    as('boss')
    expect((await read()).paused).toBe(true)
    expect(await doResume()).toBe('not_resumed')
    expect(await doPause()).toBe('paused')
    expect(await doResume()).toBe('not_resumed')
    expect(await sql('SELECT paused_by_type FROM automation_switch WHERE resumed_at IS NULL')).toEqual([{ paused_by_type: 'PLATFORM' }])
    expect(await sql('SELECT 1 FROM platform_automation_switch WHERE resumed_at IS NULL')).toHaveLength(1)
  })
})
