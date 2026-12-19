// Independent A6-ALL-CHANNELS-FAILED-OPS-ALERT acceptance test.
// Verifies dual-tenant isolation, 0->2->2->1 deduplicated update on the same alert, read-failure preservation,
// single recovery on return to 0, fresh alert on subsequent non-zero, audit logging, and strict data sanitization.
import { randomUUID } from 'node:crypto'
import type { AuditEntry, AuditSink } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { ALL_CHANNELS_FAILED_ALERT_KIND, createAllChannelsFailedOpsAlertMonitor } from '../src/notification-failed-ops-alert.ts'

const tenants = [randomUUID(), randomUUID()] as const
const user = randomUUID()
const sampleRecipient = 'sensitive-buyer@private-fixture.example'
const samplePayloadText = 'test-confidential-payload-sample'
let testDb: TestDb

const worker = () => createDb(testDb.appDriver, { entry: 'worker' })
const tenantCtx = (tenantId: string) => ({ tenantId, actor: 'SYSTEM' as const })

async function createFailedNotification(tenantId: string): Promise<{ notifId: string; deliveryId: string }> {
  const notifId = randomUUID()
  const deliveryId = randomUUID()
  await worker().asTenant(tenantCtx(tenantId), async (tx) => {
    await tx.query(
      "INSERT INTO notification(id,tenant_id,user_id,template_key,payload,dedupe_key,status) VALUES ($1,$2,$3,'inquiry.received',$4::jsonb,$5,'QUEUED')",
      [notifId, tenantId, user, JSON.stringify({ recipient: sampleRecipient, note: samplePayloadText }), notifId],
    )
    await tx.query("INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,idempotency_key,status) VALUES ($1,$2,$3,'TELEGRAM',$4,'QUEUED')", [
      deliveryId,
      tenantId,
      notifId,
      deliveryId,
    ])
    await tx.query("UPDATE notification_delivery SET status='FAILED',error_code='raw_smtp_upstream_error' WHERE id=$1", [deliveryId])
  })
  return { notifId, deliveryId }
}

async function resolveNotification(tenantId: string, parent: { notifId: string; deliveryId: string }): Promise<void> {
  const recoveryId = randomUUID()
  await worker().asTenant(tenantCtx(tenantId), async (tx) => {
    await tx.query(
      "INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,idempotency_key,status,fallback_of_id) VALUES ($1,$2,$3,'EMAIL',$4,'QUEUED',$5)",
      [recoveryId, tenantId, parent.notifId, recoveryId, parent.deliveryId],
    )
    await tx.query("UPDATE notification_delivery SET status='DELIVERED' WHERE id=$1", [recoveryId])
  })
}

