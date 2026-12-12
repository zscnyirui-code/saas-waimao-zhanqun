// A6-01：走真实 HTTP 处理函数和已迁移的隔离库；只替换会话来源和数据库连接入口。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const tenantId = 'a6100000-0000-4000-8000-000000000001'
const member = (n: number) => `a6200000-0000-4000-8000-${String(n).padStart(12, '0')}`
const item = (n: number) => `a6300000-0000-4000-8000-${String(n).padStart(12, '0')}`
const early = '2026-01-10T01:00:00.000Z'
const later = '2026-01-10T02:00:00.000Z'
const readAt = '2026-01-10T01:01:00.000Z'
let t: TestDb

async function requestInbox() {
  const modulePath = '../src/app/api/notifications/route'
  const { GET } = (await import(modulePath)) as { GET: (request: Request) => Promise<Response> }
  return GET(new Request('http://localhost/api/notifications'))
}

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
    VALUES ('${tenantId}', 'a6-inbox-test', 'Example Merchant', '示例商户', 'VN', 'lighting', '1.0');
    INSERT INTO user_account (id,email,display_name)
    SELECT ('a6200000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'member' || n || '@example.test', 'Member ' || n
    FROM generate_series(1,4) AS n;
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at)
    SELECT '${tenantId}', id, 'VIEWER',
           CASE WHEN id = '${member(4)}' THEN 'SUSPENDED' ELSE 'ACTIVE' END,
           CASE WHEN id = '${member(4)}' THEN '${later}'::timestamptz ELSE NULL END
    FROM user_account WHERE email IN ('member1@example.test','member2@example.test','member3@example.test','member4@example.test');
    INSERT INTO notification (id,tenant_id,user_id,channel,template_key,payload,status,dedupe_key,event_type,event_id,created_at,read_at)
    SELECT ('a6300000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, '${tenantId}', '${member(1)}', 'IN_APP',
           'fixture.template','{"company":"Example Merchant"}'::jsonb,'DELIVERED','notice:' || n,
           CASE WHEN n = 51 THEN NULL ELSE 'inquiry.created' END, gen_random_uuid(),
           CASE WHEN n = 1 THEN '${later}' ELSE '${early}' END::timestamptz,
           CASE WHEN n = 52 THEN '${readAt}'::timestamptz ELSE NULL END
    FROM generate_series(1,52) AS n;
    INSERT INTO notification (id,tenant_id,user_id,channel,template_key,payload,status,dedupe_key,event_type,created_at)
    VALUES ('${item(53)}','${tenantId}','${member(2)}','IN_APP','fixture.template','{}','DELIVERED','colleague:1','inquiry.created','${later}');
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await t?.close()
})

beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset()
  getDb.mockResolvedValue(t.db)
})

describe('A6-01 GET /api/notifications', () => {
  it('未登录返回 401，不获取数据库', async () => {
    currentSession.mockResolvedValue(null)
    expect((await requestInbox()).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
  })

  it('成员得到最近 50 条个人站内通知，仅返回元数据；同一时刻以 ID 降序排列，重复读取不改变已读状态', async () => {
    const session = { tenantId, userId: member(1) }
    currentSession.mockResolvedValue(session)
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    const expected = {
      items: [1, ...Array.from({ length: 49 }, (_, i) => 52 - i)].map((n) => ({
        id: item(n),
        eventType: n === 51 ? null : 'inquiry.created',
        createdAt: n === 1 ? later : early,
        readAt: n === 52 ? readAt : null,
      })),
    }
    for (let read = 0; read < 2; read++) {
      const response = await requestInbox()
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toMatch(/\bno-store\b/i)
      expect(await response.json()).toEqual(expected)
    }
    expect(asTenant.mock.calls).toHaveLength(2)
    for (const [ctx] of asTenant.mock.calls) {
      expect(ctx).toMatchObject({ ...session, actor: 'MEMBER', readOnly: true })
    }
  })

  it('第二位成员只见自己的一条通知；尚未收到通知的成员得到空列表', async () => {
    currentSession.mockResolvedValue({ tenantId, userId: member(2) })
    const colleague = await requestInbox()
    expect(colleague.status).toBe(200)
    expect(await colleague.json()).toEqual({ items: [{ id: item(53), eventType: 'inquiry.created', createdAt: later, readAt: null }] })
    currentSession.mockResolvedValue({ tenantId, userId: member(3) })
    const empty = await requestInbox()
    expect(empty.status).toBe(200)
    expect(await empty.json()).toEqual({ items: [] })
  })

  it('已停用的成员返回 403', async () => {
    currentSession.mockResolvedValue({ tenantId, userId: member(4) })
    expect((await requestInbox()).status).toBe(403)
  })
})
