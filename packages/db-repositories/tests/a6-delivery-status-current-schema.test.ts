import { createTestDb } from '@platform/db/testing'
import { createNotificationDeliveryReader } from '@platform/db-repositories/notification-delivery-reader'
import { expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantId = 'a6000135-0000-4000-8000-000000000001'
const owner = 'a6000135-0000-4000-8000-000000000002'
const userId = 'a6000135-0000-4000-8000-000000000003'
const notificationId = 'a6000135-0000-4000-8000-000000000004'
const push = 'a6000135-0000-4000-8000-000000000005'
const email = 'a6000135-0000-4000-8000-000000000006'

it('A6-06/14: a late receipt keeps the initial send time private to the active recipient and never marks the notice read', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations() })
  try {
    const reader = createNotificationDeliveryReader(t.db)
    const read = () => reader.listForMember({ tenantId, userId, notificationId })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ('${tenantId}','a6-late-receipt','Example','示例','MY','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${userId}','member@example.test','Member'), ('${owner}','owner@example.test','Owner');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${tenantId}','${userId}','VIEWER'), ('${tenantId}','${owner}','OWNER');
      INSERT INTO notification (id,tenant_id,user_id,template_key,event_type,payload,dedupe_key)
        VALUES ('${notificationId}','${tenantId}','${userId}','site.published','site.published','{"private":"fixture"}','published');
      INSERT INTO notification_delivery (id,tenant_id,notification_id,channel,status,skip_reason,idempotency_key)
        VALUES ('${push}','${tenantId}','${notificationId}','WEB_PUSH','SKIPPED','NO_BINDING','push-once');
      INSERT INTO notification_delivery (id,tenant_id,notification_id,channel,fallback_of_id,idempotency_key)
        VALUES ('${email}','${tenantId}','${notificationId}','EMAIL','${push}','mail-once');
      UPDATE notification_delivery SET status='SENT',sent_at='2026-12-01T10:00:00+08:00',attempts=1 WHERE id='${email}';
      RESET ROLE;`)
    const skipped = { id: push, channel: 'WEB_PUSH', status: 'SKIPPED', attempts: 0, fallbackOfId: null, sentAt: null, deliveredAt: null, failedAt: null }
    const sent = {
      id: email,
      channel: 'EMAIL',
      status: 'SENT',
      attempts: 1,
      fallbackOfId: push,
      sentAt: '2026-12-01T02:00:00.000Z',
      deliveredAt: null,
      failedAt: null,
    }
    expect(await read()).toStrictEqual([skipped, sent])

    await t.admin.exec(`
      SET ROLE app_platform;
      UPDATE notification_delivery SET status='DELIVERED',sent_at='2026-12-01T02:05:00Z',delivered_at='2026-12-01T02:06:00Z'
        WHERE id='${email}';
      RESET ROLE;`)
    expect(await read()).toStrictEqual([skipped, { ...sent, status: 'DELIVERED', deliveredAt: '2026-12-01T02:06:00.000Z' }])
    expect(await reader.listForMember({ tenantId, userId: owner, notificationId })).toStrictEqual([])
    const notice = await t.db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query('SELECT read_at FROM notification WHERE id=$1', [notificationId]),
    )
    expect(notice.rows).toEqual([{ read_at: null }])

    await t.admin.exec(`
      SET ROLE app_platform;
      UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id='${tenantId}' AND user_id='${userId}';
      RESET ROLE;`)
    await expect(read()).rejects.toThrow(/ACTIVE/)
  } finally {
    await t.close()
  }
}, 120_000)
