// A6-06: bind dot5's persisted counting contract to the real worker repository, not a test SELECT.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createNotificationReadState } from '../src/notification-read-state.ts'

let t: TestDb
const a = randomUUID(),
  b = randomUUID(),
  first = randomUUID(),
  second = randomUUID()
const repository = () => import('../src/notification-failed-count.ts')

beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await t.admin.exec(`
   SET ROLE app_platform;
   INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
   ('${a}','a6-worker-a','A','甲','VN','lighting','1.0','ACTIVE'),
   ('${b}','a6-worker-b','B','乙','VN','lighting','1.0','ACTIVE');
   INSERT INTO user_account(id,email,display_name) VALUES
   ('${first}','first@example.test','First'),('${second}','second@example.test','Second');
   INSERT INTO membership(tenant_id,user_id,role) VALUES
   ('${a}','${first}','OWNER'),('${a}','${second}','SALES'),('${b}','${first}','OWNER');
   RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

it('counts two recipients of one event; an inbox read is not recovery, a later successful fallback is', async () => {
  const { readAllChannelsFailedCount } = await repository()
  const worker = createDb(t.appDriver, { entry: 'worker' })
  const writes = createDb(t.appDriver, { entry: 'worker' })
  const inbox = createNotificationReadState(createDb(t.appDriver, { entry: 'admin' }))
  const failed = async (tenantId: string, userId: string) => {
    const notificationId = randomUUID(),
      deliveryId = randomUUID()
    await writes.asTenant({ tenantId, actor: 'SYSTEM' }, async (tx) => {
      await tx.query(
        `INSERT INTO notification(id,tenant_id,user_id,template_key,payload,dedupe_key,status)
       VALUES($1,$2,$3,'inquiry.received','{"fixture":true}','one-event','QUEUED')`,
        [notificationId, tenantId, userId],
      )
      await tx.query(
        `INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,idempotency_key,status)
       VALUES($1,$2,$3,'TELEGRAM',$4,'QUEUED')`,
        [deliveryId, tenantId, notificationId, deliveryId],
      )
      await tx.query("UPDATE notification_delivery SET status='FAILED',error_code='SYNTHETIC_FAILURE' WHERE id=$1", [deliveryId])
    })
    return { tenantId, userId, notificationId, deliveryId }
  }
  const one = await failed(a, first)
  const two = await failed(a, second)
  await failed(b, first)
  const scope = vi.spyOn(worker, 'asTenant')
  async function check(tenantId: string, expected: string) {
    scope.mockClear()
    expect(await readAllChannelsFailedCount(worker, tenantId)).toStrictEqual({ failedNotifications: expected })
    expect(scope).toHaveBeenCalled()
    for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ tenantId, actor: 'SYSTEM', readOnly: true })
  }
  await check(a, '2')
  await check(b, '1')
  expect(await inbox.markReadForMember({ tenantId: a, userId: first, notificationId: one.notificationId })).toMatchObject({ id: one.notificationId })
  await check(a, '2')
  for (const parent of [two, one]) {
    const id = randomUUID()
    await writes.asTenant({ tenantId: a, actor: 'SYSTEM' }, async (tx) => {
      await tx.query(
        `INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,idempotency_key,status,fallback_of_id)
        VALUES($1,$2,$3,'EMAIL',$4,'QUEUED',$5)`,
        [id, a, parent.notificationId, id, parent.deliveryId],
      )
      const result = await tx.query("UPDATE notification_delivery SET status='DELIVERED' WHERE id=$1 RETURNING id", [id])
      expect(result.rows).toEqual([{ id }])
    })
    await check(a, parent === two ? '1' : '0')
  }
  await check(b, '1')
}, 30_000)

it('rejects malformed tenant input and the merchant DB entry before opening a tenant transaction', async () => {
  const { readAllChannelsFailedCount } = await repository()
  const worker = createDb(t.appDriver, { entry: 'worker' })
  const admin = createDb(t.appDriver, { entry: 'admin' })
  const workerScope = vi.spyOn(worker, 'asTenant')
  const adminScope = vi.spyOn(admin, 'asTenant')
  await expect(readAllChannelsFailedCount(worker, 'not-a-uuid')).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(readAllChannelsFailedCount(admin, a)).rejects.toMatchObject({ code: 'forbidden' })
  expect(workerScope).not.toHaveBeenCalled()
  expect(adminScope).not.toHaveBeenCalled()
})
