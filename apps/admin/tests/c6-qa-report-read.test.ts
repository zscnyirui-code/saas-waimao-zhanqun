// 隔离库使用全部迁移和真实租户角色；HTTP 入口只替换会话来源与数据库连接。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const uuid = (kind: number, n: number) => `c600000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => uuid(1, n)
const member = (n: number) => uuid(2, n)
const site = (n: number) => uuid(3, n)
const release = (n: number) => uuid(4, n)
const report = (n: number) => uuid(5, n)
const finding = (n: number) => uuid(6, n)
const start = '2026-01-02T01:00:00Z'
const later = '2026-01-02T02:00:00Z'
const finish = '2026-01-02T03:00:00Z'
let t: TestDb

async function read(releaseId: string) {
  const path = '../src/app/api/releases/[releaseId]/qa-report/route'
  const { GET } = (await import(path)) as {
    GET: (req: Request, ctx: { params: Promise<{ releaseId: string }> }) => Promise<Response>
  }
  return GET(new Request(`http://localhost/api/releases/${releaseId}/qa-report`), {
    params: Promise.resolve({ releaseId }),
  })
}

function login(tenantNo = 1, memberNo = 1) {
  currentSession.mockResolvedValue({ tenantId: tenant(tenantNo), userId: member(memberNo) })
}

function privateResponse(response: Response, status: number) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}

