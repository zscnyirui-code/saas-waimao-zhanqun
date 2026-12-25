// Page item #64 /onboarding/fact-review: a corrected candidate value is stored and stays unconfirmed until confirmed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))

import { POST as confirm } from '@/app/api/merchant/facts/[factId]/confirm/route'
import { PATCH as edit } from '@/app/api/merchant/facts/[factId]/route'
import { GET as list } from '@/app/api/merchant/facts/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#64 fact review: edit a candidate, then confirm it', () => {
  let tdb: TestDb
  const users: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => {
    who.session = users[name] ?? null
  }
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const draft = async (key: string, value: string) =>
    (
      await sql<{ id: string }>(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, risk_level, status)
         VALUES ($1, 'COMPANY', $2, $3::jsonb, 'OWNER_INPUT', 'LOW', 'DRAFT') RETURNING id::text AS id`,
        [users.boss?.tenantId, key, value],
      )
    )[0]?.id ?? ''
  const patch = (id: string, valueText: string) =>
    edit(
      new Request(`${ORIGIN}/api/merchant/facts/${id}`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ valueText }),
      }),
      { params: Promise.resolve({ factId: id }) },
    )
  const stored = async (id: string) => (await sql('SELECT value, status FROM fact WHERE id = $1', [id]))[0]

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [name, tenant, role] of [
      ['boss', 'acme', 'OWNER'],
      ['sales', 'acme', 'SALES'],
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

  it('reads each draft type back the way it was typed', async () => {
    as('boss')
    for (const [key, value, typed, next] of [
      ['lead_time_days', '{"t":"range","min":15,"max":30,"unit":"d"}', '20-25', { t: 'range', min: 20, max: 25, unit: 'd' }],
      ['export_markets', '{"t":"list","items":["DE","FR"]}', 'DE, IT', { t: 'list', items: ['DE', 'IT'] }],
    ] as const) {
      const id = await draft(key, value)
      expect((await patch(id, typed)).status, key).toBe(200)
      expect(await stored(id)).toEqual({ value: next, status: 'DRAFT' })
      const items = (await (await list(new Request(`${ORIGIN}/api/merchant/facts`))).json()).items as { id: string; editableText: string }[]
      const read = items.find((item) => item.id === id)?.editableText ?? ''
      expect((await patch(id, read)).status, `${key} round trip`).toBe(200)
      expect(await stored(id)).toEqual({ value: next, status: 'DRAFT' })
    }
  })

  it('stores the corrected value, for a permitted member of that workspace only', async () => {
    const id = await draft('employee_count', '{"t":"number","n":40}')
    for (const [name, code] of [
      ['sales', 403],
      ['viewer', 403],
      ['other', 404],
    ] as const) {
      as(name)
      expect((await patch(id, '45')).status, name).toBe(code)
    }
    as('sales')
    expect((await list(new Request(`${ORIGIN}/api/merchant/facts`))).status).toBe(403)
    as('other')
    expect((await (await list(new Request(`${ORIGIN}/api/merchant/facts`))).json()).items).toEqual([])

    as('boss')
    expect((await patch(id, 'about forty')).status).toBe(400)
    expect((await patch(id, '1,045')).status).toBe(200)
    expect(await stored(id)).toEqual({ value: { t: 'number', n: 1045 }, status: 'DRAFT' })
    expect(await sql("SELECT 1 FROM audit_log WHERE action = 'fact.edit' AND target_id = $1", [id])).toHaveLength(1)

    const ok = await confirm(
      new Request(`${ORIGIN}/api/merchant/facts/${id}/confirm`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ factId: id }) },
    )
    expect(ok.status).toBe(200)
    // a confirmed fact is frozen
    expect((await patch(id, '46')).status).toBe(404)
    expect(await stored(id)).toEqual({ value: { t: 'number', n: 1045 }, status: 'CONFIRMED' })
  })
})
