// A6-05: a tenant-wide stored threshold pair, not D2 first reply or a trigger to send.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (kind: number, n: number) => `a605000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tn: number, un = 1) => ({ tenantId: key(1, tn), userId: key(2, un) })
const repository = () => import('@platform/db-repositories/notification-inquiry-escalation')
const admin = () => createDb(t.appDriver, { entry: 'admin' })
let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, status] of ['ACTIVE', 'ONBOARDING', 'ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE', 'SUSPENDED', 'CLOSED'].entries()) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
    VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [key(1, i + 1), 'a6-escalation-' + i, status],
      )
    }
    for (const n of [1, 2, 3])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [key(2, n), 'a6-escalation-' + n + '@example.test'])
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'VIEWER')", [key(1, n), key(2, 1)])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [key(1, 1), key(2, 2)])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,'EDITOR','SUSPENDED',now())", [key(1, 1), key(2, 3)])
    // Both extremes are legal independently; a read must not invent an order constraint.
    for (const [n, remind, escalate] of [
      [1, 1440, 1],
      [2, 1, 10080],
      [3, 13, null],
      [4, null, 89],
      [5, null, null],
    ] as const) {
      await tx.query(
        `INSERT INTO notification_pref(tenant_id,user_id,event_type,inquiry_remind_minutes,inquiry_escalate_minutes,digest)
    VALUES ($1,NULL,'*',$2,$3,false)`,
        [key(1, n), remind, escalate],
      )
    }
    // These are valid competing preference tiers but none can define inquiry thresholds.
    await tx.query(
      `INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,quiet_start_minute,quiet_end_minute) VALUES
   ($1,NULL,'inquiry.received',ARRAY['EMAIL'],NULL,NULL),
   ($1,$2,'*',ARRAY['WEB_PUSH'],1320,420),
   ($1,$2,'inquiry.received',ARRAY[]::text[],NULL,NULL),
   ($3,$2,'*',ARRAY['TELEGRAM'],1410,450)`,
      [key(1, 1), key(2, 1), key(1, 6)],
    )
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

const pair = (remindMinutes: number, escalateMinutes: number) => ({ remindMinutes, escalateMinutes })
async function snapshot() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
    ARRAY(SELECT concat(id,':',xmin::text) FROM notification_pref ORDER BY id) AS prefs,
    ARRAY(SELECT concat(id,':',xmin::text) FROM notification ORDER BY id) AS notifications,
    ARRAY(SELECT concat(id,':',xmin::text) FROM notification_delivery ORDER BY id) AS deliveries,
    ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits`)
    ).rows
  })
}

it('returns only the tenant-wide pair for both viewer and owner, keeping independent limits across tenants', async () => {
  const { readTenantInquiryEscalation: read } = await repository()
  const db = admin()
  expect(await read(db, member(1))).toStrictEqual(pair(1440, 1))
  expect(await read(db, member(1, 2))).toStrictEqual(pair(1440, 1))
  expect(await read(db, member(2))).toStrictEqual(pair(1, 10080))
})
it('falls back per column, for a defaults row without timings and for a personal-only tenant', async () => {
  const { readTenantInquiryEscalation: read } = await repository()
  const db = admin()
  expect(await read(db, member(3))).toStrictEqual(pair(13, 30))
  expect(await read(db, member(4))).toStrictEqual(pair(5, 89))
  expect(await read(db, member(5))).toStrictEqual(pair(5, 30))
  expect(await read(db, member(6))).toStrictEqual(pair(5, 30))
})
it('does not create default preferences, notifications or side effects when reading twice as MEMBER', async () => {
  const { readTenantInquiryEscalation: read } = await repository()
  const db = admin()
  const scope = vi.spyOn(db, 'asTenant')
  const ctx = member(6)
  const before = await snapshot()
  expect(await read(db, ctx)).toStrictEqual(pair(5, 30))
  expect(await read(db, ctx)).toStrictEqual(pair(5, 30))
  expect(scope).toHaveBeenCalled()
  for (const [session] of scope.mock.calls) expect(session).toMatchObject({ ...ctx, actor: 'MEMBER', readOnly: true })
  expect(await snapshot()).toStrictEqual(before)
})
it('does not return defaults for non-members, suspended members, or suspended and closed tenants', async () => {
  const { readTenantInquiryEscalation: read } = await repository()
  const db = admin()
  for (const ctx of [member(2, 2), member(1, 3), member(7), member(8)])
    await expect(read(db, ctx)).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
})
it('rejects malformed tenant or user UUIDs as invalid input', async () => {
  const { readTenantInquiryEscalation: read } = await repository()
  const db = admin()
  for (const ctx of [
    { ...member(1), tenantId: 'bad' },
    { ...member(1), userId: 'bad' },
  ]) {
    await expect(async () => read(db, ctx)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
  }
})