const emptyReport = (n: number) => ({
  id: report(n),
  source: 'LATEST',
  status: 'RUNNING',
  blockingCount: 0,
  warningCount: 0,
  findings: [],
  hasMore: false,
})

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ('${tenant(1)}','c6-qa-first','Example A','示例甲','VN','lighting','1.0','ACTIVE'),
      ('${tenant(2)}','c6-qa-second','Example B','示例乙','VN','lighting','1.0','ONBOARDING'),
      ('${tenant(3)}','c6-qa-paused','Example C','示例丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account (id,email,display_name)
      SELECT ('c6000002-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'qa' || n || '@example.test', 'Member ' || n
      FROM generate_series(1,5) AS n;
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${member(1)}','VIEWER','ACTIVE',NULL),
      ('${tenant(2)}','${member(2)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${member(3)}','SALES','ACTIVE',NULL),
      ('${tenant(1)}','${member(4)}','EDITOR','SUSPENDED','${start}'),
      ('${tenant(3)}','${member(5)}','OWNER','ACTIVE',NULL);
    INSERT INTO site (id,tenant_id) VALUES ('${site(1)}','${tenant(1)}'), ('${site(2)}','${tenant(2)}'), ('${site(3)}','${tenant(3)}');
    INSERT INTO site_release (id,tenant_id,site_id,settings_snapshot,change_summary,published_by) VALUES
      ('${release(1)}','${tenant(1)}','${site(1)}','{"schemaVersion":1}','[]','${member(1)}'),
      ('${release(2)}','${tenant(1)}','${site(1)}','{"schemaVersion":1}','[]','${member(1)}'),
      ('${release(3)}','${tenant(1)}','${site(1)}','{"schemaVersion":1}','[]','${member(1)}'),
      ('${release(4)}','${tenant(2)}','${site(2)}','{"schemaVersion":1}','[]','${member(2)}'),
      ('${release(5)}','${tenant(3)}','${site(3)}','{"schemaVersion":1}','[]','${member(5)}'),
      ('${release(6)}','${tenant(1)}','${site(1)}','{"schemaVersion":1}','[]','${member(1)}');
    INSERT INTO qa_report (id,tenant_id,release_id,checker_version,started_at,scores) VALUES
      ('${report(1)}','${tenant(1)}','${release(1)}','synthetic','${start}','{"sample":7}'),
      ('${report(2)}','${tenant(1)}','${release(1)}','synthetic','${later}',NULL),
      ('${report(5)}','${tenant(1)}','${release(2)}','synthetic','${start}',NULL),
      ('${report(3)}','${tenant(1)}','${release(2)}','synthetic','${later}',NULL),
      ('${report(4)}','${tenant(1)}','${release(2)}','synthetic','${later}','{"sample":8}'),
      ('${report(6)}','${tenant(2)}','${release(4)}','synthetic','${start}',NULL),
      ('${report(7)}','${tenant(1)}','${release(6)}','synthetic','${start}',NULL);
    INSERT INTO qa_finding (id,tenant_id,report_id,severity,code,message,fix_url) VALUES
      ('${finding(100)}','${tenant(1)}','${report(1)}','WARNING','sample_advice','Synthetic note','/admin/example');
    INSERT INTO qa_finding (id,tenant_id,report_id,severity,code,locale,pointer,message,fix_url,created_at)
      SELECT ('c6000006-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'${tenant(1)}','${report(4)}',
        CASE WHEN n >= 50 THEN 'BLOCKER' ELSE 'WARNING' END,'sample_check','en','/title','Synthetic ' || n,'/admin/example',
        CASE WHEN n IN (49,52) THEN '${start}'::timestamptz ELSE '${later}'::timestamptz END
      FROM generate_series(52,1,-1) AS n;
    INSERT INTO qa_finding (tenant_id,report_id,severity,code,message)
      SELECT '${tenant(1)}','${report(7)}','WARNING','sample_note','Note ' || n FROM generate_series(1,50) AS n;
    UPDATE qa_report SET status='PASSED',finished_at='${finish}' WHERE id IN ('${report(1)}','${report(7)}');
    UPDATE qa_report SET status='FAILED',finished_at='${finish}' WHERE id='${report(4)}';
    UPDATE site_release SET status='READY',qa_report_id='${report(1)}' WHERE id='${release(1)}';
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

describe('C6 GET /api/releases/[releaseId]/qa-report', () => {
  it('未登录返回 401；不查库', async () => {
    currentSession.mockResolvedValue(null)
    privateResponse(await read(release(1)), 401)
    expect(getDb).not.toHaveBeenCalled()
  })

  it('登录成员请求格式错误的版本号不会触发服务器错误', async () => {
    login()
    const response = await read('invalid-id')
    expect([400, 404]).toContain(response.status)
  })

  it.each([
    [1, 3, 1],
    [1, 4, 1],
    [3, 5, 5],
  ])('不具备读取权限或已停用的成员/商户返回 403 (%i,%i)', async (tn, mn, rn) => {
    login(tn, mn)
    privateResponse(await read(release(rn)), 403)
  })

  it('另一家正常入驻商户能看本商户进行中的报告，其他商户的版本与不存在的版本均为同一通用 404', async () => {
    login(2, 2)
    const own = await read(release(4))
    privateResponse(own, 200)
    expect(await own.json()).toEqual({ releaseId: release(4), report: emptyReport(6) })
    const absent = await read(release(99))
    const other = await read(release(1))
    privateResponse(absent, 404)
    privateResponse(other, 404)
    expect(await other.json()).toEqual(await absent.json())
  })

  it('可见版本尚未质检，返回 null 而非 404 或已通过', async () => {
    login()
    const response = await read(release(3))
    privateResponse(response, 200)
    expect(await response.json()).toEqual({ releaseId: release(3), report: null })
  })

  it('已绑定的 PASSED 报告优先于后来启动的检查；只暴露允许展示的字段', async () => {
    login()
    const response = await read(release(1))
    privateResponse(response, 200)
    expect(await response.json()).toEqual({
      releaseId: release(1),
      report: {
        id: report(1),
        source: 'BOUND',
        status: 'PASSED',
        blockingCount: 0,
        warningCount: 1,
        hasMore: false,
        findings: [{ id: finding(100), severity: 'WARNING', code: 'sample_advice', locale: null, pointer: null, message: 'Synthetic note' }],
      },
    })
  })

  it('未绑定时按开始时间和 ID 取最新；完整计数不受 50 条上限影响，阻断项优先、同级按时间及 ID 升序', async () => {
    login()
    const response = await read(release(2))
    privateResponse(response, 200)
    const expectedOrder = [52, 50, 51, 49, ...Array.from({ length: 46 }, (_, i) => i + 1)]
    expect(await response.json()).toEqual({
      releaseId: release(2),
      report: {
        id: report(4),
        source: 'LATEST',
        status: 'FAILED',
        blockingCount: 3,
        warningCount: 49,
        hasMore: true,
        findings: expectedOrder.map((n) => ({
          id: finding(n),
          severity: n >= 50 ? 'BLOCKER' : 'WARNING',
          code: 'sample_check',
          locale: 'en',
          pointer: '/title',
          message: `Synthetic ${n}`,
        })),
      },
    })
  })

  it('恰好 50 个条目不视为还有下一页', async () => {
    login()
    const response = await read(release(6))
    privateResponse(response, 200)
    const result = await response.json()
    expect(result.report).toMatchObject({ id: report(7), source: 'LATEST', status: 'PASSED', warningCount: 50, hasMore: false })
    expect(result.report.findings).toHaveLength(50)
  })
})
