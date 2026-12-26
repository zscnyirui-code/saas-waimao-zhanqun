import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/audit/events/route'
import { buildAuditEventsUrl, DEFAULT_AUDIT_FILTERS, isAuditDateRangeValid } from '../src/app/settings/audit/audit-log-model'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (n: number) => `a5094000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) },
  B = { tenantId: id(2), userId: id(21) }
const endpoint = 'https://merchant.example.test/api/audit/events'
const request = (query: string) => GET(new Request(endpoint + query))

describe('Track 2 #094 audit calendar dates and inclusive UTC filter', () => {
  let fx: TestDb
  let db: Db
  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    await fx.admin.transaction(async (tx) => {
      // Only the isolated fixture may seed synthetic historical timestamps; production
      // always stamps audit creation time. Re-enable the trigger in this same transaction.
      await tx.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_context')
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [s, slug] of [
        [A, 'audit-a'],
        [B, 'audit-b'],
      ] as const) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,$2,$2,'SG','lighting','1.0','ACTIVE')",
          [s.tenantId, slug],
        )
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [s.userId, slug + '@example.test', slug])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE')", [s.tenantId, s.userId])
      }
      for (const [s, num, action, at] of [
        [A, 101, 'fixture.before', '2028-02-28T23:59:59.999Z'],
        [A, 102, 'fixture.start', '2028-02-29T00:00:00Z'],
        [A, 103, 'fixture.end', '2028-02-29T23:59:59.999Z'],
        [A, 104, 'fixture.after', '2028-03-01T00:00:00Z'],
        [B, 105, 'fixture.foreign', '2028-02-29T12:00:00Z'],
      ] as const) {
        await tx.query(
          "INSERT INTO audit_log(id,tenant_id,actor_type,actor_id,action,target_type,created_at) VALUES($1,$2,'USER',$3,$4,'fixture',$5::timestamptz)",
          [id(num), s.tenantId, s.userId, action, at],
        )
      }
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_context')
    })
  }, 180_000)
  afterAll(() => fx?.close())
  it('real authorized GET uses inclusive UTC leap day, actual rows and no foreign tenant data or audit mutation', async () => {
    currentSession.mockResolvedValue(A)
    const query = buildAuditEventsUrl({ ...DEFAULT_AUDIT_FILTERS, dateFrom: '2028-02-29', dateTo: '2028-02-29' })
    const response = await GET(new Request('https://merchant.example.test' + query))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.total).toBe(2)
    expect(body.events.map((x: { id: string; action: string; occurredAt: string }) => [x.id, x.action, x.occurredAt])).toEqual([
      [id(103), 'fixture.end', '2028-02-29T23:59:59.999Z'],
      [id(102), 'fixture.start', '2028-02-29T00:00:00.000Z'],
    ])
    expect(await (await request('?from=2028-02-29&to=2028-02-29')).json()).toEqual(body)
    for (const s of [A, B]) {
      const actual = await db.asTenant({ ...s, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query("SELECT count(*)::int AS count FROM audit_log WHERE tenant_id=$1 AND action LIKE 'fixture.%'", [s.tenantId]),
      )
      expect(actual.rows).toEqual([{ count: s === A ? 4 : 1 }])
    }
  })
  it('invalid supplied date is never dropped or delegated to database casts; malformed, impossible, reversed and duplicate ranges return 400', async () => {
    currentSession.mockResolvedValue(A)
    for (const q of [
      '?from=2027-02-30',
      '?to=2027-02-29',
      '?from=2028-02-30',
      '?from=2027-13-01',
      '?from=2027-00-01',
      '?from=0000-01-01',
      '?from=garbage',
      '?from=',
      '?to=',
      '?from=2028-03-01&to=2028-02-29',
      '?from=2028-02-29&from=2028-03-01',
      '?to=2028-02-29&to=2028-03-01',
    ]) {
      getDb.mockClear()
      const r = await request(q)
      expect(r.status, q).toBe(400)
      expect(await r.json()).toMatchObject({ code: 'invalid_input' })
      expect(getDb).not.toHaveBeenCalled()
    }
    currentSession.mockResolvedValue(null)
    expect((await request('?from=garbage')).status).toBe(401)
    expect(isAuditDateRangeValid({ dateFrom: '2028-02-29', dateTo: '2028-02-29' })).toBe(true)
    expect(isAuditDateRangeValid({ dateFrom: '2027-02-30', dateTo: '' })).toBe(false)
    expect(isAuditDateRangeValid({ dateFrom: '', dateTo: 'garbage' })).toBe(false)
    expect(buildAuditEventsUrl({ ...DEFAULT_AUDIT_FILTERS, dateFrom: 'garbage' })).toBe('/api/audit/events?from=garbage')
  })
})
