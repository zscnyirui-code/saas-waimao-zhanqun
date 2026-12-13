import { createTestDb, loadTestMigrations, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createExtendedPgRepositories } from '../src/index.ts'

const TENANT = 'a6d00000-0000-4000-8000-000000000001'
const FIRST = 'a6d00000-0000-4000-8000-000000000002'
const SECOND = 'a6d00000-0000-4000-8000-000000000003'

// 包级 test 脚本只取旧基线；本套件使用全部迁移，读取文件清单后立即恢复环境。
function allMigrations() {
  vi.stubEnv('PLATFORM_DB_ONLY_RANGE', '')
  try {
    return loadTestMigrations()
  } finally {
    vi.unstubAllEnvs()
  }
}

describe('A6 站内通知写入：迁移 0154 后按收件人幂等', () => {
  let t: TestDb
  beforeAll(async () => {
    const files = allMigrations()
    expect(files.map((file) => file.name)).toContain('0154_a6_notification.sql')
    t = await createTestDb({ files, cache: false })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
        VALUES ('${TENANT}', 'a6-inbox-dedupe', 'Example Lighting', '示例照明', 'VN', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${FIRST}', 'first@example.invalid', '甲'), ('${SECOND}', 'second@example.invalid', '乙');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT}', '${FIRST}', 'SALES', 'ACTIVE'), ('${TENANT}', '${SECOND}', 'VIEWER', 'ACTIVE');
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  const inbox = (userId: string, dedupeKey: string) =>
    createExtendedPgRepositories(t.db).enqueueNotificationInDb({
      tenantId: TENANT,
      userId,
      channel: 'IN_APP',
      templateKey: 'inquiry.created',
      payload: { product: 'LED' },
      dedupeKey,
    })

  const rowsFor = (userId: string, dedupeKey: string) =>
    t.db.asTenant({ tenantId: TENANT, userId, actor: 'MEMBER' }, async (tx) => {
      const { rows } = await tx.query<{ id: string; user_id: string; channel: string; status: string }>(
        'SELECT id, user_id, channel, status FROM notification WHERE tenant_id = $1 AND user_id = $2 AND dedupe_key = $3',
        [TENANT, userId, dedupeKey],
      )
      return rows
    })

  it('同一收件人重复收到同一事件：返回原编号，仅存一条已送达的站内消息', async () => {
    const key = 'inbox:one-recipient'
    const first = await inbox(FIRST, key)
    expect(first.deduplicated).toBe(false)
    expect(await inbox(FIRST, key)).toEqual({ notificationId: first.notificationId, deduplicated: true })
    expect(await rowsFor(FIRST, key)).toEqual([{ id: first.notificationId, user_id: FIRST, channel: 'IN_APP', status: 'DELIVERED' }])
  })

  it('同一商户的两个收件人收到同一事件：两人各有自己的消息，重投分别返回各自的编号', async () => {
    const key = 'inbox:two-recipients'
    const a = await inbox(FIRST, key)
    const b = await inbox(SECOND, key)
    expect(a.deduplicated).toBe(false)
    expect(b.deduplicated).toBe(false)
    expect(b.notificationId).not.toBe(a.notificationId)
    for (const [user, result] of [
      [FIRST, a],
      [SECOND, b],
    ] as const) {
      expect(await inbox(user, key)).toEqual({ notificationId: result.notificationId, deduplicated: true })
      expect(await rowsFor(user, key)).toEqual([{ id: result.notificationId, user_id: user, channel: 'IN_APP', status: 'DELIVERED' }])
    }
  })
})