beforeAll(async () => {
  testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await testDb.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
    ('${tenants[0]}','a6-alert-a','Alert Tenant A','告警甲','VN','lighting','1.0','ACTIVE'),
    ('${tenants[1]}','a6-alert-b','Alert Tenant B','告警乙','VN','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES ('${user}','${sampleRecipient}','Fixture');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenants[0]}','${user}','OWNER'),('${tenants[1]}','${user}','OWNER');
    RESET ROLE;`)
}, 120_000)

afterEach(() => {
  vi.unstubAllGlobals()
})

afterAll(async () => {
  await testDb?.close()
}, 30_000)

it('A6-06：双租户隔离、0→2→2→1 去重更新同一告警、读失败不误清、归零单次恢复、再次非零另起且不泄密不外发', async () => {
  const outbound = vi.fn(() => {
    throw new Error('Unexpected outbound fetch during ops alert sync')
  })
  vi.stubGlobal('fetch', outbound)

  const audits: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry) {
      audits.push(entry)
    },
  }

  let clockMs = Date.parse('2026-12-14T07:00:00.000Z')
  const tick = () => {
    clockMs += 60_000
    return new Date(clockMs)
  }

  let failNextRead = false
  const rawDbErrorText = 'FATAL_RAW_DB_ERR recipient=sensitive-buyer@private-fixture.example detail=internal_conn_refused'
  const db = worker()

  const monitor = createAllChannelsFailedOpsAlertMonitor({
    db,
    audit,
    now: tick,
    readCount: async (targetDb, tenantId) => {
      if (failNextRead) {
        failNextRead = false
        throw new Error(rawDbErrorText)
      }
      const { readAllChannelsFailedCount } = await import('../src/notification-failed-count.ts')
      return readAllChannelsFailedCount(targetDb, tenantId)
    },
  })

  const [tenantA, tenantB] = tenants

  // 初始计数 0：不建告警、不写审计
  const initA = await monitor.syncTenant(tenantA)
  expect(initA).toMatchObject({
    tenantId: tenantA,
    alertKind: ALL_CHANNELS_FAILED_ALERT_KIND,
    failedNotifications: 0,
    transition: 'UNCHANGED',
    alert: null,
  })
  expect(audits).toHaveLength(0)

  // 0 → 2：开启首条告警
  const n1 = await createFailedNotification(tenantA)
  const n2 = await createFailedNotification(tenantA)
  const openedA = await monitor.syncTenant(tenantA)
  expect(openedA.transition).toBe('OPENED')
  expect(openedA.failedNotifications).toBe(2)
  expect(openedA.alert?.status).toBe('OPEN')
  const firstAlertId = openedA.alert?.alertId
  expect(firstAlertId).toBeTruthy()

  // 租户 B 独立隔离：B 仍为 0，不受 A 影响
  const syncB0 = await monitor.syncTenant(tenantB)
  expect(syncB0).toMatchObject({ tenantId: tenantB, failedNotifications: 0, transition: 'UNCHANGED', alert: null })
  expect(monitor.getActiveAlert(tenantB)).toBeNull()

  // 2 → 2：同数去重，维持同一告警 ID，不重复建新告警
  const dedupA = await monitor.syncTenant(tenantA)
  expect(dedupA.transition).toBe('UNCHANGED')
  expect(dedupA.failedNotifications).toBe(2)
  expect(dedupA.alert?.alertId).toBe(firstAlertId)
  expect(monitor.listAlertHistory(tenantA)).toHaveLength(1)

  // 2 → 1：恢复其中 1 条后更新同一告警 ID，计数变为 1
  await resolveNotification(tenantA, n1)
  const updatedA = await monitor.syncTenant(tenantA)
  expect(updatedA.transition).toBe('UPDATED')
  expect(updatedA.failedNotifications).toBe(1)
  expect(updatedA.alert?.alertId).toBe(firstAlertId)
  expect(updatedA.alert?.status).toBe('OPEN')
  expect(monitor.listAlertHistory(tenantA)).toHaveLength(1)

  // 读失败：绝不视为 0 或自动清除当前告警，也不泄露原始错误文本
  failNextRead = true
  let caughtErr: unknown = null
  try {
    await monitor.syncTenant(tenantA)
  } catch (err) {
    caughtErr = err
  }
  expect(caughtErr).toBeInstanceOf(Error)
  expect(String((caughtErr as Error).message)).not.toContain('FATAL_RAW_DB_ERR')
  expect(String((caughtErr as Error).message)).not.toContain(sampleRecipient)
  const stillOpen = monitor.getActiveAlert(tenantA)
  expect(stillOpen?.alertId).toBe(firstAlertId)
  expect(stillOpen?.status).toBe('OPEN')
  expect(stillOpen?.failedNotifications).toBe(1)

  // 1 → 0：成功归零，单次恢复
  await resolveNotification(tenantA, n2)
  const resolvedA = await monitor.syncTenant(tenantA)
  expect(resolvedA.transition).toBe('RESOLVED')
  expect(resolvedA.failedNotifications).toBe(0)
  expect(resolvedA.alert?.alertId).toBe(firstAlertId)
  expect(resolvedA.alert?.status).toBe('RESOLVED')
  expect(resolvedA.alert?.resolvedAtIso).toBeTruthy()
  expect(monitor.getActiveAlert(tenantA)).toBeNull()

  const auditCountAfterResolve = audits.length
  // 再次归零（0 → 0）：不重复恢复、不再写恢复审计
  const repeatZeroA = await monitor.syncTenant(tenantA)
  expect(repeatZeroA.transition).toBe('UNCHANGED')
  expect(repeatZeroA.alert).toBeNull()
  expect(audits).toHaveLength(auditCountAfterResolve)

  // 再次非零（0 → 1）：另起全新告警（新 alertId）
  await createFailedNotification(tenantA)
  const reopenedA = await monitor.syncTenant(tenantA)
  expect(reopenedA.transition).toBe('OPENED')
  expect(reopenedA.failedNotifications).toBe(1)
  expect(reopenedA.alert?.alertId).toBeTruthy()
  expect(reopenedA.alert?.alertId).not.toBe(firstAlertId)
  expect(monitor.listAlertHistory(tenantA)).toHaveLength(2)

  // 非 worker 入口拒绝
  const adminMonitor = createAllChannelsFailedOpsAlertMonitor({
    db: createDb(testDb.appDriver, { entry: 'admin' }),
    audit,
  })
  await expect(adminMonitor.syncTenant(tenantA)).rejects.toMatchObject({ code: 'forbidden' })

  // 审计与回传脱敏核查：不含收件人、载荷与原始错误，且零外发
  const serialized = JSON.stringify({
    audits,
    historyA: monitor.listAlertHistory(tenantA),
    reopenedA,
  })
  expect(serialized).not.toContain(sampleRecipient)
  expect(serialized).not.toContain(samplePayloadText)
  expect(serialized).not.toContain('raw_smtp_upstream_error')
  expect(serialized).not.toContain('FATAL_RAW_DB_ERR')
  expect(outbound).not.toHaveBeenCalled()
}, 30_000)
