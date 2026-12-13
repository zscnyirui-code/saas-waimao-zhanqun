import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/replies/templates/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (group: number, n: number) => `d307000${group}-0000-4000-8000-${String(n).padStart(12, '0')}`
const [a, b, empty] = [id(1, 1), id(1, 2), id(1, 3)] as const
const [owner, sales, viewer, inactive] = [id(2, 1), id(2, 2), id(2, 3), id(2, 4)] as const
const request = (query = '') => GET(new Request(`http://localhost/api/replies/templates${query}`))
const safe = (r: Response, status: number) => {
  expect(r.status).toBe(status)
  expect(r.headers.get('Cache-Control')).toBe('private, no-store')
}
const metadata = (n: number) => ({
  id: id(3, n),
  name: `Name ${n}`,
  purpose: n % 2 === 0 ? 'QUOTE_FOLLOW_UP' : 'FIRST_REPLY',
  language: n % 2 === 0 ? 'zh-TW' : 'en',
})
let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb()
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${a}','d3-inventory-a','Fiction A','示例甲','SG','lighting','1.0'),
      ('${b}','d3-inventory-b','Fiction B','示例乙','SG','lighting','1.0'),
      ('${empty}','d3-inventory-empty','Fiction C','示例丙','SG','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${owner}','d3-owner@example.test','Owner'),('${sales}','d3-sales@example.test','Sales'),
      ('${viewer}','d3-viewer@example.test','Viewer'),('${inactive}','d3-inactive@example.test','Inactive');
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${a}','${owner}','OWNER','ACTIVE',NULL),('${b}','${owner}','OWNER','ACTIVE',NULL),('${empty}','${owner}','OWNER','ACTIVE',NULL),
      ('${a}','${sales}','SALES','ACTIVE',NULL),('${empty}','${viewer}','VIEWER','ACTIVE',NULL),
      ('${a}','${inactive}','ADMIN','SUSPENDED',now());
    INSERT INTO reply_template (id,tenant_id,name,purpose,language,subject,body,created_by)
      SELECT ('d3070003-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${a}', 'Name '||n,
             CASE WHEN n%2=0 THEN 'QUOTE_FOLLOW_UP' ELSE 'FIRST_REPLY' END,
             CASE WHEN n%2=0 THEN 'zh-TW' ELSE 'en' END,
             'Private subject '||n,'Private content '||n,'${owner}'
        FROM generate_series(51,1,-1) AS n;
    INSERT INTO reply_template (id,tenant_id,name,purpose,language,subject,body,created_by) VALUES
      ('${id(4, 1)}','${b}','B only','OTHER','de','Do not leak subject','Do not leak body','${owner}');
    RESET ROLE;`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: a, userId: sales })
  getDb.mockReset().mockResolvedValue(fixture.db)
})

describe('D3-07 tenant reply template inventory', () => {
  it('pages ascending by id, returning only persisted tenant template metadata, never content or actor IDs', async () => {
    const first = await request()
    safe(first, 200)
    expect(await first.json()).toEqual({ items: Array.from({ length: 50 }, (_, i) => metadata(i + 1)), nextCursor: id(3, 50) })
    const last = await request(`?after=${id(3, 50)}`)
    safe(last, 200)
    expect(await last.json()).toEqual({ items: [metadata(51)], nextCursor: null })
    const tail = await request(`?after=${id(3, 51)}`)
    safe(tail, 200)
    expect(await tail.json()).toEqual({ items: [], nextCursor: null })
  })
  it('uses the session tenant; a query cannot switch the tenant or user', async () => {
    currentSession.mockResolvedValue({ tenantId: b, userId: owner })
    const r = await request(`?tenantId=${a}&userId=${sales}`)
    expect([200, 400]).toContain(r.status)
    expect(r.headers.get('Cache-Control')).toBe('private, no-store')
    if (r.status === 200) expect(await r.json()).toEqual({ items: [{ id: id(4, 1), name: 'B only', purpose: 'OTHER', language: 'de' }], nextCursor: null })
    const actual = await request()
    safe(actual, 200)
    expect(await actual.json()).toEqual({ items: [{ id: id(4, 1), name: 'B only', purpose: 'OTHER', language: 'de' }], nextCursor: null })
  })
  it('does not invent platform default rows for an authorized empty tenant', async () => {
    currentSession.mockResolvedValue({ tenantId: empty, userId: owner })
    const r = await request()
    safe(r, 200)
    expect(await r.json()).toEqual({ items: [], nextCursor: null })
  })
  it('denies a viewer on an empty tenant and an inactive admin or nonmember', async () => {
    for (const [tenantId, userId] of [
      [empty, viewer],
      [a, inactive],
      [b, sales],
    ]) {
      currentSession.mockResolvedValue({ tenantId, userId })
      safe(await request(), 403)
    }
  })
  it('rejects missing session and invalid cursor before querying', async () => {
    safe(await request('?after=not-a-uuid'), 400)
    currentSession.mockResolvedValue(null)
    safe(await request(), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it('does not leak private failure details when storage is unavailable', async () => {
    getDb.mockRejectedValue(new Error('sensitive sample internals'))
    const r = await request()
    safe(r, 503)
    expect(await r.json()).toEqual({ code: 'external_unavailable' })
  })
})
