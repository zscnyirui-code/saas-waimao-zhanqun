// G4-04: explicit configuration only. No real session, external database, mail, or provider.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE } from '../src/app/api/reports/weekly/recipients/[userId]/route'
import * as recipients from '../src/app/api/reports/weekly/recipients/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test',
  endpoint = origin + '/api/reports/weekly/recipients'
const uid = (n: number) => '4a830b21-c947-4621-9513-' + String(n).padStart(12, '0')
const control = uid(1),
  roundtrip = uid(2),
  pages = uid(3),
  other = uid(4),
  onboarding = uid(5),
  paused = uid(6),
  closed = uid(7),
  inactive = uid(8)
const owner = uid(100),
  admin = uid(101),
  member = uid(102),
  suspended = uid(103),
  stranger = uid(104),
  foreignOnly = uid(105)
const many = Array.from({ length: 101 }, (_, i) => uid(1000 + i))
let fx: TestDb
const signIn = (tenantId: string, userId: string = owner) => currentSession.mockResolvedValue({ tenantId, userId, role: 'OWNER' })
const get = (query = '') => {
  const handler = (recipients as { GET?: (request: Request) => Promise<Response> }).GET
  if (!handler) throw new Error('public weekly recipient GET is missing')
  return handler(new Request(endpoint + query))
}
const add = (userId: string) =>
  recipients.POST(new Request(endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }))
const remove = (userId: string) =>
  DELETE(new Request(endpoint + '/' + userId, { method: 'DELETE', headers: { origin } }), { params: Promise.resolve({ userId }) })
const payload = (ids: readonly string[], nextCursor: string | null = null) => ({ items: ids.map((userId) => ({ userId })), nextCursor })
async function body(response: Response, status: number) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

beforeAll(async () => {
  fx = await createTestDb({ engine: process.env.TEST_DB === 'bridge' ? 'bridge' : 'pglite' })
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenantId, status] of [
      [control, 'ACTIVE'],
      [roundtrip, 'ACTIVE'],
      [pages, 'ACTIVE'],
      [other, 'ACTIVE'],
      [onboarding, 'ONBOARDING'],
      [paused, 'SUSPENDED'],
      [closed, 'CLOSED'],
      [inactive, 'ACTIVE'],
    ] as const) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Test','Test','VN','lighting','1.0',$3)",
        [tenantId, 'g4-list-' + tenantId.slice(-4), status],
      )
    }
    const users = [owner, admin, member, suspended, stranger, foreignOnly, ...many]
    await tx.query("INSERT INTO user_account(id,email,display_name) SELECT id,id::text||'@example.test','Synthetic label' FROM unnest($1::uuid[]) u(id)", [
      users,
    ])
    for (const tenantId of [control, roundtrip, pages, other, onboarding, paused, closed, inactive]) {
      await tx.query(
        "INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE'),($1,$3,'ADMIN','ACTIVE'),($1,$4,'VIEWER','ACTIVE')",
        [tenantId, owner, admin, member],
      )
    }
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,'ADMIN','SUSPENDED',now())", [roundtrip, suspended])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'VIEWER')", [other, foreignOnly])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) SELECT $1,id,'VIEWER' FROM unnest($2::uuid[]) u(id)", [pages, many])
    // The insertion order and registration UUIDs must not decide the user-ID cursor or ordering.
    await tx.query('INSERT INTO weekly_report_recipient(tenant_id,user_id,added_by) SELECT $1,id,$2 FROM unnest($3::uuid[]) u(id) ORDER BY id DESC', [
      pages,
      owner,
      many,
    ])
    await tx.query('INSERT INTO weekly_report_recipient(tenant_id,user_id,added_by) VALUES($1,$2,$3),($1,$4,$3)', [other, member, owner, foreignOnly])
  })
}, 120000)
afterAll(async () => {
  await fx?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(fx.db)
})

