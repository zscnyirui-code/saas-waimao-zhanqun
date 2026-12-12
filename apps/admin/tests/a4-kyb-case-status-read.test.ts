// 只造状态元数据。非草稿行的 NOT NULL 业务字段使用无意义占位符；没有证件、人员资料、筛查、外部服务或真实审核操作。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (kind: number, n: number) => `a400000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => id(1, n)
const user = (n: number) => id(2, n)
const nextReviewAt = '2027-01-05T03:04:05.123Z'
const expected = [
  { tn: 2, status: 'NOT_SUBMITTED', reviewRound: 1, appealUsed: false, nextReviewAt: null },
  { tn: 3, status: 'IN_REVIEW', reviewRound: 2, appealUsed: true, nextReviewAt: null },
  { tn: 4, status: 'APPROVED', reviewRound: 3, appealUsed: false, nextReviewAt },
  { tn: 5, status: 'NEEDS_INFO', reviewRound: 4, appealUsed: false, nextReviewAt: null },
  { tn: 6, status: 'REJECTED', reviewRound: 5, appealUsed: true, nextReviewAt: null },
] as const
let t: TestDb

function login(tn: number, un = tn) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function read(query = '') {
  const path = '../src/app/api/merchant/kyb/status/route'
  const { GET } = (await import(path)) as { GET: (request: Request) => Promise<Response> }
  return GET(new Request(`http://localhost/api/merchant/kyb/status${query}`))
}
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  const cache = r.headers.get('cache-control')
  expect(cache).toMatch(/\bprivate\b/i)
  expect(cache).toMatch(/\bno-store\b/i)
}
async function checkpoint() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    // 只检查合成行的版本戳与工作流数量，不查询任何审核材料或内容。
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM kyb_case ORDER BY id) AS cases,
      ARRAY(SELECT concat(id,':',xmin::text) FROM tenant ORDER BY id) AS tenants,
      (SELECT count(*)::int FROM workflow_run) AS runs`)
    ).rows
  })
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      SELECT ('a4000001-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'a4-status-' || n,'Fixture','示例','VN','lighting','1.0',
        CASE WHEN n=7 THEN 'SUSPENDED' WHEN n=8 THEN 'CLOSED' WHEN n IN (1,2,3) THEN 'ONBOARDING' ELSE 'ACTIVE' END
      FROM generate_series(1,8) AS n;
    INSERT INTO user_account(id,email,display_name)
      SELECT ('a4000002-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'a4-status-' || n || '@example.invalid','Fixture'
      FROM generate_series(1,14) AS n;
    INSERT INTO membership(tenant_id,user_id,role,status)
      SELECT ('a4000001-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
        ('a4000002-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'OWNER','ACTIVE' FROM generate_series(1,8) AS n;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(9)}','ADMIN','ACTIVE',NULL), ('${tenant(4)}','${user(9)}','ADMIN','ACTIVE',NULL),
      ('${tenant(4)}','${user(10)}','EDITOR','ACTIVE',NULL), ('${tenant(4)}','${user(11)}','SALES','ACTIVE',NULL),
      ('${tenant(4)}','${user(12)}','FINANCE','ACTIVE',NULL), ('${tenant(4)}','${user(13)}','VIEWER','ACTIVE',NULL),
      ('${tenant(4)}','${user(14)}','ADMIN','SUSPENDED',now());
    INSERT INTO kyb_case (tenant_id) VALUES ('${tenant(2)}'),('${tenant(7)}');
    -- 仅在隔离库以夹具角色直接初始化合法形状；不提交资料，也不运行审核或变更信任等级。
    INSERT INTO kyb_case (tenant_id,status,review_round,appeal_used,submitted_at,registration_country,registration_no,legal_name,
      legal_representative,registered_address,decided_at,approved_at,decision_reason,next_review_at)
    SELECT ('a4000001-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,s,n-1,n IN (3,6),now(),'VN','-','-','-','-',
      CASE WHEN s<>'IN_REVIEW' THEN now() END,CASE WHEN s='APPROVED' THEN now() END,
      CASE WHEN s IN ('NEEDS_INFO','REJECTED') THEN '-' END,CASE WHEN s='APPROVED' THEN '2027-01-05 10:04:05.123+07'::timestamptz END
      FROM (VALUES (3,'IN_REVIEW'),(4,'APPROVED'),(5,'NEEDS_INFO'),(6,'REJECTED')) AS v(n,s);
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

describe('A4 GET /api/merchant/kyb/status', () => {
  it('无会话为 401，不访问数据库', async () => {
    currentSession.mockResolvedValue(null)
    check(await read(), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it('ONBOARDING 所有者没有记录即为 null，多次读取不创建案件或启动工作流', async () => {
    login(1)
    const state = await checkpoint()
    for (let i = 0; i < 2; i++) {
      const r = await read()
      check(r, 200)
      expect(await r.json()).toEqual({ case: null })
    }
    expect(await checkpoint()).toEqual(state)
  })
  it.each(expected)('只展示本租户真实的 $status 状态及三项进度元数据，不改变状态', async ({ tn, ...item }) => {
    login(tn)
    const state = await checkpoint()
    const r = await read()
    check(r, 200)
    expect(await r.json()).toEqual({ case: item })
    expect(await checkpoint()).toEqual(state)
  })
  it('所有非 OWNER 角色和失效的成员会话都被拒绝，不泄漏有无案件', async () => {
    const state = await checkpoint()
    login(1, 9)
    const empty = await read()
    check(empty, 403)
    const denied = await empty.json()
    for (const un of [9, 10, 11, 12, 13, 14, 1]) {
      login(4, un)
      const r = await read()
      check(r, 403)
      expect(await r.json()).toEqual(denied)
    }
    expect(await checkpoint()).toEqual(state)
  })
  it.each([7, 8])('租户 %i 的所有者在暂停或关闭状态下不能查看', async (tn) => {
    login(tn)
    check(await read(), 403)
  })
  it('请求参数不允许替换会话租户，即使目标租户另有案件', async () => {
    login(1)
    const r = await read(`?tenantId=${tenant(4)}`)
    if (r.status === 400) {
      check(r, 400)
      return
    }
    check(r, 200)
    expect(await r.json()).toEqual({ case: null })
  })
})
