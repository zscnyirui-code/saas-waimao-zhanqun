// Page items #56 /mobile/approvals and #12 /automation: a rejected fact is stored, and a pause holds automatic replies.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))

import { PUT as pause } from '@/app/api/automation/pause/route'
import { POST as reject } from '@/app/api/merchant/facts/[factId]/reject/route'
import { executeF5InteractionAction } from '@/server/f5-interactions-pg'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#56 / #12 mobile fact review and stop switch', () => {
  let tdb: TestDb
  const users: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => {
    who.session = users[name] ?? null
  }
  const send = (method: string, url: string, body: unknown) =>
    new Request(`${ORIGIN}${url}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const inbox = async (fields: Record<string, string>) => {
    const result = await executeF5InteractionAction(users.boss as never, new Map(Object.entries(fields)))
    expect(result.ok).toBe(true)
    return (result as unknown as { data: { status: string } }).data
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [name, tenant, role] of [
      ['boss', 'acme', 'OWNER'],
      ['viewer', 'acme', 'VIEWER'],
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
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('stores a rejected draft fact, for a permitted member of that workspace only', async () => {
    const rows = await sql<{ id: string }>(
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, risk_level, status)
       VALUES ($1, 'COMPANY', 'employee_count', '{"t":"number","n":40}', 'OWNER_INPUT', 'LOW', 'DRAFT') RETURNING id::text AS id`,
      [users.boss?.tenantId],
    )
    const id = rows[0]?.id ?? ''
    const run = () => reject(send('POST', `/api/merchant/facts/${id}/reject`, { reason: 'unverified_source' }), { params: Promise.resolve({ factId: id }) })
    as('viewer')
    expect((await run()).status).toBe(403)
    as('other')
    expect((await run()).status).toBe(404)
    as('boss')
    expect((await run()).status).toBe(200)
    expect((await run()).status).toBe(404)
    expect(await sql('SELECT status FROM fact')).toEqual([{ status: 'REJECTED' }])
    expect(await sql("SELECT 1 FROM audit_log WHERE action = 'fact.rejected'")).toHaveLength(1)
  })

  it('the stored stop switch holds a matching comment as a draft', async () => {
    as('boss')
    const comment = () =>
      inbox({ action: 'create_interaction', platform: 'LINKEDIN', interactionKind: 'COMMENT', senderDisplayName: 'Sam', bodyText: 'What is the warranty?' })
    await inbox({ action: 'update_autoreply_grant', standingGrantActive: 'true' })
    await inbox({ action: 'create_rule', ruleName: 'Warranty', keywordPattern: 'warranty', actionKind: 'AUTO_REPLY_FAQ', replyTemplate: 'Two years.' })
    expect((await comment()).status).toBe('APPROVED')
    expect((await pause(send('PUT', '/api/automation/pause', { paused: true }))).status).toBe(200)
    expect((await comment()).status).toBe('DRAFTED')
    expect((await pause(send('PUT', '/api/automation/pause', { paused: false }))).status).toBe(200)
    expect((await comment()).status).toBe('APPROVED')
  })
})
