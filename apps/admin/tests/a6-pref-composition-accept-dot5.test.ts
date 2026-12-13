// A6-04/05 + R-071: persistence and inheritance across three real handlers, not a timed dispatch or delivery test.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as setTimers } from '../src/app/api/notifications/inquiry-escalation/route'
import { GET as readPreference } from '../src/app/api/notifications/preferences/effective/route'
import { POST as setQuiet } from '../src/app/api/notifications/quiet-hours/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const base = origin + '/api/notifications/'
let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(fixture.db)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

async function seed() {
  const a = randomUUID(),
    b = randomUUID(),
    user = randomUUID(),
    ownerB = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,'A','甲','MY','lighting','1.0','ACTIVE'),($3,$4,'B','乙','MY','lighting','1.0','ACTIVE')`,
      [a, 'pref-' + a.slice(0, 12), b, 'pref-' + b.slice(0, 12)],
    )
    await tx.query(`INSERT INTO user_account(id,email,display_name,time_zone) VALUES ($1,$2,'Member','Asia/Kathmandu'),($3,$4,'Owner','UTC')`, [
      user,
      user + '@example.test',
      ownerB,
      ownerB + '@example.test',
    ])
    await tx.query(
      `INSERT INTO membership(tenant_id,user_id,role,status)
       VALUES ($1,$3,'OWNER','ACTIVE'),($2,$3,'VIEWER','ACTIVE'),($2,$4,'OWNER','ACTIVE')`,
      [a, b, user, ownerB],
    )
    await tx.query(
      `INSERT INTO notification_pref(tenant_id,user_id,event_type,quiet_start_minute,quiet_end_minute,channels,digest)
       VALUES ($1,NULL,'*',1327,426,ARRAY['WEB_PUSH'],true),($2,NULL,'*',1310,395,ARRAY['EMAIL'],true),($1,$3,'*',NULL,NULL,'{}',false)`,
      [a, b, user],
    )
  })
  return { a, b, user }
}

async function check(response: Response, status: number, expected: unknown) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(await response.json()).toEqual(expected)
}
function post(path: string, input: unknown) {
  return new Request(base + path, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(input) })
}
async function read(tenantId: string, userId: string, preference: unknown) {
  const asTenant = vi.fn(fixture.db.asTenant.bind(fixture.db))
  getDb.mockResolvedValueOnce({ asTenant })
  await check(await readPreference(new Request(base + 'preferences/effective?eventType=inquiry.unattended')), 200, { preference })
  expect(asTenant.mock.calls.length).toBeGreaterThan(0)
  for (const [ctx] of asTenant.mock.calls) expect(ctx).toMatchObject({ tenantId, userId, actor: 'MEMBER', readOnly: true })
}

it.each(['timers first', 'quiet hours first'])('keeps the two preference scopes independent across a tenant switch: %s', async (order) => {
  const { a, b, user } = await seed()
  const inherited = { channels: [], digest: false, quietStartMinute: 1327, quietEndMinute: 426, timeZone: 'Asia/Kathmandu' }
  const overridden = { ...inherited, quietStartMinute: 1260, quietEndMinute: 360 }
  const timers = () => setTimers(post('inquiry-escalation', { remindMinutes: 7, escalateMinutes: 34 }))
  const quiet = { startHour: 21, endHour: 6 }
  const clear = { startHour: null, endHour: null }
  currentSession.mockResolvedValue({ tenantId: a, userId: user })
  await read(a, user, inherited)
  if (order === 'timers first') {
    await check(await timers(), 200, { changed: true })
    await read(a, user, inherited)
  }
  await check(await setQuiet(post('quiet-hours', quiet)), 200, quiet)
  await read(a, user, overridden)
  if (order === 'quiet hours first') await check(await timers(), 200, { changed: true })
  await read(a, user, overridden)

  currentSession.mockResolvedValue({ tenantId: b, userId: user })
  await check(await timers(), 403, { code: 'forbidden' })
  await read(b, user, { channels: ['EMAIL'], digest: true, quietStartMinute: 1310, quietEndMinute: 395, timeZone: 'Asia/Kathmandu' })

  currentSession.mockResolvedValue({ tenantId: a, userId: user })
  await read(a, user, overridden)
  await check(await setQuiet(post('quiet-hours', clear)), 200, clear)
  await read(a, user, inherited)
  await check(await timers(), 200, { changed: false })

  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const defaults = await tx.query(
      `SELECT tenant_id, inquiry_remind_minutes AS remind, inquiry_escalate_minutes AS escalate, channels, digest
       FROM notification_pref WHERE tenant_id IN ($1,$2) AND user_id IS NULL AND event_type='*' ORDER BY tenant_id=$1 DESC`,
      [a, b],
    )
    expect(defaults.rows).toEqual([
      { tenant_id: a, remind: 7, escalate: 34, channels: ['WEB_PUSH'], digest: true },
      { tenant_id: b, remind: null, escalate: null, channels: ['EMAIL'], digest: true },
    ])
    const audit = await tx.query(
      `SELECT tenant_id,actor_id,action,count(*)::int AS n FROM audit_log
       WHERE tenant_id IN ($1,$2) AND action LIKE 'notification.%' GROUP BY tenant_id,actor_id,action ORDER BY action`,
      [a, b],
    )
    expect(audit.rows).toEqual([
      { tenant_id: a, actor_id: user, action: 'notification.inquiry_escalation.update', n: 1 },
      { tenant_id: a, actor_id: user, action: 'notification.quiet_hours_updated', n: 2 },
    ])
    const effects = await tx.query(
      `SELECT (SELECT count(*)::int FROM notification WHERE tenant_id IN ($1,$2)) AS notices,
              (SELECT count(*)::int FROM notification_delivery WHERE tenant_id IN ($1,$2)) AS deliveries,
              (SELECT count(*)::int FROM event_outbox WHERE tenant_id IN ($1,$2) AND type='inquiry.unattended') AS reminders,
              (SELECT count(*)::int FROM usage_charge WHERE tenant_id IN ($1,$2)) AS charges,
              (SELECT count(*)::int FROM wallet_ledger WHERE tenant_id IN ($1,$2)) AS ledger`,
      [a, b],
    )
    expect(effects.rows).toEqual([{ notices: 0, deliveries: 0, reminders: 0, charges: 0, ledger: 0 }])
  })
})
