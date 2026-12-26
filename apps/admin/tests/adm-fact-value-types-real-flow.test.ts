// B2-01, B2-07, B2-14: yes/no, code, date and one-sided range values are readable in the ledger, and a yes/no or code draft can be corrected.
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
type Row = { id: string; valueDisplay: string; editableText?: string | null; status: string }

describe('fact values that are not plain text or numbers', () => {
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
  const draft = async (key: string, value: unknown) =>
    (
      await sql<{ id: string }>(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, risk_level, status)
         VALUES ($1, 'COMPANY', $2, $3::jsonb, 'OWNER_INPUT', 'LOW', 'DRAFT') RETURNING id::text AS id`,
        [users.boss?.tenantId, key, JSON.stringify(value)],
      )
    )[0]?.id ?? ''
  const request = (path: string, method: string, body: unknown) =>
    new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const patch = (id: string, valueText: string) =>
    edit(request(`/api/merchant/facts/${id}`, 'PATCH', { valueText }), { params: Promise.resolve({ factId: id }) })
  const stored = async (id: string) => (await sql('SELECT value, status FROM fact WHERE id = $1', [id]))[0]
  const row = async (id: string) => {
    const res = await list(new Request(`${ORIGIN}/api/merchant/facts`))
    expect(res.status).toBe(200)
    return ((await res.json()) as { items: Row[] }).items.find((item) => item.id === id)
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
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
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  // The buyer site already writes these values this way (formatBuyerFactValue).
  it.each([
    ['boolean true', { t: 'boolean', b: true }, 'Yes'],
    ['boolean false', { t: 'boolean', b: false }, 'No'],
    ['code', { t: 'enum', code: 'ip65' }, 'ip65'],
    ['date', { t: 'date', date: '2031-05-20' }, '2031-05-20'],
    ['range with a minimum only', { t: 'range', min: 15, unit: 'd' }, '>= 15 d'],
    ['range with a maximum only', { t: 'range', max: 30, unit: 'd' }, '<= 30 d'],
  ])('the ledger shows a %s as a value, not as stored JSON', async (_name, value, shown) => {
    as('boss')
    const id = await draft('display_check', value)
    expect((await row(id))?.valueDisplay).toBe(shown)
  })

  it('a yes/no draft can be corrected, and what the edit field starts with can be saved back', async () => {
    as('boss')
    const id = await draft('oem_odm_supported', { t: 'boolean', b: true })
    const start = (await row(id))?.editableText
    expect(start).toEqual(expect.any(String))
    expect((await patch(id, start as string)).status).toBe(200)
    expect(await stored(id)).toEqual({ value: { t: 'boolean', b: true }, status: 'DRAFT' })

    for (const [typed, b] of [
      ['No', false],
      ['yes', true],
      ['否', false],
      ['是', true],
    ] as const) {
      expect((await patch(id, typed)).status, typed).toBe(200)
      expect(await stored(id), typed).toEqual({ value: { t: 'boolean', b }, status: 'DRAFT' })
    }
    // anything else must not silently become "no"
    const refused = await patch(id, 'maybe')
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ error: 'invalid_input' })
    expect(await stored(id)).toEqual({ value: { t: 'boolean', b: true }, status: 'DRAFT' })
  })

  it('a code draft can be corrected and stays a code', async () => {
    as('boss')
    const id = await draft('ip_rating', { t: 'enum', code: 'ip65' })
    expect((await row(id))?.editableText).toBe('ip65')
    expect((await patch(id, 'IP66')).status).toBe(200)
    expect(await stored(id)).toEqual({ value: { t: 'enum', code: 'ip66' }, status: 'DRAFT' })
    expect((await patch(id, 'dust & water')).status).toBe(400)
    expect(await stored(id)).toEqual({ value: { t: 'enum', code: 'ip66' }, status: 'DRAFT' })
  })

  it('only a permitted member of the same workspace can correct it, each correction is logged, and a confirmed value is frozen', async () => {
    const id = await draft('sample_available', { t: 'boolean', b: true })
    for (const [name, status, error] of [
      ['sales', 403, 'forbidden'],
      ['other', 404, 'not_found'],
    ] as const) {
      as(name)
      const res = await patch(id, 'No')
      expect(res.status, name).toBe(status)
      expect(await res.json(), name).toMatchObject({ error })
    }
    expect(await stored(id)).toEqual({ value: { t: 'boolean', b: true }, status: 'DRAFT' })
    as('other')
    expect(await row(id)).toBeUndefined()

    as('boss')
    expect((await patch(id, 'No')).status).toBe(200)
    expect(await sql("SELECT actor_id::text AS actor, metadata FROM audit_log WHERE action = 'fact.edit' AND target_id = $1", [id])).toEqual([
      { actor: users.boss?.userId, metadata: { from: { t: 'boolean', b: true }, to: { t: 'boolean', b: false } } },
    ])
    const ok = await confirm(request(`/api/merchant/facts/${id}/confirm`, 'POST', {}), { params: Promise.resolve({ factId: id }) })
    expect(ok.status).toBe(200)
    expect((await patch(id, 'Yes')).status).toBe(404)
    expect(await stored(id)).toEqual({ value: { t: 'boolean', b: false }, status: 'CONFIRMED' })
  })
})
