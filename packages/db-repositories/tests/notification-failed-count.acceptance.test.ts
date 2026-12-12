import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { readAllChannelsFailedCount } from '../src/notification-failed-count.ts'

const tenants = [randomUUID(), randomUUID()] as const
const user = randomUUID()
let testDb: TestDb
const worker = () => createDb(testDb.appDriver, { entry: 'worker' })
const read = (tenantId: string) => readAllChannelsFailedCount(worker(), tenantId)
const context = (tenantId: string) => ({ tenantId, actor: 'SYSTEM' as const })
async function parent(tenantId: string, inAppOnly = false) {
  const id = randomUUID()
  await worker().asTenant(context(tenantId), (tx) =>
    tx.query("INSERT INTO notification(id,tenant_id,user_id,template_key,payload,dedupe_key,status) VALUES ($1,$2,$3,'synthetic',$4::jsonb,$5,$6)", [
      id,
      tenantId,
      user,
      '{"synthetic":"not-for-result"}',
      id,
      inAppOnly ? 'DELIVERED' : 'QUEUED',
    ]),
  )
  return id
}
async function channel(tenantId: string, parentId: string, status: 'QUEUED' | 'FAILED' | 'SENT' | 'DELIVERED' | 'SKIPPED', fallback: string | null = null) {
  const id = randomUUID()
  await worker().asTenant(context(tenantId), async (tx) => {
    await tx.query(
      "INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,idempotency_key,status,skip_reason,fallback_of_id) VALUES ($1,$2,$3,'EMAIL',$4,$5,$6,$7)",
      [id, tenantId, parentId, id, status === 'SKIPPED' ? 'SKIPPED' : 'QUEUED', status === 'SKIPPED' ? 'NO_BINDING' : null, fallback],
    )
    if (status !== 'QUEUED' && status !== 'SKIPPED')
      await tx.query('UPDATE notification_delivery SET status=$1,error_code=$2 WHERE id=$3', [status, status === 'FAILED' ? 'synthetic_failure' : null, id])
  })
  return id
}
async function snapshot(tenantId: string) {
  return worker().asTenant(
    { ...context(tenantId), readOnly: true },
    async (tx) =>
      (
        await tx.query(
          'SELECT (SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM notification n) AS notifications,(SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM notification_delivery d) AS deliveries',
        )
      ).rows,
  )
}
beforeAll(async () => {
  testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0154' }) })
  await testDb.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
    ('${tenants[0]}','a6-accept-a','A','甲','CN','lighting','1'),('${tenants[1]}','a6-accept-b','B','乙','CN','lighting','1');
    INSERT INTO user_account(id,email,display_name) VALUES ('${user}','fake-a6@example.test','Fixture');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenants[0]}','${user}','OWNER'),('${tenants[1]}','${user}','OWNER'); RESET ROLE;`)
}, 120000)
afterAll(async () => {
  await testDb?.close()
})
it('counts each failed parent once using real 0154 legal transitions, not failed children; tenant isolation; pure reads', async () => {
  const [a, b] = tenants
  expect(await read(a)).toStrictEqual({ failedNotifications: '0' })
  const foreign = await parent(b)
  await channel(b, foreign, 'FAILED')
  const single = await parent(a)
  await channel(a, single, 'FAILED')
  const skipped = await parent(a)
  await channel(a, skipped, 'SKIPPED')
  await channel(a, skipped, 'SKIPPED')
  const mixed = await parent(a)
  await channel(a, mixed, 'FAILED')
  await channel(a, mixed, 'SKIPPED')
  for (const other of ['QUEUED', 'SENT', 'DELIVERED'] as const) {
    const n = await parent(a)
    await channel(a, n, 'FAILED')
    await channel(a, n, other)
  }
  await parent(a, true)
  const before = await snapshot(a)
  expect(await read(a)).toStrictEqual({ failedNotifications: '3' })
  expect(await read(a)).toStrictEqual({ failedNotifications: '3' })
  expect(await read(b)).toStrictEqual({ failedNotifications: '1' })
  expect(await snapshot(a)).toStrictEqual(before)
  const n = await parent(a)
  const first = await channel(a, n, 'FAILED')
  expect(await read(a)).toStrictEqual({ failedNotifications: '4' })
  const fallback = await channel(a, n, 'QUEUED', first)
  expect(await read(a)).toStrictEqual({ failedNotifications: '3' })
  await worker().asTenant(context(a), (tx) => tx.query("UPDATE notification_delivery SET status='FAILED',error_code='synthetic' WHERE id=$1", [fallback]))
  expect(await read(a)).toStrictEqual({ failedNotifications: '4' })
}, 30000)
it.each(['all', 'admin', 'edge', 'ops'])('rejects non-worker %s before invoking a DB transaction', async (entry) => {
  const db = createDb(testDb.appDriver, { entry })
  const asTenant = vi.spyOn(db, 'asTenant')
  await expect(readAllChannelsFailedCount(db, tenants[0])).rejects.toThrow()
  expect(asTenant).not.toHaveBeenCalled()
})
