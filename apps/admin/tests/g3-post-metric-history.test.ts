// 只替换会话来源和数据库连接；只构造合成元数据，不获取或发布任何真实社媒内容。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const key = (k: number, n: number) => `c300000${k}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n)
const user = (n: number) => key(2, n)
const post = (n: number) => key(3, n)
const max = '9223372036854775807'
const aboveSafe = '9007199254740993'
let t: TestDb

function login(tn: number, un: number) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function read(postId: string) {
  const path = '../src/app/api/merchant/social-posts/[postId]/metric-history/route'
  const { GET } = (await import(path)) as { GET: (req: Request, ctx: { params: Promise<{ postId: string }> }) => Promise<Response> }
  return GET(new Request(`http://localhost/api/merchant/social-posts/${postId}/metric-history`), { params: Promise.resolve({ postId }) })
}
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}
function postParents(n: number) {
  return `
    INSERT INTO social_connection(id,tenant_id,provider) VALUES ('${key(4, n)}','${tenant(n)}','DIRECT');
    INSERT INTO social_account(id,tenant_id,connection_id,provider,platform,external_account_id)
     VALUES ('${key(5, n)}','${tenant(n)}','${key(4, n)}','DIRECT','FACEBOOK','fixture-account-${n}');
    INSERT INTO content_plan(id,tenant_id,week_start) VALUES ('${key(6, n)}','${tenant(n)}','2026-01-05');`
}
function seedPost(tn: number, pn: number) {
  return `INSERT INTO social_post(id,tenant_id,content_plan_id,social_account_id,platform,media_type,language,publish_at,caption)
    VALUES ('${post(pn)}','${tenant(tn)}','${key(6, tn)}','${key(5, tn)}','FACEBOOK','TEXT_ONLY','en',
      '2026-01-05T12:00:00Z','fixture-private-caption');`
}
async function storage() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    // 检查历史没有被读操作写回、补采或触发工作流；xmin 可发现值相同的 UPDATE。
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM social_post_metric ORDER BY id) AS snapshots,
      ARRAY(SELECT concat(id,':',xmin::text) FROM social_post ORDER BY id) AS posts,
      (SELECT count(*)::int FROM workflow_run) AS runs`)
    ).rows
  })
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenant(1)}','g3-history-a','Fixture A','甲','VN','lighting','1.0','ACTIVE'),
      ('${tenant(2)}','g3-history-b','Fixture B','乙','VN','lighting','1.0','ONBOARDING'),
      ('${tenant(3)}','g3-history-c','Fixture C','丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name)
      SELECT ('c3000002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'history' || i || '@example.invalid','Fixture ' || i FROM generate_series(1,9) AS i;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(1)}','EDITOR','ACTIVE',NULL), ('${tenant(1)}','${user(2)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${user(3)}','ADMIN','ACTIVE',NULL), ('${tenant(2)}','${user(4)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${user(5)}','VIEWER','ACTIVE',NULL), ('${tenant(1)}','${user(6)}','SALES','ACTIVE',NULL),
      ('${tenant(1)}','${user(7)}','FINANCE','ACTIVE',NULL), ('${tenant(1)}','${user(8)}','EDITOR','SUSPENDED',now()),
      ('${tenant(3)}','${user(9)}','OWNER','ACTIVE',NULL);
    ${postParents(1)} ${postParents(2)} ${seedPost(1, 1)} ${seedPost(1, 2)} ${seedPost(1, 3)} ${seedPost(2, 4)}
    INSERT INTO social_post_metric(tenant_id,social_post_id,as_of_date,reach,engagements,clicks,source_ref) VALUES
      ('${tenant(1)}','${post(1)}','2026-01-01',0,${aboveSafe},NULL,'fixture-batch-1'),
      ('${tenant(1)}','${post(1)}','2099-02-28',${max},NULL,${aboveSafe},'fixture-batch-2'),
      ('${tenant(1)}','${post(1)}','2026-01-03',NULL,NULL,NULL,'fixture-batch-3'),
      ('${tenant(1)}','${post(1)}','2026-01-12',NULL,0,0,'fixture-batch-4'),
      ('${tenant(2)}','${post(4)}','2026-01-01',4,3,2,'fixture-batch-5');
    -- 时间刻意与快照日期反向；不能把采集时刻当排序字段。
    INSERT INTO social_post_metric(tenant_id,social_post_id,as_of_date,reach,engagements,clicks,fetched_at)
      SELECT '${tenant(1)}','${post(3)}',date '2026-01-01'+i,i+1,0,NULL,timestamptz '2026-04-01 00:00:00Z'-i*interval '1 day'
      FROM generate_series(0,34) AS i;
    -- 0810 没有帖子外键：不会因为同一编号碰巧有指标就承认本租户拥有该帖。将来加上该 FK 后这些行不能存在。
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='social_post_metric'::regclass
          AND contype='f' AND confrelid='social_post'::regclass) THEN
        INSERT INTO social_post_metric(tenant_id,social_post_id,as_of_date,reach) VALUES
          ('${tenant(2)}','${post(1)}','2099-03-01',777),
          ('${tenant(1)}','${post(4)}','2026-05-01',888),
          ('${tenant(1)}','${post(99)}','2026-06-01',999);
      END IF;
    END $$;
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
  login(1, 1)
})

describe('G3 只读 GET /api/merchant/social-posts/[postId]/metric-history', () => {
  it('未登录返回 401，不查库', async () => {
    currentSession.mockResolvedValue(null)
    check(await read(post(1)), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    [1, 5],
    [1, 6],
    [1, 7],
    [1, 8],
    [1, 4],
    [3, 9],
  ])('无计划权限、已暂停或不属于当前租户的成员不能读取 (%i,%i)', async (tn, un) => {
    login(tn, un)
    check(await read(post(1)), 403)
  })
  it('格式错误的帖子编号返回 400', async () => {
    check(await read('invalid'), 400)
  })
  it('有效的自有帖子没有快照时返回空列表', async () => {
    login(1, 3)
    const r = await read(post(2))
    check(r, 200)
    expect(await r.json()).toEqual({ snapshots: [] })
  })
  it('缺失、仅有孤立指标、或属于其他租户的帖子都返回同一通用 404；入驻中的成员只看到本租户', async () => {
    const absent = await read(post(100))
    check(absent, 404)
    const expected = await absent.json()
    for (const n of [4, 99]) {
      const r = await read(post(n))
      check(r, 404)
      expect(await r.json()).toEqual(expected)
    }
    login(2, 4)
    const foreign = await read(post(1))
    check(foreign, 404)
    expect(await foreign.json()).toEqual(expected)
    const own = await read(post(4))
    check(own, 200)
    expect(await own.json()).toEqual({ snapshots: [{ asOfDate: '2026-01-01', reach: '4', engagements: '3', clicks: '2' }] })
  })
  it('保留每个快照：无日补齐、无求和，精确表示零、大整数和不提供的指标；不返回来源、正文和内部字段，也不写库', async () => {
    const before = await storage()
    const expected = {
      snapshots: [
        { asOfDate: '2099-02-28', reach: max, engagements: null, clicks: aboveSafe },
        { asOfDate: '2026-01-12', reach: null, engagements: '0', clicks: '0' },
        { asOfDate: '2026-01-03', reach: null, engagements: null, clicks: null },
        { asOfDate: '2026-01-01', reach: '0', engagements: aboveSafe, clicks: null },
      ],
    }
    for (let i = 0; i < 2; i++) {
      const r = await read(post(1))
      check(r, 200)
      expect(await r.json()).toEqual(expected)
    }
    expect(await storage()).toEqual(before)
  })
  it('35 个不同日期只取最近 30 个，按 as_of_date 从新到旧，不能按抓取时间或累计求和', async () => {
    login(1, 2)
    const r = await read(post(3))
    check(r, 200)
    const snapshots = Array.from({ length: 30 }, (_, index) => {
      const day = 35 - index
      return { asOfDate: new Date(Date.UTC(2026, 0, day)).toISOString().slice(0, 10), reach: String(day), engagements: '0', clicks: null }
    })
    expect(await r.json()).toEqual({ snapshots })
  })
})
