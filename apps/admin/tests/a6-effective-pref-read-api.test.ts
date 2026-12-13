// A6-04: exercise the real merchant GET against a migrated fixture. Only session and DB acquisition are replaced.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const route = '../src/app/api/notifications/preferences/effective/route.ts'
const id = (n: number) => 'a604a604-1111-4111-8111-' + String(n).padStart(12, '0')
const [tenantA, tenantB, member, colleague, suspended] = [id(1), id(2), id(3), id(4), id(5)] as const
const query = '?eventType=inquiry.received'
let t: TestDb

async function read(suffix = query) {
  // Load inside the case so a missing route gives a genuine red entry point after the DB fixture has run.
  const { GET } = await import(route)
  return (await GET(new Request('https://merchant.example.test/api/notifications/preferences/effective' + suffix))) as Response
}

async function check(response: Response, status: number, payload: unknown) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('Cache-Control')).toMatch(/\bno-store\b/i)
  expect(await response.json()).toEqual(payload)
}

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${tenantA}','pref-get-a','A','甲','MY','lighting','1.0'),('${tenantB}','pref-get-b','B','乙','MY','lighting','1.0');
    INSERT INTO user_account(id,email,display_name,time_zone) VALUES
      ('${member}','member@pref.example','Member','Asia/Kathmandu'),('${colleague}','colleague@pref.example','Colleague','Asia/Tokyo'),
      ('${suspended}','suspended@pref.example','Suspended','UTC');
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${tenantA}','${member}','VIEWER'),('${tenantB}','${member}','VIEWER'),('${tenantA}','${colleague}','SALES'),('${tenantA}','${suspended}','EDITOR');
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id='${tenantA}' AND user_id='${suspended}';
    INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,digest,quiet_start_minute,quiet_end_minute) VALUES
      ('${tenantA}',NULL,'*',ARRAY['WEB_PUSH'],true,1327,419),
      ('${tenantA}',NULL,'inquiry.received',ARRAY['EMAIL'],true,NULL,NULL),
      ('${tenantA}','${member}','*',ARRAY['TELEGRAM'],false,NULL,NULL),
      ('${tenantA}','${member}','inquiry.received',ARRAY[]::text[],NULL,NULL,NULL);
    RESET ROLE;`)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: tenantA, userId: member })
  getDb.mockReset().mockResolvedValue(t.db)
})

describe('A6 GET /api/notifications/preferences/effective', () => {
  it('keeps empty channels, false, minute-level overnight quiet hours and member timezone, in a read-only member transaction', async () => {
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    await check(await read(), 200, {
      preference: { channels: [], digest: false, quietStartMinute: 1327, quietEndMinute: 419, timeZone: 'Asia/Kathmandu' },
    })
    expect(asTenant.mock.calls.length).toBeGreaterThan(0)
    for (const [ctx] of asTenant.mock.calls) expect(ctx).toMatchObject({ tenantId: tenantA, userId: member, actor: 'MEMBER', readOnly: true })
  })
  it('uses the requested canonical event and never reads a colleague’s personal rule', async () => {
    await check(await read('?eventType=site.published'), 200, {
      preference: { channels: ['TELEGRAM'], digest: false, quietStartMinute: 1327, quietEndMinute: 419, timeZone: 'Asia/Kathmandu' },
    })
    currentSession.mockResolvedValue({ tenantId: tenantA, userId: colleague })
    await check(await read(), 200, {
      preference: { channels: ['EMAIL'], digest: true, quietStartMinute: 1327, quietEndMinute: 419, timeZone: 'Asia/Tokyo' },
    })
  })
  it('leaves unset fields null without inheriting rules from the same account in another tenant or inventing system defaults', async () => {
    currentSession.mockResolvedValue({ tenantId: tenantB, userId: member })
    await check(await read(), 200, {
      preference: { channels: null, digest: null, quietStartMinute: null, quietEndMinute: null, timeZone: 'Asia/Kathmandu' },
    })
  })
  it('requires an authenticated member', async () => {
    currentSession.mockResolvedValue(null)
    await check(await read(), 401, { code: 'unauthenticated' })
  })
  it.each([
    ['suspended', tenantA, suspended],
    ['not a member', tenantB, colleague],
  ])('denies %s', async (_, tenantId, userId) => {
    currentSession.mockResolvedValue({ tenantId, userId })
    await check(await read(), 403, { code: 'forbidden' })
  })
  it.each([
    ['', 'missing'],
    ['?eventType=', 'empty'],
    ['?eventType=made.up', 'unknown'],
    ['?eventType=quote.viewed', 'existing but not notifiable'],
    [query + '&eventType=inquiry.received', 'duplicate'],
    [query + '&tenantId=' + tenantB, 'tenant override'],
    [query + '&userId=' + colleague, 'member override'],
    [query + '&extra=1', 'unknown query parameter'],
  ])('rejects invalid query %s (%s)', async (suffix) => {
    await check(await read(suffix), 400, { code: 'invalid_input' })
  })
})
