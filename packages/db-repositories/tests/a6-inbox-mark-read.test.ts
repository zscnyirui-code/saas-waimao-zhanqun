import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const entry = '@platform/db-repositories/notification-read-state'
const ta = '90c16990-0000-4000-8000-000000000001'
const tb = '90c16990-0000-4000-8000-000000000002'
const ua = '90c16990-0000-4000-8000-000000000011'
const peer = '90c16990-0000-4000-8000-000000000012'
const ub = '90c16990-0000-4000-8000-000000000013'
const suspended = '90c16990-0000-4000-8000-000000000014'
const inactiveNote = '90c16990-0000-4000-8000-000000000026'
const unread = '90c16990-0000-4000-8000-000000000021'
const seen = '90c16990-0000-4000-8000-000000000022'
const colleague = '90c16990-0000-4000-8000-000000000023'
const foreign = '90c16990-0000-4000-8000-000000000024'
const missing = '90c16990-0000-4000-8000-000000000025'
const past = '2024-07-10T14:06:22.123Z'
const a = { tenantId: ta, userId: ua }

describe('A6-01 · 商户在本人站内通知上记录首次阅读时间', () => {
  let t: TestDb
  const repo = async () => (await import(entry)).createNotificationReadState(t.db)

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0154' }) })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
      VALUES ('${ta}','notif-read-a','Fixture A','甲','CN','lighting','1'), ('${tb}','notif-read-b','Fixture B','乙','CN','lighting','1');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${ua}','recipient@example.test','A'), ('${peer}','colleague@example.test','P'), ('${ub}','foreign@example.test','B'), ('${suspended}','inactive@example.test','Inactive');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${ta}','${ua}','VIEWER'), ('${ta}','${peer}','ADMIN'), ('${tb}','${ub}','OWNER'), ('${ta}','${suspended}','EDITOR');
      INSERT INTO notification(id,tenant_id,user_id,template_key,event_type,payload,dedupe_key,read_at) VALUES
        ('${unread}','${ta}','${ua}','inquiry.received','inquiry.received','{}','u',NULL),
        ('${seen}','${ta}','${ua}','inquiry.received','inquiry.received','{}','s','${past}'),
        ('${colleague}','${ta}','${peer}','inquiry.received','inquiry.received','{}','p',NULL),
        ('${foreign}','${tb}','${ub}','inquiry.received','inquiry.received','{}','f',NULL),
        ('${inactiveNote}','${ta}','${suspended}','inquiry.received','inquiry.received','{}','inactive',NULL);
      UPDATE membership SET status='SUSPENDED', suspended_at=now() WHERE tenant_id='${ta}' AND user_id='${suspended}';
      RESET ROLE;
    `)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  })

  it('自有未读通知的首次标记会落库；并发重试以及重新打开仓储不会覆盖首次时间', async () => {
    const args = { ...a, notificationId: unread }
    const r = await repo()
    const [first, again] = await Promise.all([r.markReadForMember(args), r.markReadForMember(args)])
    expect(first).toMatchObject({ id: unread, readAt: expect.stringMatching(/Z$/) })
    expect(again).toEqual(first)
    expect(await (await repo()).markReadForMember(args)).toEqual(first)
    const read = await t.db.asTenant({ ...a, actor: 'MEMBER' }, (tx) =>
      tx.query<{ read_at: string | Date }>('SELECT read_at FROM notification WHERE id=$1', [unread]),
    )
    expect(new Date(read.rows[0]?.read_at ?? 0).toISOString()).toBe(first.readAt)
  })

  it('已有阅读时间的通知直接返回原时间，操作不产生站外送达记录', async () => {
    const r = await repo()
    expect(await r.markReadForMember({ ...a, notificationId: seen })).toEqual({ id: seen, readAt: past })
    const delivery = await t.db.asTenant({ ...a, actor: 'MEMBER' }, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM notification_delivery'))
    expect(delivery.rows).toEqual([{ n: 0 }])
  })

  it('同事或其他租户的消息与不存在的编号结果相同，原始阅读状态仍为空', async () => {
    const r = await repo()
    for (const notificationId of [colleague, foreign, missing]) expect(await r.markReadForMember({ ...a, notificationId })).toBeNull()
    for (const [tenantId, userId, notificationId] of [
      [ta, peer, colleague],
      [tb, ub, foreign],
    ] as const) {
      const record = await t.db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
        tx.query('SELECT read_at FROM notification WHERE id=$1', [notificationId]),
      )
      expect(record.rows).toEqual([{ read_at: null }])
    }
  })
  it('成员停用后不能标记自己过去的通知', async () => {
    const member = { tenantId: ta, userId: suspended }
    const r = await repo()
    const denied = await r.markReadForMember({ ...member, notificationId: inactiveNote }).catch(() => null)
    expect(denied).toBeNull()
    await t.admin.exec(
      `SET ROLE app_platform; UPDATE membership SET status='ACTIVE',suspended_at=NULL WHERE tenant_id='${ta}' AND user_id='${suspended}'; RESET ROLE;`,
    )
    const stored = await t.db.asTenant({ ...member, actor: 'MEMBER' }, (tx) => tx.query('SELECT read_at FROM notification WHERE id=$1', [inactiveNote]))
    expect(stored.rows).toEqual([{ read_at: null }])
  })
})
