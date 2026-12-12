// B3-01: use the real merchant GET and migrated database. Only session lookup and the database factory are replaced.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const routeFile = '../src/app/api/company/numeric-facts/route.ts'
// Delayed loading lets us validate the migrated fixtures even on the independent red baseline, before a route exists.
async function read() {
  const { GET }: { GET: (request: Request) => Promise<Response> } = await import(routeFile)
  return GET(new Request('https://merchant.example.test/api/company/numeric-facts'))
}

let t: TestDb
const full = randomUUID(),
  filtered = randomUUID(),
  owner = randomUUID(),
  viewer = randomUUID(),
  sales = randomUUID(),
  suspended = randomUUID()
const expected = {
  founded_year: { t: 'number', n: 1998 },
  employee_count: { t: 'number', n: 0 },
  factory_area_sqm: { t: 'number', n: 12.5, unit: 'sqm' },
  production_lines: { t: 'number', n: 3 },
  annual_capacity: { t: 'number', n: 1_200, unit: 'units/year' },
}

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const id of [full, filtered]) {
      await tx.query(
        "INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES ($1,$2,'Factory','Factory','VN','lighting','1.0')",
        [id, 'b3nums-' + id.slice(0, 10)],
      )
    }
    for (const id of [owner, viewer, sales, suspended])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [id, id + '@example.test'])
    for (const id of [full, filtered]) {
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER'),($1,$3,'VIEWER')", [id, owner, viewer])
    }
    await tx.query(
      "INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,'SALES','ACTIVE',NULL),($1,$3,'EDITOR','SUSPENDED',now())",
      [full, sales, suspended],
    )
  })
  type Opts = { unit?: string; subject?: 'BRAND'; status?: 'DRAFT' | 'CONFIRMED'; expires?: 'today' | 'yesterday' | 'tomorrow' }
  const add = async (tenantId: string, key: string, value: unknown, opts: Opts = {}) => {
    const id = randomUUID(),
      status = opts.status ?? 'CONFIRMED'
    await t.db.asTenant({ tenantId, userId: owner, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact(id,tenant_id,subject_type,subject_id,attribute_key,value,unit,origin,status,confirmed_by,confirmed_at)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,'OWNER_INPUT',$8,$9,CASE WHEN $8='CONFIRMED' THEN now() END)`,
        [
          id,
          tenantId,
          opts.subject ?? 'COMPANY',
          opts.subject ? randomUUID() : null,
          key,
          JSON.stringify(value),
          opts.unit ?? null,
          status,
          status === 'CONFIRMED' ? owner : null,
        ],
      )
      // Expiring a formerly valid fact is an allowed transition; timestamps need no sleeps or fixed date.
      if (opts.expires)
        await tx.query("UPDATE fact SET valid_until=(now() AT TIME ZONE 'UTC')::date + $2::int WHERE id=$1", [
          id,
          { today: 0, yesterday: -1, tomorrow: 1 }[opts.expires],
        ])
    })
    return id
  }
  await add(full, 'founded_year', expected.founded_year, { expires: 'tomorrow' })
  await add(full, 'employee_count', expected.employee_count)
  // JSON unit wins over the legacy unit column; use that column only when JSON has none.
  await add(full, 'factory_area_sqm', expected.factory_area_sqm, { unit: 'legacy' })
  await add(full, 'production_lines', expected.production_lines)
  await add(full, 'annual_capacity', { t: 'number', n: 1200 }, { unit: 'units/year' })
  await add(full, 'private_unrelated', { t: 'number', n: 777 })
  await add(filtered, 'employee_count', { t: 'number', n: 999 }, { status: 'DRAFT' })
  await add(filtered, 'factory_area_sqm', { t: 'number', n: 90 }, { expires: 'today' })
  await add(filtered, 'production_lines', { t: 'number', n: 99 }, { expires: 'yesterday' })
  await add(filtered, 'founded_year', { t: 'text', text: 'not a numeric value' })
  await add(filtered, 'annual_capacity', { t: 'number', n: 501 }, { subject: 'BRAND' })
  const old = await add(filtered, 'annual_capacity', { t: 'number', n: 700 })
  await t.db.asTenant({ tenantId: filtered, userId: owner, actor: 'MEMBER' }, (tx) => tx.query("UPDATE fact SET status='SUPERSEDED' WHERE id=$1", [old]))
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

describe('B3-01 merchant GET /api/company/numeric-facts', () => {
  it('returns exactly the five confirmed numeric values and saved units; zero is not missing', async () => {
    currentSession.mockResolvedValue({ tenantId: full, userId: viewer })
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    const res = await read()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ numericFacts: expected })
    expect(asTenant.mock.calls.some(([ctx]) => ctx.actor === 'MEMBER' && ctx.userId === viewer && ctx.tenantId === full && ctx.readOnly === true)).toBe(true)
  })
  it('returns an empty object rather than inventing values, leaking the other tenant, or using expired, historical, draft, other-subject or text facts', async () => {
    currentSession.mockResolvedValue({ tenantId: filtered, userId: viewer })
    const res = await read()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ numericFacts: {} })
  })
  it('requires a session before opening the database', async () => {
    currentSession.mockResolvedValue(null)
    const res = await read()
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ code: 'unauthenticated' })
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    ['sales member', full, sales],
    ['suspended editor', full, suspended],
    ['non-member', filtered, sales],
  ])('does not expose facts to %s', async (_, tenantId, userId) => {
    currentSession.mockResolvedValue({ tenantId, userId })
    const res = await read()
    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ code: 'forbidden' })
  })
})
