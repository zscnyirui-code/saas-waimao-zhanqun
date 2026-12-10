// 实际 HTTP 处理函数 + 全量迁移的隔离库；只替换会话来源和数据库连接，不上传素材、不发帖。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const uuid = (kind: number, n: number) => `f200000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => uuid(1, n)
const member = (n: number) => uuid(2, n)
const plan = (n: number) => uuid(3, n)
const shot = (n: number) => uuid(4, n)
const assetId = uuid(5, 1)
const origin = 'http://127.0.0.1:3100'
const createdAt = '2026-01-05T01:02:03.123Z'
let t: TestDb

function session(tn: number, un: number) {
  return { tenantId: tenant(tn), userId: member(un) }
}
function login(tn: number, un: number) {
  currentSession.mockResolvedValue(session(tn, un))
}
async function list(planId: string, query = '') {
  const path = '../src/app/api/merchant/content-plans/[planId]/shot-list/route'
  const { GET } = (await import(path)) as { GET: (req: Request, ctx: { params: Promise<{ planId: string }> }) => Promise<Response> }
  return GET(new Request(`${origin}/api/merchant/content-plans/${planId}/shot-list${query}`), { params: Promise.resolve({ planId }) })
}
async function dismiss(planId: string, itemId: string, opts: { requestOrigin?: string | null; body?: string } = {}) {
  const path = '../src/app/api/merchant/content-plans/[planId]/shot-list/[itemId]/dismiss/route'
  const { POST } = (await import(path)) as { POST: (req: Request, ctx: { params: Promise<{ planId: string; itemId: string }> }) => Promise<Response> }
  const h = new Headers()
  if (opts.requestOrigin !== null) h.set('Origin', opts.requestOrigin ?? origin)
  return POST(new Request(`${origin}/api/merchant/content-plans/${planId}/shot-list/${itemId}/dismiss`, { method: 'POST', headers: h, body: opts.body }), {
    params: Promise.resolve({ planId, itemId }),
  })
}
function check(response: Response, status: number) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}

type Shot = {
  id: string
  description: string
  guidance: string
  aspect_ratio: string | null
  status: 'OPEN' | 'DISMISSED' | 'FULFILLED'
  resolved_by: string | null
  resolved_at: Date | null
  created_at: Date
  updated_at: Date
  version: string
  fulfilled_asset_id: string | null
}
async function stored(n: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const r = (
      await tx.query<Shot>(
        'SELECT id,description,guidance,aspect_ratio,status,resolved_by,resolved_at,created_at,updated_at,fulfilled_asset_id,xmin::text AS version FROM shot_list_item WHERE id=$1',
        [shot(n)],
      )
    ).rows[0]
    if (!r) throw new Error('缺少验收拍摄项')
    return r
  })
}

function projected(row: Shot) {
  return {
    id: row.id,
    description: row.description,
    guidance: row.guidance,
    aspectRatio: row.aspect_ratio,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    resolvedAt: row.resolved_at?.toISOString() ?? null,
  }
}

