// G1-04: exercise the merchant HTTP handler, original migrations and member role. Only the session lookup and database factory are injected.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/analytics/top-products/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (n: number) => `71ab0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [a, b, emptyTenant, pausedTenant] = [id(101), id(102), id(103), id(104)]
const [owner, otherOwner, editor, former] = [id(201), id(202), id(203), id(204)]
const url = 'https://admin.example.test/api/analytics/top-products'
let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  const start = "(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')"
  await t.admin.exec(`
    SELECT analytics_event_create_partition(((now() AT TIME ZONE 'UTC')::date - 31));
    SELECT analytics_event_create_partition(((now() AT TIME ZONE 'UTC')::date - 15));
    SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date);
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES ('${a}','g1-top-a','A','A','SG','lighting','1.0','ACTIVE'),
           ('${b}','g1-top-b','B','B','SG','lighting','1.0','ACTIVE'),
           ('${emptyTenant}','g1-top-empty','E','E','SG','lighting','1.0','ACTIVE'),
           ('${pausedTenant}','g1-top-paused','P','P','SG','lighting','1.0','SUSPENDED');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${owner}','g1-top-owner@example.test','O'), ('${otherOwner}','g1-top-owner-b@example.test','B'),
      ('${editor}','g1-top-editor@example.test','E'), ('${former}','g1-top-former@example.test','F');
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${a}','${owner}','OWNER','ACTIVE',NULL), ('${b}','${otherOwner}','OWNER','ACTIVE',NULL),
      ('${emptyTenant}','${owner}','OWNER','ACTIVE',NULL), ('${pausedTenant}','${owner}','OWNER','ACTIVE',NULL),
      ('${a}','${editor}','EDITOR','ACTIVE',NULL), ('${a}','${former}','ADMIN','SUSPENDED',now());
    INSERT INTO analytics_event(tenant_id,occurred_at,event_type,product_id,visitor_hash,page_path,referrer_host)
    SELECT tenant_id::uuid,stamp,event_type,product::uuid,repeat('b',64),'/synthetic-item','synthetic.example'
      FROM (VALUES
        ('${a}', ${start} - interval '30 days', 'PRODUCT_VIEW', '${id(4)}'),
        ('${a}', ${start} - interval '1 microsecond', 'PRODUCT_VIEW', '${id(4)}'),
        ('${a}', ${start} - interval '30 days 1 microsecond', 'PRODUCT_VIEW', '${id(4)}'),
        ('${a}', ${start}, 'PRODUCT_VIEW', '${id(4)}'),
        ('${a}', ${start} - interval '1 hour', 'PAGE_VIEW', '${id(4)}'),
        ('${b}', ${start} - interval '1 hour', 'PRODUCT_VIEW', '${id(4)}')
      ) AS fixtures(tenant_id,stamp,event_type,product);
    INSERT INTO analytics_event(tenant_id,occurred_at,event_type,product_id,visitor_hash,page_path)
    SELECT '${a}',${start} - interval '90 minutes','PRODUCT_VIEW',('71ab0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,repeat('c',64),'/p'
      FROM generate_series(1,12) n ORDER BY n DESC;
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

const req = (query = '') => GET(new Request(url + query))
async function error(res: Response, status: number, code: string) {
  expect(res.status).toBe(status)
  expect(res.headers.get('cache-control')).toContain('private')
  expect(res.headers.get('cache-control')).toContain('no-store')
  expect(await res.json()).toEqual({ code })
}

describe('G1-04 stored top products', () => {
  it('returns at most 10 actual product IDs, counting only tenant product views across the 30 completed UTC days, with stable ties', async () => {
    currentSession.mockResolvedValue({ tenantId: a, userId: owner })
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    const res = await req()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('private')
    expect(res.headers.get('cache-control')).toContain('no-store')
    const tail = [1, 2, 3, 5, 6, 7, 8, 9, 10].map((n) => ({ productId: id(n), views: '1' }))
    expect(await res.json()).toEqual({ products: [{ productId: id(4), views: '3' }, ...tail] })
    expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ tenantId: a, userId: owner, actor: 'MEMBER', readOnly: true })
  })
  it('does not synthesize products for an empty tenant and does not require the product to remain in the catalog', async () => {
    currentSession.mockResolvedValue({ tenantId: emptyTenant, userId: owner })
    expect(await (await req()).json()).toEqual({ products: [] })
    currentSession.mockResolvedValue({ tenantId: b, userId: otherOwner })
    expect(await (await req()).json()).toEqual({ products: [{ productId: id(4), views: '1' }] })
  })
  it('requires the session before opening the database', async () => {
    currentSession.mockResolvedValue(null)
    await error(await req(), 401, 'unauthenticated')
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    ['editor', a, editor],
    ['suspended member', a, former],
    ['suspended tenant', pausedTenant, owner],
    ['nonmember', b, owner],
  ])('refuses %s using canonical membership', async (_, tenantId, userId) => {
    currentSession.mockResolvedValue({ tenantId, userId, role: 'OWNER' })
    await error(await req(), 403, 'forbidden')
  })
  it('does not permit a query to select another tenant or period', async () => {
    currentSession.mockResolvedValue({ tenantId: a, userId: owner })
    await error(await req(`?tenantId=${b}&days=1`), 400, 'invalid_input')
  })
  it('redacts unexpected infrastructure errors', async () => {
    currentSession.mockResolvedValue({ tenantId: a, userId: owner })
    getDb.mockRejectedValue(new Error('private synthetic fixture connection'))
    await error(await req(), 503, 'external_unavailable')
  })
})