async function snapshot() {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const settings = await tx.query('SELECT id,tenant_id,user_id,added_by,xmin::text AS version FROM weekly_report_recipient ORDER BY tenant_id,user_id')
    const effects = await tx.query(
      'SELECT (SELECT count(*)::int FROM audit_log) AS audits,(SELECT count(*)::int FROM weekly_report) AS reports,(SELECT count(*)::int FROM workflow_run) AS jobs,(SELECT count(*)::int FROM notification) AS notices,(SELECT count(*)::int FROM notification_delivery) AS deliveries',
    )
    return { settings: settings.rows, effects: effects.rows }
  })
}

describe('G4 current owner lists explicitly registered additional weekly recipients', () => {
  it('control: existing POST and DELETE really add and remove the same fixture registration', async () => {
    signIn(control)
    expect(await body(await add(member), 200)).toEqual({ changed: true })
    expect((await snapshot()).settings).toContainEqual(expect.objectContaining({ tenant_id: control, user_id: member }))
    expect((await remove(member)).status).toBe(204)
    expect((await snapshot()).settings).not.toContainEqual(expect.objectContaining({ tenant_id: control, user_id: member }))
  })

  it('POST → GET → DELETE → GET reflects only the local registration, without the implicit owner or personal fields', async () => {
    signIn(roundtrip)
    expect(await body(await add(member), 200)).toEqual({ changed: true })
    expect(await body(await get(), 200)).toEqual(payload([member]))
    signIn(other)
    expect(await body(await get(), 200)).toEqual(payload([member, foreignOnly]))
    signIn(roundtrip)
    expect((await remove(member)).status).toBe(204)
    expect(await body(await get(), 200)).toEqual(payload([]))
    signIn(other)
    expect(await body(await get(), 200)).toEqual(payload([member, foreignOnly]))
  })

  it('an onboarding owner sees an empty explicit set, not an implicit owner or unregistered active members', async () => {
    signIn(onboarding)
    expect(await body(await get(), 200)).toEqual(payload([]))
  })

  it('lists a still-registered member after suspension; listing configuration is not a delivery decision', async () => {
    signIn(inactive)
    expect(await body(await add(member), 200)).toEqual({ changed: true })
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id=$1 AND user_id=$2", [inactive, member])
    })
    const before = await snapshot()
    expect(await body(await get(), 200)).toEqual(payload([member]))
    expect(await snapshot()).toEqual(before)
  })

  it('paginates in ascending user UUID order with no duplicate or omitted boundary, stable replay, no writes or side effects', async () => {
    signIn(pages)
    const before = await snapshot()
    const first = await body(await get(), 200)
    expect(first).toEqual(payload(many.slice(0, 50), many[49]))
    expect(await body(await get(), 200)).toEqual(first)
    const second = await body(await get('?after=' + first.nextCursor), 200)
    expect(second).toEqual(payload(many.slice(50, 100), many[99]))
    expect(await body(await get('?after=' + second.nextCursor), 200)).toEqual(payload(many.slice(100)))
    // Exactly fifty remain: a full final page does not advertise a nonexistent next page.
    expect(await body(await get('?after=' + many[50]), 200)).toEqual(payload(many.slice(51)))
    expect(await body(await get('?after=' + many[100]), 200)).toEqual(payload([]))
    expect(await snapshot()).toEqual(before)
  })

  it('does not accept asserted owner role, inactive tenant or unrelated identity; even errors stay private', async () => {
    const before = await snapshot()
    currentSession.mockResolvedValue(null)
    expect(await body(await get(), 401)).toEqual({ code: 'unauthenticated' })
    for (const [tenantId, userId] of [
      [roundtrip, admin],
      [roundtrip, member],
      [roundtrip, suspended],
      [roundtrip, stranger],
      [paused, owner],
      [closed, owner],
    ] as const) {
      signIn(tenantId, userId)
      expect(await body(await get(), 403)).toEqual({ code: 'forbidden' })
    }
    expect(await snapshot()).toEqual(before)
  })

  it('rejects invalid or repeated cursors, client-controlled limits, and identity overrides', async () => {
    signIn(onboarding)
    for (const query of ['?after=', '?after=not-a-uuid', '?after=' + owner + '&after=' + member, '?limit=1000', '?tenantId=' + other, '?userId=' + owner]) {
      expect(await body(await get(query), 400)).toEqual({ code: 'invalid_input' })
    }
  })
})
