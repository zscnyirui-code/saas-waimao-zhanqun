import { createTestDb } from '@platform/db/testing'
import { hasUnreadInAppNotification } from '@platform/db-repositories/notification-unread-indicator'
import { expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantId = 'a6012500-0000-4000-8000-000000000001'
const userId = 'a6012500-0000-4000-8000-000000000002'
const owner = 'a6012500-0000-4000-8000-000000000003'
const notice = 'a6012500-0000-4000-8000-000000000004'

it('A6-01: rechecks membership and reports the last read on the next query without changing any notice', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations() })
  try {
    const check = () => hasUnreadInAppNotification(t.db, { tenantId, userId })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ('${tenantId}','a6-indicator-m','Example','示例','MY','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${userId}','viewer@example.test','Viewer'), ('${owner}','owner@example.test','Owner');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${tenantId}','${userId}','VIEWER'), ('${tenantId}','${owner}','OWNER');
      INSERT INTO notification (id,tenant_id,user_id,template_key,event_type,payload,dedupe_key)
        VALUES ('${notice}','${tenantId}','${userId}','site.published','site.published','{}','published');
      RESET ROLE;`)
    expect(await check()).toBe(true)
    await t.admin.exec(`
      SET ROLE app_platform;
      UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id='${tenantId}' AND user_id='${userId}';
      RESET ROLE;`)
    await expect(check()).rejects.toThrow(/ACTIVE/)
    await t.admin.exec(`
      SET ROLE app_platform;
      UPDATE membership SET status='ACTIVE',suspended_at=NULL WHERE tenant_id='${tenantId}' AND user_id='${userId}';
      RESET ROLE;`)
    expect(await check()).toBe(true)
    // A separate member transaction records the receipt. No dependency on a particular write-side adapter.
    const changed = await t.db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
      tx.query('UPDATE notification SET read_at=now() WHERE id=$1 AND read_at IS NULL', [notice]),
    )
    expect(changed.rowCount).toBe(1)
    expect(await check()).toBe(false)
  } finally {
    await t.close()
  }
}, 120_000)
