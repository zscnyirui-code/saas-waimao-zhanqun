import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { saveNotificationDefaults } from '../src/server/settings'

it('clearing escalation thresholds must not remove existing independent digest and quiet-hour defaults', async () => {
  const db = await createTestDb()
  const tenantId = randomUUID(),
    userId = randomUUID()
  try {
    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, time_zone) VALUES ($1,$2,'Synthetic','合成','VN','lighting','1.0','UTC')",
        [tenantId, 'test-' + tenantId.slice(0, 8)],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Test')", [userId, userId + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
      await tx.query(
        "INSERT INTO notification_pref(tenant_id,user_id,event_type,digest,quiet_start_minute,quiet_end_minute,inquiry_remind_minutes,inquiry_escalate_minutes) VALUES ($1,NULL,'*',false,1320,420,15,60)",
        [tenantId],
      )
    })
    await saveNotificationDefaults(db.db, { tenantId, userId }, { inquiryRemindMinutes: null, inquiryEscalateMinutes: null })
    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const r = await tx.query(
        "SELECT digest,quiet_start_minute,quiet_end_minute,inquiry_remind_minutes,inquiry_escalate_minutes FROM notification_pref WHERE tenant_id=$1 AND user_id IS NULL AND event_type='*'",
        [tenantId],
      )
      expect(r.rows).toEqual([{ digest: false, quiet_start_minute: 1320, quiet_end_minute: 420, inquiry_remind_minutes: null, inquiry_escalate_minutes: null }])
    })
  } finally {
    await db.close()
  }
}, 90000)
