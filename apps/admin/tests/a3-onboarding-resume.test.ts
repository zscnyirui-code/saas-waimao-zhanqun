// A3-02：真实 POST 处理函数与完整迁移的隔离库，只替换会话来源、数据库连接入口。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const tenant = (n: number) => `a3100000-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (n: number) => `a3200000-0000-4000-8000-${String(n).padStart(12, '0')}`
const existing = (n: number) => `a3300000-0000-4000-8000-${String(n).padStart(12, '0')}`
const steps = ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP', 'FACTS', 'STYLE', 'PREVIEW', 'NOTIFICATIONS', 'PUBLISH', 'FOLLOW_UP']
let t: TestDb

async function post() {
  const path = '../src/app/api/onboarding/session/route'
  const { POST } = (await import(path)) as { POST: (request: Request) => Promise<Response> }
  const origin = 'http://127.0.0.1:13115'
  return POST(new Request(`${origin}/api/onboarding/session`, { method: 'POST', headers: { origin } }))
}

async function success() {
  const response = await post()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  return response.json()
}

async function snapshot(n: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const sessions = await tx.query<{ id: string; draft: object; txid: string }>(
      'SELECT id, step_data AS draft, xmin::text AS txid FROM onboarding_session WHERE tenant_id = $1',
      [tenant(n)],
    )
    const events = await tx.query<{ session_id: string; event: string; step: string; txid: string }>(
      'SELECT session_id, event, step, xmin::text AS txid FROM onboarding_event WHERE tenant_id = $1',
      [tenant(n)],
    )
    return { sessions: sessions.rows, events: events.rows }
  })
}

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
    SELECT ('a3100000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'a3-resume-' || n, 'Example ' || n, '示例商户 ' || n, 'VN','lighting','1.0'
    FROM generate_series(1,5) AS n;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenant(6)}','a3-resume-6','Example 6','示例商户 6','VN','lighting','1.0','SUSPENDED'),
      ('${tenant(7)}','a3-resume-7','Example 7','示例商户 7','VN','lighting','1.0','CLOSED');
    INSERT INTO user_account (id,email,display_name)
    SELECT ('a3200000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'a3resume' || n || '@example.test', 'Example ' || n
    FROM generate_series(1,4) AS n;
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${member(1)}','EDITOR','ACTIVE',NULL), ('${tenant(1)}','${member(2)}','ADMIN','ACTIVE',NULL),
      ('${tenant(2)}','${member(2)}','ADMIN','ACTIVE',NULL),
      ('${tenant(3)}','${member(3)}','VIEWER','ACTIVE',NULL), ('${tenant(3)}','${member(4)}','EDITOR','SUSPENDED',now()),
      ('${tenant(4)}','${member(1)}','EDITOR','ACTIVE',NULL), ('${tenant(5)}','${member(1)}','EDITOR','ACTIVE',NULL);
    INSERT INTO membership (tenant_id,user_id,role,status) VALUES
      ('${tenant(6)}','${member(1)}','OWNER','ACTIVE'), ('${tenant(7)}','${member(1)}','OWNER','ACTIVE');
    INSERT INTO onboarding_session (tenant_id,id,status,current_step,completed_steps,step_data,started_by,completed_at) VALUES
      ('${tenant(4)}','${existing(4)}','IN_PROGRESS','MATERIALS',ARRAY['INDUSTRY','MARKETS'],'{"MARKETS":{"choice":"VN"}}','${member(1)}',NULL),
      ('${tenant(5)}','${existing(5)}','COMPLETED','FOLLOW_UP',ARRAY['${steps.join("','")}'],'{"STYLE":{"choice":"minimal"}}','${member(1)}',now());
    RESET ROLE;
    -- 隔离测试额外的写入保险：不活动租户的夹具不接受新进度；正确业务路径应在写入前就返回 403。
    ALTER TABLE onboarding_session ADD CONSTRAINT fixture_inactive_tenant_no_write
      CHECK (tenant_id NOT IN ('${tenant(6)}','${tenant(7)}'));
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

describe('A3-02 POST /api/onboarding/session', () => {
  it('未登录返回 401', async () => {
    currentSession.mockResolvedValue(null)
    expect((await post()).status).toBe(401)
  })

  it.each([3, 4])('无写权限或已停用的成员 %i 返回 403，不新建进度和事件', async (n) => {
    currentSession.mockResolvedValue({ tenantId: tenant(3), userId: member(n) })
    expect((await post()).status).toBe(403)
    expect(await snapshot(3)).toEqual({ sessions: [], events: [] })
  })

  it.each([
    { n: 6, status: 'SUSPENDED' },
    { n: 7, status: 'CLOSED' },
  ])('租户 $status 时即使是有效所有者也返回 403，不建立进度或事件', async ({ n }) => {
    currentSession.mockResolvedValue({ tenantId: tenant(n), userId: member(1) })
    expect((await post()).status).toBe(403)
    expect(await snapshot(n)).toEqual({ sessions: [], events: [] })
  })

  it('首次请求在同一事务内建立进度和进入事件；同租户另一成员继续原进度，另一租户获得独立进度', async () => {
    currentSession.mockResolvedValue({ tenantId: tenant(1), userId: member(1) })
    const first = await success()
    const { sessions, events } = await snapshot(1)
    expect(sessions).toHaveLength(1)
    const row = sessions[0]!
    const fresh = { status: 'IN_PROGRESS', currentStep: 'INDUSTRY', completedSteps: [] }
    expect(first).toEqual({ session: { ...fresh, id: row.id } })
    // xmin 是写入该行版本的 PostgreSQL 事务编号；拆成两次独立提交会失败。
    expect(events).toEqual([{ session_id: row.id, event: 'STEP_ENTERED', step: 'INDUSTRY', txid: row.txid }])

    currentSession.mockResolvedValue({ tenantId: tenant(1), userId: member(2) })
    expect(await success()).toEqual(first)
    expect((await snapshot(1)).events).toEqual(events)

    currentSession.mockResolvedValue({ tenantId: tenant(2), userId: member(2) })
    const second = await success()
    const other = await snapshot(2)
    expect(other.sessions).toHaveLength(1)
    expect(other.sessions[0]!.id).not.toBe(row.id)
    expect(second).toEqual({ session: { ...fresh, id: other.sessions[0]!.id } })
    expect(other.events).toHaveLength(1)
  })

  it.each([
    { n: 4, status: 'IN_PROGRESS', currentStep: 'MATERIALS', completedSteps: steps.slice(0, 2), draft: { MARKETS: { choice: 'VN' } } },
    { n: 5, status: 'COMPLETED', currentStep: 'FOLLOW_UP', completedSteps: steps, draft: { STYLE: { choice: 'minimal' } } },
  ])('继续已有 $status 进度时不重置、不开新事件，响应不含草稿、成员及联系信息', async ({ n, status, currentStep, completedSteps, draft }) => {
    currentSession.mockResolvedValue({ tenantId: tenant(n), userId: member(1) })
    expect(await success()).toEqual({ session: { id: existing(n), status, currentStep, completedSteps } })
    const persisted = await snapshot(n)
    expect(persisted.sessions).toEqual([{ id: existing(n), draft, txid: expect.any(String) }])
    expect(persisted.events).toEqual([])
  })
})
