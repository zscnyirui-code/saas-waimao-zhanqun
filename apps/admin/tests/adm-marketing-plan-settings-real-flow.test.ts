// Page item #52 /marketing/plans: create, change and stop the posting plan; it survives a reload. Real route handlers,
// migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const stubs = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: stubs.getDb }))
vi.mock('@/server/session', () => ({ currentSession: stubs.session }))

import { GET, PUT } from '@/app/api/merchant/content-plan/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#52 posting plan', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => stubs.session.mockResolvedValue(who[name])
  const read = async () => {
    const res = await GET()
    return { status: res.status, body: await res.json() }
  }
  const save = (body: unknown, origin = ORIGIN) =>
    PUT(
      new Request(`${ORIGIN}/api/merchant/content-plan`, {
        method: 'PUT',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const plan = { weeklyFrequency: { LINKEDIN: 3 }, avoidTopics: ['prices'], blackoutDates: ['2026-10-01'] }

  beforeAll(async () => {
    tdb = await createTestDb()
    stubs.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, slug, role] of [
        ['owner', 'acme', 'OWNER'],
        ['sales', 'acme', 'SALES'],
        ['other', 'other', 'OWNER'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@acme.test`])
        const row = await tx.query<{ tenantId: string; userId: string }>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
            WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
          [slug, `${name}@acme.test`, role],
        )
        who[name as string] = row.rows[0] as { tenantId: string; userId: string }
      }
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('is created, changed and stopped, and each state reads back', async () => {
    as('owner')
    expect(await read()).toEqual({ status: 200, body: { setting: null, connectedAccounts: 0 } })
    expect((await save(plan)).status).toBe(200)
    expect((await read()).body.setting).toEqual(plan)
    const edited = { weeklyFrequency: { LINKEDIN: 1, X: 5 }, avoidTopics: [], blackoutDates: ['2026-12-25', '2026-10-01'] }
    expect((await save(edited)).status).toBe(200)
    expect((await read()).body.setting).toEqual({ ...edited, blackoutDates: ['2026-10-01', '2026-12-25'] })
    const stopped = { ...plan, weeklyFrequency: { LINKEDIN: 0, X: 0 } }
    await save(stopped)
    expect((await read()).body.setting).toEqual(stopped)
  })

  it('refuses bad values, another origin and a role without the right', async () => {
    as('owner')
    expect((await save({ ...plan, weeklyFrequency: { LINKEDIN: 22 } })).status).toBe(400)
    expect((await save({ ...plan, blackoutDates: ['2026-02-30'] })).status).toBe(400)
    expect((await save(plan, 'https://evil.test')).status).toBe(403)
    as('sales')
    expect((await read()).status).toBe(403)
    expect((await save(plan)).status).toBe(403)
  })

  it('keeps each workspace to its own plan', async () => {
    as('other')
    expect((await read()).body.setting).toBeNull()
    await save({ weeklyFrequency: { THREADS: 2 }, avoidTopics: [], blackoutDates: [] })
    as('owner')
    expect((await read()).body.setting.weeklyFrequency).toEqual({ LINKEDIN: 0, X: 0 })
  })
})
