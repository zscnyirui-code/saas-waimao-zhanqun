// G1-03/G1-05 merchant traffic sources: only inject the session lookup and actual test database factory.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/analytics/traffic-sources/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => `719a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [a, b, empty, inactive] = [1, 2, 3, 4].map(id)
const [owner, admin, suspended, outsider] = [10, 11, 12, 13].map(id)
const request = (query = '') => GET(new Request(`https://admin.example.test/api/analytics/traffic-sources${query}`))
let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  const cutoff = "(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')"
  await t.admin.exec(`
    SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date - 31);
    SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date - 14);
    SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date);
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,time_zone) VALUES
    ('${a}','g1-source-a','Synthetic A','A','SG','lighting','1.0','ACTIVE','Pacific/Auckland'),
    ('${b}','g1-source-b','Synthetic B','B','SG','lighting','1.0','ACTIVE','America/Los_Angeles'),
    ('${empty}','g1-source-empty','Empty','E','SG','lighting','1.0','ACTIVE','UTC'),
    ('${inactive}','g1-source-inactive','Inactive','I','SG','lighting','1.0','ONBOARDING','UTC');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${owner}','g1-source-owner@example.test','Owner'), ('${admin}','g1-source-admin@example.test','Admin'),
      ('${suspended}','g1-source-susp@example.test','Former'), ('${outsider}','g1-source-other@example.test','Other');
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${a}','${owner}','OWNER','ACTIVE',NULL),('${b}','${owner}','OWNER','ACTIVE',NULL),
      ('${empty}','${owner}','OWNER','ACTIVE',NULL),('${inactive}','${owner}','OWNER','ACTIVE',NULL),
      ('${a}','${admin}','ADMIN','ACTIVE',NULL),('${a}','${suspended}','EDITOR','SUSPENDED',now());
    INSERT INTO analytics_event(tenant_id,occurred_at,event_type,channel,visitor_hash,page_path,referrer_host,utm)
    SELECT tenant_id::uuid,${cutoff} + offset_time::interval,evt,chan,repeat('d',64),'/fixture-only',
           CASE WHEN chan='DIRECT' THEN NULL ELSE 'private.fixture.test' END,
           '{"source":"hidden-fixture","medium":"paid","campaign":"source-is-not-a-channel"}'::jsonb
      FROM (VALUES
        ('${a}','-30 days','PAGE_VIEW','REFERRAL'),
        ('${a}','-1 microsecond','PAGE_VIEW','REFERRAL'),
        ('${a}','-1 day','PAGE_VIEW','REFERRAL'),
        ('${a}','-1 day','PAGE_VIEW','DIRECT'), ('${a}','-1 day','PAGE_VIEW','DIRECT'),
        ('${a}','-2 days','PAGE_VIEW','EMAIL'), ('${a}','-5 days','PAGE_VIEW','EMAIL'),
        ('${a}','-8 days','PAGE_VIEW','PAID'), ('${a}','-8 days','PAGE_VIEW','ORGANIC_SEARCH'),
        ('${a}','-15 days','PAGE_VIEW','SOCIAL'), ('${a}','-22 days','PAGE_VIEW','OTHER'),
        ('${a}','-30 days -1 microsecond','PAGE_VIEW','DIRECT'), ('${a}','0 seconds','PAGE_VIEW','PAID'),
        ('${a}','-2 days','FORM_START','OTHER'), ('${a}','-1 day','WHATSAPP_CLICK','SOCIAL'),
        ('${b}','-1 day','PAGE_VIEW','OTHER')
      ) AS s(tenant_id,offset_time,evt,chan);
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: a, userId: owner })
  getDb.mockReset().mockResolvedValue(t.db)
})

function privateCache(r: Response) {
  expect(r.headers.get('cache-control')).toContain('private')
  expect(r.headers.get('cache-control')).toContain('no-store')
}
async function error(r: Response, status: number, code: string) {
  expect(r.status).toBe(status)
  privateCache(r)
  expect(await r.json()).toEqual({ code })
}

describe('G1 read stored page views by canonical source', () => {
  it('counts page views only, across exactly thirty completed UTC days, without inferring channels from metadata, deduplicating people or returning raw identifiers', async () => {
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    const r = await request()
    expect(r.status).toBe(200)
    privateCache(r)
    expect(await r.json()).toEqual({
      sources: [
        { channel: 'REFERRAL', views: '3' },
        { channel: 'DIRECT', views: '2' },
        { channel: 'EMAIL', views: '2' },
        { channel: 'ORGANIC_SEARCH', views: '1' },
        { channel: 'OTHER', views: '1' },
        { channel: 'PAID', views: '1' },
        { channel: 'SOCIAL', views: '1' },
      ],
    })
    expect(asTenant).toHaveBeenCalledTimes(1)
    expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ tenantId: a, userId: owner, actor: 'MEMBER', readOnly: true })
  })
  it('scopes stored results to the current tenant, without padding missing buckets or fabricating data for an empty tenant', async () => {
    currentSession.mockResolvedValue({ tenantId: b, userId: owner })
    expect(await (await request()).json()).toEqual({ sources: [{ channel: 'OTHER', views: '1' }] })
    currentSession.mockResolvedValue({ tenantId: empty, userId: owner })
    expect(await (await request()).json()).toEqual({ sources: [] })
  })
  it.each([
    ['non-owner admin', a, admin],
    ['suspended member', a, suspended],
    ['no membership', b, outsider],
    ['inactive tenant', inactive, owner],
  ])('forbids %s despite a claimed role in the session object', async (_, tenantId, userId) => {
    currentSession.mockResolvedValue({ tenantId, userId, role: 'OWNER' })
    await error(await request(), 403, 'forbidden')
  })
  it('rejects a missing session before opening a database', async () => {
    currentSession.mockResolvedValue(null)
    await error(await request(), 401, 'unauthenticated')
    expect(getDb).not.toHaveBeenCalled()
  })
  it('rejects client-controlled scope, interval or raw dimensions before opening a database', async () => {
    for (const q of [`?tenantId=${b}`, '?from=2021-01-01', '?dimension=referrer_host']) await error(await request(q), 400, 'invalid_input')
    expect(getDb).not.toHaveBeenCalled()
  })
  it('does not expose a failed connection or raw analytics details', async () => {
    getDb.mockRejectedValue(new Error('fixture-only private connection message'))
    await error(await request(), 503, 'external_unavailable')
  })
})
