// A6-02/06/14: retiring a browser does not erase the history of work already sent.
// Synthetic SQL rows stand in for dispatch and delayed receipts. No real subscriptions or outbound calls.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createNotificationDeliveryReader } from '@platform/db-repositories/notification-delivery-reader'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { DELETE } from '../src/app/api/notifications/push-devices/[deviceId]/route'
import { GET } from '../src/app/api/notifications/push-devices/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => 'a6060014-0000-4000-8000-' + String(n).padStart(12, '0')
const member = { tenantId: id(1), userId: id(2) }
const deviceId = id(3)
const direct = id(4)
const redirected = id(5)
const push = id(6)
const failed = id(7)
const email = id(8)
const origin = 'https://merchant.example.test'
const url = origin + '/api/notifications/push-devices'

async function earlierDispatches(fixture: TestDb) {
  const { tenantId, userId } = member
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ('${tenantId}','receipt-history','Fixture','示例','MY','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','receipt@example.test','Fixture');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');
    INSERT INTO push_subscription(id,tenant_id,user_id,device_label,endpoint_hash,subscription_enc)
      VALUES ('${deviceId}','${tenantId}','${userId}','Desktop',sha256('fixture'::bytea),'x'::bytea);
    INSERT INTO notification(id,tenant_id,user_id,channel,event_type,template_key,payload,dedupe_key) VALUES
      ('${direct}','${tenantId}','${userId}','IN_APP','site.published','site.published','{}','release:1'),
      ('${redirected}','${tenantId}','${userId}','IN_APP','site.published','site.published','{}','release:2');
    INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,push_subscription_id,idempotency_key) VALUES
      ('${push}','${tenantId}','${direct}','WEB_PUSH','${deviceId}','push:1'),
      ('${failed}','${tenantId}','${redirected}','WEB_PUSH','${deviceId}','push:2');
    UPDATE notification_delivery SET status='SENT', attempts=1, sent_at=clock_timestamp() WHERE id='${push}';
    UPDATE notification_delivery SET status='FAILED', attempts=1, failed_at=clock_timestamp(), error_code='CHANNEL_UNAVAILABLE' WHERE id='${failed}';
    INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,fallback_of_id,idempotency_key)
      VALUES ('${email}','${tenantId}','${redirected}','EMAIL','${failed}','mail:2');
    UPDATE notification_delivery SET status='SENT', attempts=1, sent_at=clock_timestamp() WHERE id='${email}';`)
  return fixture.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ id: string; stamp: Date }>(
      'SELECT id,coalesce(sent_at,failed_at) AS stamp FROM notification_delivery WHERE tenant_id=$1 ORDER BY id',
      [tenantId],
    )
    const [first, second, fallback] = rows
    if (!first || !second || !fallback) throw new Error('Missing historical delivery')
    expect(rows.map((r) => r.id)).toEqual([push, failed, email])
    return { directSent: first.stamp.toISOString(), failure: second.stamp.toISOString(), backupSent: fallback.stamp.toISOString() }
  })
}

it('停用本人设备后，补到的两张回执分别归入原推送和备用邮件，不抹除历史或重新启用设备', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const outside = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Only local handlers'))
  try {
    const { directSent, failure, backupSent } = await earlierDispatches(fixture)
    const oldPush = { id: push, channel: 'WEB_PUSH', attempts: 1, fallbackOfId: null, sentAt: directSent, failedAt: null }
    const oldFailure = {
      id: failed,
      channel: 'WEB_PUSH',
      attempts: 1,
      status: 'FAILED',
      fallbackOfId: null,
      sentAt: null,
      deliveredAt: null,
      failedAt: failure,
    }
    const backup = { id: email, channel: 'EMAIL', attempts: 1, fallbackOfId: failed, sentAt: backupSent, failedAt: null }
    async function check(deviceStatus: 'ACTIVE' | 'REVOKED', pushAt: string | null, emailAt: string | null) {
      const db = createEntryDb(fixture.appDriver, 'admin')
      getDb.mockResolvedValue(db)
      currentSession.mockResolvedValue({ ...member })
      const response = await GET(new Request(url))
      expect(response.status).toBe(200)
      expect(await response.json()).toStrictEqual({ items: [{ id: deviceId, label: 'Desktop', status: deviceStatus }], nextCursor: null })
      const reader = createNotificationDeliveryReader(db)
      const status = (deliveredAt: string | null) => ({ status: deliveredAt ? 'DELIVERED' : 'SENT', deliveredAt })
      expect(await reader.listForMember({ ...member, notificationId: direct })).toStrictEqual([{ ...oldPush, ...status(pushAt) }])
      expect(await reader.listForMember({ ...member, notificationId: redirected })).toStrictEqual([oldFailure, { ...backup, ...status(emailAt) }])
      await db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const rows = await tx.query('SELECT id,status,sent_at FROM notification WHERE tenant_id=$1 AND user_id=$2 ORDER BY id', [
          member.tenantId,
          member.userId,
        ])
        expect(rows.rows).toStrictEqual([
          { id: direct, status: status(pushAt).status, sent_at: new Date(oldPush.sentAt) },
          { id: redirected, status: status(emailAt).status, sent_at: new Date(backup.sentAt) },
        ])
        const audit = await tx.query("SELECT actor_id,target_id FROM audit_log WHERE tenant_id=$1 AND action='push_subscription.revoke'", [member.tenantId])
        expect(audit.rows).toStrictEqual(deviceStatus === 'ACTIVE' ? [] : [{ actor_id: member.userId, target_id: deviceId }])
      })
    }

    // These are terminal receipts for the existing SENT rows, never new dispatches.
    async function received(deliveryId: string, stamp: string) {
      await fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const changed = await tx.query("UPDATE notification_delivery SET status='DELIVERED',delivered_at=$1 WHERE tenant_id=$2 AND id=$3 AND status='SENT'", [
          stamp,
          member.tenantId,
          deliveryId,
        ])
        expect(changed.rowCount).toBe(1)
      })
    }

    await check('ACTIVE', null, null)
    const response = await DELETE(new Request(url + '/' + deviceId, { method: 'DELETE', headers: { origin } }), { params: Promise.resolve({ deviceId }) })
    expect(response.status).toBe(204)
    await check('REVOKED', null, null)
    const mailStamp = new Date().toISOString()
    await received(email, mailStamp)
    await check('REVOKED', null, mailStamp)
    const pushStamp = new Date().toISOString()
    await received(push, pushStamp)
    await check('REVOKED', pushStamp, mailStamp)
    expect(outside).not.toHaveBeenCalled()
  } finally {
    outside.mockRestore()
    await fixture.close()
  }
}, 120_000)
