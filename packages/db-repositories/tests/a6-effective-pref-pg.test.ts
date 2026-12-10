import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const entry = '@platform/db-repositories/notification-preference'
const fixtureId = (n: number) => '8a600000-0000-4000-8000-' + String(n).padStart(12, '0')
const ta = fixtureId(1)
const tb = fixtureId(2)
const ua = fixtureId(11)
const viewer = fixtureId(12)
const suspended = fixtureId(13)
const other = fixtureId(14)
const personalQuiet = fixtureId(15)
const dawn = { quietStartMinute: 1320, quietEndMinute: 420 }

describe('A6 PostgreSQL effective notification preferences', () => {
  let t: TestDb
  const read = async (tenantId: string, userId: string, eventType: string) =>
    (await import(entry)).createNotificationPreferenceRepository(t.db).readEffective({ tenantId, userId }, eventType)

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations() })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${ta}','a6-pref-test-a','Fixture A','甲','CN','lighting','1.0'),
        ('${tb}','a6-pref-test-b','Fixture B','乙','CN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name,time_zone) VALUES
        ('${ua}','recipient@example.test','Recipient','Asia/Shanghai'),
        ('${viewer}','viewer@example.test','Viewer','Europe/Paris'),
        ('${suspended}','suspended@example.test','Suspended','UTC'),
        ('${other}','other@example.test','Other','America/Los_Angeles'),
        ('${personalQuiet}','quiet@example.test','Quiet','Asia/Singapore');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${ta}','${ua}','EDITOR'),('${tb}','${ua}','EDITOR'),
        ('${ta}','${viewer}','VIEWER'),('${ta}','${suspended}','EDITOR'),
        ('${tb}','${other}','OWNER'),('${ta}','${personalQuiet}','EDITOR');
      UPDATE membership SET status='SUSPENDED',suspended_at=now()
        WHERE tenant_id='${ta}' AND user_id='${suspended}';
      INSERT INTO notification_pref (tenant_id,user_id,event_type,channels,digest,quiet_start_minute,quiet_end_minute) VALUES
        ('${ta}',NULL,'*',ARRAY['WEB_PUSH'],false,1320,420),
        ('${ta}',NULL,'inquiry.received',ARRAY['EMAIL'],true,NULL,NULL),
        ('${ta}',NULL,'wallet.empty',ARRAY['EMAIL'],false,NULL,NULL),
        ('${ta}','${ua}','*',ARRAY['TELEGRAM'],false,NULL,NULL),
        ('${ta}','${ua}','inquiry.received',ARRAY[]::text[],NULL,NULL,NULL),
        ('${ta}','${ua}','wallet.empty',NULL,true,NULL,NULL),
        ('${ta}','${personalQuiet}','*',NULL,NULL,1380,360),
        ('${tb}','${other}','*',ARRAY['WHATSAPP'],true,1200,480);
      RESET ROLE;
    `)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  })

  it('keeps explicit empty channels and false, inheriting quiet hours by column', async () => {
    expect(await read(ta, ua, 'inquiry.received')).toEqual({ channels: [], digest: false, ...dawn, timeZone: 'Asia/Shanghai' })
  })

  it('combines per-person event and wildcard before tenant tiers', async () => {
    expect(await read(ta, ua, 'wallet.empty')).toEqual({ channels: ['TELEGRAM'], digest: true, ...dawn, timeZone: 'Asia/Shanghai' })
  })

  it('falls back through tenant tiers and honors personal quiet hours and user time zone', async () => {
    expect(await read(ta, viewer, 'inquiry.received')).toEqual({ channels: ['EMAIL'], digest: true, ...dawn, timeZone: 'Europe/Paris' })
    expect(await read(ta, viewer, 'certificate.expiring')).toEqual({
      channels: ['WEB_PUSH'],
      digest: false,
      ...dawn,
      timeZone: 'Europe/Paris',
    })
    expect(await read(ta, personalQuiet, 'inquiry.received')).toEqual({
      channels: ['EMAIL'],
      digest: true,
      quietStartMinute: 1380,
      quietEndMinute: 360,
      timeZone: 'Asia/Singapore',
    })
  })

  it('isolates same-account tenant contexts and leaves system defaults to the caller', async () => {
    expect(await read(tb, ua, 'inquiry.received')).toEqual({
      channels: null,
      digest: null,
      quietStartMinute: null,
      quietEndMinute: null,
      timeZone: 'Asia/Shanghai',
    })
  })

  it('refuses a suspended member and a nonmember', async () => {
    await expect(read(ta, suspended, 'inquiry.received')).rejects.toThrow(/ACTIVE/)
    await expect(read(ta, other, 'inquiry.received')).rejects.toThrow(/ACTIVE/)
  })
})
