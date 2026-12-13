// A6-01: a verification record is not reachability or permission to send.
// Only synthetic rows; push subscriptions are separate from off-site bindings.
import type { Db, Tx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (kind: number, n: number) => `a601000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tenant: number, user: number) => ({ tenantId: key(1, tenant), userId: key(2, user) })
const repository = () => import('@platform/db-repositories/notification-binding-status')
let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, status] of ['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CLOSED'].entries()) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
   VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [key(1, i + 1), 'a6-binding-' + i, status],
      )
    }
    for (const n of [1, 2, 3, 4]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'private-fixture-user')", [
        key(2, n),
        'private-fixture-' + n + '@example.test',
      ])
    }
    for (const [tn, un] of [
      [1, 1],
      [1, 2],
      [1, 3],
      [1, 4],
      [2, 1],
      [3, 1],
      [4, 1],
    ] as const) {
      await tx.query(
        `INSERT INTO membership(tenant_id,user_id,role,status,suspended_at)
    VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)`,
        [key(1, tn), key(2, un), un === 2 ? 'OWNER' : 'VIEWER', un === 4 ? 'SUSPENDED' : 'ACTIVE'],
      )
    }
    for (const [i, [tn, un, channel, verified]] of (
      [
        [1, 1, 'ZALO', false],
        [1, 1, 'WHATSAPP', true],
        [1, 1, 'WECHAT', false],
        [1, 1, 'TELEGRAM', true],
        [1, 1, 'EMAIL', false],
        [1, 2, 'EMAIL', true],
        [2, 1, 'WECHAT', true],
        [1, 4, 'TELEGRAM', true],
        [3, 1, 'TELEGRAM', true],
        [4, 1, 'TELEGRAM', true],
      ] as const
    ).entries()) {
      await tx.query(
        `INSERT INTO notification_binding(id,tenant_id,user_id,channel,address,verified_at)
    VALUES($1,$2,$3,$4,$5,CASE WHEN $6::boolean THEN timestamptz '2026-12-01 01:02:03+00' END)`,
        [key(3, i), key(1, tn), key(2, un), channel, 'private-fixture-address-' + i, verified],
      )
    }
    await tx.query(
      `INSERT INTO push_subscription(tenant_id,user_id,endpoint_hash,subscription_enc,device_label)
   VALUES ($1,$2,decode(repeat('aa',32),'hex'),decode('1234','hex'),'private-fixture-device')`,
      [key(1, 1), key(2, 3)],
    )
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30000)

const admin = () => createDb(t.appDriver, { entry: 'admin' })
const status = (channel: string, verificationRecorded: boolean) => ({ channel, verificationRecorded })

// Inspect only the rows crossing the real SQL boundary. No substitution for the MEMBER transaction.
function observed(db: Db): Db {
  return {
    ...db,
    asTenant(ctx, fn) {
      return db.asTenant(ctx, (tx) => {
        const query: Tx['query'] = async <R>(sql: string, params?: readonly unknown[]) => {
          const result = await tx.query<R>(sql, params)
          expect(JSON.stringify(result.rows)).not.toMatch(/private-fixture-|a6010003-|2026-12-01[ T]01:02:03|subscription_enc|endpoint_hash|device_label/)
          return result
        }
        return fn({ ...tx, query })
      })
    },
  }
}
it('projects only the five persisted channels and verification booleans, ordered by channel, in a read-only MEMBER transaction', async () => {
  const { listMemberNotificationBindingStatus: list } = await repository()
  const db = observed(admin())
  const spy = vi.spyOn(db, 'asTenant')
  const viewer = member(1, 1)
  const expected = [status('EMAIL', false), status('TELEGRAM', true), status('WECHAT', false), status('WHATSAPP', true), status('ZALO', false)]
  expect(await list(db, viewer)).toStrictEqual(expected)
  expect(await list(db, viewer)).toStrictEqual(expected)
  expect(spy).toHaveBeenCalled()
  for (const [ctx] of spy.mock.calls) expect(ctx).toMatchObject({ ...viewer, actor: 'MEMBER', readOnly: true })
})
it('separates another member and another tenant, and returns an empty list for an authorized push-only member', async () => {
  const { listMemberNotificationBindingStatus: list } = await repository()
  const db = observed(admin())
  expect(await list(db, member(1, 2))).toStrictEqual([status('EMAIL', true)])
  expect(await list(db, member(2, 1))).toStrictEqual([status('WECHAT', true)])
  expect(await list(db, member(1, 3))).toStrictEqual([])
})
it('rejects absent and suspended memberships and suspended or closed tenants, rather than returning empty success', async () => {
  const { listMemberNotificationBindingStatus: list } = await repository()
  const db = admin()
  for (const ctx of [member(2, 2), member(1, 4), member(3, 1), member(4, 1)]) {
    await expect(list(db, ctx)).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
  }
})
it('rejects malformed identity inputs before opening a tenant transaction', async () => {
  const { listMemberNotificationBindingStatus: list } = await repository()
  const db = admin()
  const spy = vi.spyOn(db, 'asTenant')
  const ctx = member(1, 1)
  for (const bad of [
    { ...ctx, tenantId: 'invalid' },
    { ...ctx, userId: 'invalid' },
  ]) {
    await expect(async () => list(db, bad)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
  }
  expect(spy).not.toHaveBeenCalled()
})
