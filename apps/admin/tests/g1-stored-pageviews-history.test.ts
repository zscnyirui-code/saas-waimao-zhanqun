// G1-06: the HTTP handler, real tenant membership/RLS and stored aggregates; all subject data is synthetic.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const tenant = (n: number) => `a1010000-0000-4000-8000-${String(n).padStart(12, '0')}`
const user = (n: number) => `a1020000-0000-4000-8000-${String(n).padStart(12, '0')}`
const today = "(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date"
const max = '9223372036854775807'
let db: TestDb
let days: string[]
async function request() {
  const modulePath = '../src/app/api/analytics/pageviews/route'
  const { GET } = (await import(modulePath)) as { GET(req: Request): Promise<Response> }
  // These parameters and headers do not grant a different tenant or role.
  return GET(
    new Request(`http://localhost/api/analytics/pageviews?tenantId=${tenant(2)}&userId=${user(2)}&days=9999`, {
      headers: { 'X-Tenant-Id': tenant(2), 'X-User-Role': 'OWNER' },
    }),
  )
}
function status(res: Response, code: number) {
  expect(res.status).toBe(code)
  expect(res.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(res.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}
beforeAll(async () => {
  db = await createTestDb({ files: loadMigrations() })
  await db.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
    SELECT ('a1010000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'g1-stored-'||i,'Fixture','Fixture','VN','lighting','1.0',s
    FROM (VALUES (1,'ACTIVE'),(2,'ACTIVE'),(3,'SUSPENDED'),(4,'ACTIVE'),(5,'ONBOARDING'),(6,'CLOSED')) AS q(i,s);
    INSERT INTO user_account(id,email,display_name)
    SELECT ('a1020000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'g1-'||i||'@example.test','User '||i FROM generate_series(1,10) AS i;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(1)}','OWNER','ACTIVE',null),('${tenant(2)}','${user(2)}','OWNER','ACTIVE',null),
      ('${tenant(3)}','${user(1)}','OWNER','ACTIVE',null),('${tenant(4)}','${user(1)}','OWNER','ACTIVE',null),
      ('${tenant(5)}','${user(1)}','OWNER','ACTIVE',null),('${tenant(6)}','${user(1)}','OWNER','ACTIVE',null),
      ('${tenant(1)}','${user(3)}','ADMIN','ACTIVE',null),('${tenant(1)}','${user(4)}','EDITOR','ACTIVE',null),
      ('${tenant(1)}','${user(5)}','SALES','ACTIVE',null),('${tenant(1)}','${user(6)}','FINANCE','ACTIVE',null),
      ('${tenant(1)}','${user(7)}','VIEWER','ACTIVE',null),('${tenant(1)}','${user(8)}','ADMIN','SUSPENDED',now());
    INSERT INTO analytics_daily(tenant_id,day,metric,dimension,dimension_value,value) VALUES
      ('${tenant(1)}',${today}-31,'PAGEVIEWS','TOTAL','',314),('${tenant(1)}',${today}-30,'PAGEVIEWS','TOTAL','',27),
      ('${tenant(1)}',${today}-10,'PAGEVIEWS','TOTAL','',0),('${tenant(1)}',${today}-1,'PAGEVIEWS','TOTAL','','${max}'),
      ('${tenant(1)}',${today},'PAGEVIEWS','TOTAL','',474),('${tenant(1)}',${today}+1,'PAGEVIEWS','TOTAL','',737),
      ('${tenant(1)}',${today}-1,'VISITORS','TOTAL','',828),('${tenant(1)}',${today}-2,'PAGEVIEWS','CHANNEL','SOCIAL',963),
      ('${tenant(2)}',${today}-1,'PAGEVIEWS','TOTAL','',678);
    RESET ROLE;
  `)
  const rows = (await db.admin.query<{ d: string }>(`SELECT (${today} - n)::text AS d FROM unnest(ARRAY[0,1,10,30]) WITH ORDINALITY AS u(n,idx) ORDER BY idx`))
    .rows
  days = rows.map((r) => r.d)
}, 120_000)
afterAll(async () => {
  await db?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: tenant(1), userId: user(1) })
  getDb.mockReset().mockResolvedValue(db.db)
})

describe('GET /api/analytics/pageviews · stored UTC totals for the preceding 30 closed dates plus partial today (owner-approved 2026-12-28, B2)', () => {
  it('uses the database UTC day, preserves bigint and zero, skips gaps and ignores dimensions/other tenants', async () => {
    const asTenant = vi.fn(db.db.asTenant.bind(db.db))
    getDb.mockResolvedValue({ asTenant })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('1993-01-01T00:00:00Z'))
    try {
      const probe = await db.admin.query<{ d: string }>(`SELECT (${today})::text AS d`)
      if (db.engine === 'real') {
        // A separate native server cannot be timed by changing the JS runtime clock.
        expect(probe.rows[0]?.d).not.toBe('1993-01-01')
      } else {
        // The embedded PostgreSQL WASM clock is backed by the JS Date global too.
        expect(probe.rows[0]?.d).toBe('1993-01-01')
        const whenDbClockAlsoMoved = await request()
        status(whenDbClockAlsoMoved, 200)
        expect(await whenDbClockAlsoMoved.json()).toEqual({ items: [] })
        vi.useRealTimers()
      }
      for (let n = 0; n < 2; n++) {
        const res = await request()
        status(res, 200)
        expect(await res.json()).toEqual({
          items: [
            // Today's stored summary (474) is shown as the partial today row,
            // ahead of the 30 closed dates; tomorrow's row stays excluded.
            { day: days[0], pageviews: '474', partial: true },
            { day: days[1], pageviews: max },
            { day: days[2], pageviews: '0' },
            { day: days[3], pageviews: '27' },
          ],
        })
      }
    } finally {
      vi.useRealTimers()
    }
    for (const [ctx] of asTenant.mock.calls) expect(ctx).toMatchObject({ tenantId: tenant(1), userId: user(1), actor: 'MEMBER', readOnly: true })
  })
  it('changes data only when the current session changes, not because the request names another tenant', async () => {
    currentSession.mockResolvedValue({ tenantId: tenant(2), userId: user(2) })
    const res = await request()
    status(res, 200)
    expect(await res.json()).toEqual({ items: [{ day: days[1], pageviews: '678' }] })
  })
  it('returns an empty list for a tenant with no aggregates, not thirty invented zeros', async () => {
    currentSession.mockResolvedValue({ tenantId: tenant(4), userId: user(1) })
    const res = await request()
    status(res, 200)
    expect(await res.json()).toEqual({ items: [] })
  })
  it('requires the session before connecting', async () => {
    currentSession.mockResolvedValue(null)
    status(await request(), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    [1, 2],
    [1, 3],
    [1, 4],
    [1, 5],
    [1, 6],
    [1, 7],
    [1, 8],
    [3, 1],
    [5, 1],
    [6, 1],
  ])('denies tenant/member pair %s/%s', async (t, u) => {
    currentSession.mockResolvedValue({ tenantId: tenant(t), userId: user(u) })
    const res = await request()
    status(res, 403)
    expect(await res.text()).not.toContain('pageviews')
  })
  it('does not leak SQL/connection details in an unavailable response', async () => {
    getDb.mockRejectedValue(new Error('private-database-detail'))
    const res = await request()
    status(res, 503)
    expect(await res.text()).not.toContain('private-database-detail')
  })
  it('shows today realtime PAGE_VIEW count as partial and never double-counts a landed daily summary', async () => {
    await db.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO analytics_event(tenant_id,event_type,visitor_hash,page_path) VALUES
        ('${tenant(1)}','PAGE_VIEW',repeat('a',64),'/'),
        ('${tenant(1)}','PAGE_VIEW',repeat('b',64),'/products'),
        ('${tenant(1)}','PAGE_VIEW',repeat('a',64),'/about'),
        ('${tenant(2)}','PAGE_VIEW',repeat('c',64),'/'),
        ('${tenant(2)}','PAGE_VIEW',repeat('c',64),'/products'),
        ('${tenant(2)}','FORM_START',repeat('c',64),'/contact');
      RESET ROLE;
    `)
    // Tenant 1 already has a stored today summary of 474: realtime events must
    // not be added on top (no 477), the greater stored value stands.
    const res1 = await request()
    status(res1, 200)
    expect((await res1.json()).items[0]).toEqual({ day: days[0], pageviews: '474', partial: true })
    // Tenant 2 has no stored today row: realtime count (2 PAGE_VIEW, the
    // FORM_START excluded) appears as today's partial row above history.
    currentSession.mockResolvedValue({ tenantId: tenant(2), userId: user(2) })
    const res2 = await request()
    status(res2, 200)
    expect(await res2.json()).toEqual({
      items: [
        { day: days[0], pageviews: '2', partial: true },
        { day: days[1], pageviews: '678' },
      ],
    })
  })
})