// 忽略拍摄项不触发素材、帖子、渲染或发布工作。
async function sideEffects() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT (SELECT count(*)::int FROM asset) AS assets, (SELECT count(*)::int FROM social_post) AS posts,
      (SELECT count(*)::int FROM render_job) AS renders, (SELECT count(*)::int FROM workflow_run) AS runs`)
    ).rows
  })
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenant(1)}','f2-shot-active','Fixture A','甲','VN','lighting','1.0','ACTIVE'),
      ('${tenant(2)}','f2-shot-new','Fixture B','乙','VN','lighting','1.0','ONBOARDING'),
      ('${tenant(3)}','f2-shot-paused','Fixture C','丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account (id,email,display_name)
      SELECT ('f2000002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'shot' || i || '@example.invalid','Fixture ' || i FROM generate_series(1,9) AS i;
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${member(1)}','EDITOR','ACTIVE',NULL), ('${tenant(1)}','${member(2)}','ADMIN','ACTIVE',NULL),
      ('${tenant(1)}','${member(3)}','OWNER','ACTIVE',NULL), ('${tenant(2)}','${member(4)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${member(5)}','VIEWER','ACTIVE',NULL), ('${tenant(1)}','${member(6)}','FINANCE','ACTIVE',NULL),
      ('${tenant(1)}','${member(7)}','SALES','ACTIVE',NULL), ('${tenant(1)}','${member(8)}','EDITOR','SUSPENDED',now()),
      ('${tenant(3)}','${member(9)}','OWNER','ACTIVE',NULL);
    INSERT INTO content_plan (id,tenant_id,week_start) VALUES
      ('${plan(1)}','${tenant(1)}','2026-01-05'),('${plan(2)}','${tenant(1)}','2026-01-12'),
      ('${plan(3)}','${tenant(1)}','2026-01-19'),('${plan(4)}','${tenant(2)}','2026-01-05'),
      ('${plan(5)}','${tenant(3)}','2026-01-05');
    INSERT INTO shot_list_item (id,tenant_id,content_plan_id,description,guidance,aspect_ratio,created_at)
      SELECT ('f2000004-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid, '${tenant(1)}','${plan(1)}',
             '示例 ' || i,'指引 ' || i, CASE WHEN i % 2 = 0 THEN '4:5' END, '${createdAt}'
      FROM generate_series(53,1,-1) AS i;
    INSERT INTO shot_list_item (id,tenant_id,content_plan_id,description,guidance) VALUES
      ('${shot(101)}','${tenant(1)}','${plan(2)}','第一次处理','侧拍'),
      ('${shot(102)}','${tenant(1)}','${plan(2)}','同时处理','正面'),
      ('${shot(103)}','${tenant(1)}','${plan(2)}','未处理','留白'),
      ('${shot(104)}','${tenant(2)}','${plan(4)}','另一个计划','特写');
    INSERT INTO asset (id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256)
      VALUES ('${assetId}','${tenant(1)}','IMAGE','UPLOADED','f2-placeholder','image/png',0,repeat('f',64));
    SET ROLE app_user;
    SET app.tenant_id='${tenant(1)}';
    SET app.user_id='${member(3)}';
    UPDATE shot_list_item SET status='FULFILLED',fulfilled_asset_id='${assetId}' WHERE id='${shot(2)}';
    UPDATE shot_list_item SET status='DISMISSED' WHERE id='${shot(3)}';
    RESET ROLE;
    RESET app.tenant_id;
    RESET app.user_id;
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

describe('F2-09 拍摄清单 HTTP 列表与忽略', () => {
  it('两个入口未登录返回 401，不查库', async () => {
    currentSession.mockResolvedValue(null)
    check(await list(plan(1)), 401)
    check(await dismiss(plan(2), shot(103)), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it('不能管理计划的角色、已暂停或非本租户成员不能读或写', async () => {
    const before = await stored(103)
    for (const [tn, un, pn] of [
      [1, 5, 2],
      [1, 6, 2],
      [1, 7, 2],
      [1, 8, 2],
      [1, 4, 2],
      [3, 9, 5],
    ] as const) {
      login(tn, un)
      check(await list(plan(pn)), 403)
      check(await dismiss(plan(pn), shot(103)), 403)
    }
    expect(await stored(103)).toEqual(before)
  })
  it('本租户空计划是 200；缺失或属于其他租户的计划是相同的 404；入驻中仍能查自己的计划', async () => {
    check(await list(plan(3)), 200)
    expect(await (await list(plan(3))).json()).toEqual({ items: [], nextCursor: null })
    const other = await list(plan(4)),
      unknown = await list(plan(99))
    check(other, 404)
    check(unknown, 404)
    expect(await other.json()).toEqual(await unknown.json())
    login(2, 4)
    const own = await list(plan(4))
    check(own, 200)
    expect(await own.json()).toEqual({ items: [projected(await stored(104))], nextCursor: null })
  })
  it('仅允许的元数据：包含三种状态，按 UUID 升序取 50 个；下一页从最后一项之后接续', async () => {
    const fulfilled = await stored(2),
      finished = await stored(3)
    expect(fulfilled.fulfilled_asset_id).toBe(assetId)
    expect(finished.resolved_by).toBe(member(3))
    const expected = (i: number) =>
      i === 2
        ? projected(fulfilled)
        : i === 3
          ? projected(finished)
          : {
              id: shot(i),
              description: `示例 ${i}`,
              guidance: `指引 ${i}`,
              aspectRatio: i % 2 === 0 ? '4:5' : null,
              status: 'OPEN',
              createdAt,
              resolvedAt: null,
            }
    const first = await list(plan(1))
    check(first, 200)
    const body = await first.json()
    expect(body).toEqual({ items: Array.from({ length: 50 }, (_, i) => expected(i + 1)), nextCursor: shot(50) })
    const next = await list(plan(1), `?after=${body.nextCursor}`)
    check(next, 200)
    expect(await next.json()).toEqual({ items: [expected(51), expected(52), expected(53)], nextCursor: null })
  })
  it('恰好剩 50 项不能生成下一页；最后的游标返回空页', async () => {
    const exact = await list(plan(1), `?after=${shot(3)}`)
    check(exact, 200)
    const body = await exact.json()
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(Array.from({ length: 50 }, (_, i) => shot(i + 4)))
    expect(body.nextCursor).toBeNull()
    const end = await list(plan(1), `?after=${shot(53)}`)
    check(end, 200)
    expect(await end.json()).toEqual({ items: [], nextCursor: null })
  })
  it('错误计划或条目编号、空/重复/错误游标均为 400，不会修改条目', async () => {
    const before = await stored(103)
    check(await list('bad'), 400)
    for (const query of ['?after=', '?after=not-a-uuid', `?after=${shot(1)}&after=${shot(2)}`]) check(await list(plan(1), query), 400)
    check(await dismiss('bad', shot(103)), 400)
    check(await dismiss(plan(2), 'bad'), 400)
    expect(await stored(103)).toEqual(before)
  })
  it('不同来源或无 Origin 的 POST、携带非空正文的 POST 均保持原样', async () => {
    const before = await stored(103)
    for (const requestOrigin of [null, 'https://different.example.invalid']) check(await dismiss(plan(2), shot(103), { requestOrigin }), 403)
    check(await dismiss(plan(2), shot(103), { body: '{"reason":"fixture"}' }), 400)
    expect(await stored(103)).toEqual(before)
  })
  it('同一租户错计划、其他租户条目或计划、找不到的条目均为相同 404，不改任何记录', async () => {
    const a = await stored(103),
      b = await stored(104)
    const absent = await dismiss(plan(2), shot(999))
    check(absent, 404)
    const error = await absent.json()
    for (const [p, i] of [
      [1, 103],
      [2, 104],
      [4, 104],
      [99, 103],
    ] as const) {
      const response = await dismiss(plan(p), shot(i))
      check(response, 404)
      expect(await response.json()).toEqual(error)
    }
    expect(await stored(103)).toEqual(a)
    expect(await stored(104)).toEqual(b)
  })
  it('已补素材的项返回 409，原素材、完成者、时间均不变', async () => {
    const before = await stored(2)
    expect(before.status).toBe('FULFILLED')
    check(await dismiss(plan(1), shot(2)), 409)
    expect(await stored(2)).toEqual(before)
  })
  it('编辑首次忽略只写该项，实际记录处理人和时间；管理员重复处理不更新时间或行版本', async () => {
    const before = await stored(101),
      neighbour = await stored(103),
      otherEffects = await sideEffects()
    expect(before).toMatchObject({ status: 'OPEN', resolved_by: null, resolved_at: null })
    const response = await dismiss(plan(2), shot(101))
    check(response, 200)
    const changed = await stored(101)
    expect(changed).toMatchObject({
      id: before.id,
      description: before.description,
      guidance: before.guidance,
      created_at: before.created_at,
      status: 'DISMISSED',
      resolved_by: member(1),
      fulfilled_asset_id: null,
    })
    expect(changed.resolved_at).toBeInstanceOf(Date)
    expect(changed.resolved_at?.getTime()).toBeGreaterThanOrEqual(before.created_at.getTime())
    expect(changed.version).not.toBe(before.version)
    const expected = { item: projected(changed) }
    expect(await response.json()).toEqual(expected)
    login(1, 2)
    const repeat = await dismiss(plan(2), shot(101))
    check(repeat, 200)
    expect(await repeat.json()).toEqual(expected)
    expect(await stored(101)).toEqual(changed)
    expect(await stored(103)).toEqual(neighbour)
    expect(await sideEffects()).toEqual(otherEffects)
  })
  it('同时处理同一项的两个请求，返回同一首次结果；另一次读取或重放不产生新行版本', async () => {
    expect((await stored(102)).status).toBe('OPEN')
    currentSession.mockResolvedValueOnce(session(1, 2)).mockResolvedValueOnce(session(1, 3))
    const [a, b] = await Promise.all([dismiss(plan(2), shot(102)), dismiss(plan(2), shot(102))])
    check(a, 200)
    check(b, 200)
    const row = await stored(102)
    expect(row.status).toBe('DISMISSED')
    expect([member(2), member(3)]).toContain(row.resolved_by)
    expect(row.resolved_at).toEqual(row.updated_at)
    expect(await a.json()).toEqual({ item: projected(row) })
    expect(await b.json()).toEqual({ item: projected(row) })
    const repeat = await dismiss(plan(2), shot(102))
    check(repeat, 200)
    const listResult = await list(plan(2))
    check(listResult, 200)
    expect((await listResult.json()).items).toContainEqual(projected(row))
    expect(await stored(102)).toEqual(row)
  })
})
