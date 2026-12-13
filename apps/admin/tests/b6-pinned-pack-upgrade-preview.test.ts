// 通过真实 HTTP GET 和完整迁移读取隔离数据库；只替换登录来源与数据库连接，不执行升级。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (k: number, n: number) => `b600000${k}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => id(1, n),
  user = (n: number) => id(2, n),
  version = (n: number) => id(3, n)
const pack = 'b6_preview_fixture'
const pinDate = '2025-01-01T00:00:00.000Z'
const tieDate = '2026-05-01T08:09:10.456Z'
const trapDate = '2026-06-01T00:00:00.000Z'
const day = (n: number) => `2026-04-${String(n).padStart(2, '0')}T00:00:00.000Z`
let t: TestDb
let lightingPublishedAt: string

function login(tn: number, un = tn) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function read(query = '') {
  const path = '../src/app/api/merchant/industry-pack/upgrade-preview/route'
  const { GET } = (await import(path)) as { GET: (request: Request) => Promise<Response> }
  return GET(new Request(`http://localhost/api/merchant/industry-pack/upgrade-preview${query}`))
}
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}
async function checkpoint() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM tenant ORDER BY id) AS tenants,
      ARRAY(SELECT concat(id,':',xmin::text) FROM pack_version ORDER BY id) AS versions,
      ARRAY(SELECT concat(id,':',xmin::text) FROM pack_category ORDER BY id) AS categories,
      (SELECT count(*)::int FROM workflow_run) AS workflows`)
    ).rows
  })
}
const candidate = (version: string, publishedAt: string, addedCategoryCount: string, removedCategoryCount: string) => ({
  version,
  publishedAt,
  addedCategoryCount,
  removedCategoryCount,
})

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const seed = (await tx.query<{ published_at: Date }>("SELECT published_at FROM pack_version WHERE pack_code='lighting' AND version='1.0'")).rows[0]
    if (!seed) throw new Error('数据库种子的精确 lighting@1.0 缺失')
    lightingPublishedAt = seed.published_at.toISOString()
    await tx.query(
      `INSERT INTO industry_pack(id,code,names) VALUES ($1,$2,'{"en":"Fixture","zh-CN":"示例"}'),($3,'b6_preview_other','{"en":"Other","zh-CN":"其他"}')`,
      [id(4, 1), pack, id(4, 2)],
    )
    async function v(n: number, name: string, parent: number | null, stamp: string | null, codes: readonly string[], other = false, retire = false) {
      await tx.query(`INSERT INTO pack_version(id,pack_id,version,based_on_version_id,changelog) VALUES ($1,$2,$3,$4,'{"en":"Fixture internal text"}')`, [
        version(n),
        id(4, other ? 2 : 1),
        name,
        parent === null ? null : version(parent),
      ])
      for (const [i, code] of codes.entries()) {
        // shared 在根版本是根品类、新版本里变成子品类；同一 code 的身份、文案、结构、顺序都可以不同。
        const parentId = n !== 1 && code === 'shared' ? id(5, n * 10 + 1) : null
        await tx.query(
          `INSERT INTO pack_category(id,pack_version_id,code,names,parent_id,sort_order)
          VALUES ($1,$2,$3,$4::jsonb,$5,$6)`,
          [id(5, n * 10 + i + 1), version(n), code, JSON.stringify({ en: `Fixture ${n}.${i}`, 'zh-CN': `示例 ${n}.${i}` }), parentId, n + i],
        )
      }
      if (stamp !== null) await tx.query("UPDATE pack_version SET status='PUBLISHED',published_at=$2 WHERE id=$1", [version(n), stamp])
      if (retire) await tx.query("UPDATE pack_version SET status='RETIRED' WHERE id=$1", [version(n)])
    }
    const original = ['kept', 'shared', 'removed']
    await v(1, '1.0', null, pinDate, original, false, true)
    await v(10, '3.9', 1, tieDate, ['kept', 'shared', 'new_one', 'new_two'])
    await v(11, '3.10', 1, tieDate, [])
    for (let i = 0; i < 10; i++) await v(12 + i, `4.${i}`, 1, day(i + 1), original)
    await v(22, '90.0', 1, null, []) // 直接草稿，不应展示
    await v(23, '91.0', 1, trapDate, [], false, true) // 直接但已退役
    await v(24, '92.0', 10, trapDate, []) // 孙版本
    await v(25, '8.1', null, null, []) // 草稿锁，没有后续
    await v(26, '6.0', null, pinDate, []) // 另一分支，恰好十个候选
    for (let i = 0; i < 10; i++) await v(30 + i, `6.0.${i}`, 26, day(i + 1), [])
    await v(50, '1.0', null, pinDate, [], true)
    await v(51, '99.0', 50, trapDate, [], true) // 同名 1.0 但不同包
  })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      SELECT ('b6000001-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'b6-preview-'||n,'Fixture','示例','VN',code,pin,
          CASE WHEN n=6 THEN 'SUSPENDED' WHEN n=2 OR n=3 THEN 'ONBOARDING' ELSE 'ACTIVE' END
      FROM (VALUES (1,'${pack}','1.0'),(2,'lighting','1.0'),(3,NULL,NULL),(4,'${pack}','8.1'),(5,'${pack}','6.0'),(6,'lighting','1.0')) AS vals(n,code,pin);
    INSERT INTO user_account(id,email,display_name) SELECT ('b6000002-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'b6-preview-'||n||'@example.invalid','Fixture'
      FROM generate_series(1,10) AS n;
    INSERT INTO membership(tenant_id,user_id,role,status)
      SELECT ('b6000001-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,('b6000002-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
          (ARRAY['VIEWER','OWNER','ADMIN','EDITOR','SALES','OWNER'])[n],'ACTIVE' FROM generate_series(1,6) AS n;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(7)}','FINANCE','ACTIVE',NULL),('${tenant(1)}','${user(8)}','SALES','SUSPENDED',now());
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
  login(1)
})
describe('B6 GET /api/merchant/industry-pack/upgrade-preview', () => {
  it('无会话为 401，不查库', async () => {
    currentSession.mockResolvedValue(null)
    check(await read(), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    [1, 7],
    [1, 8],
    [1, 2],
    [6, 6],
  ])('拒绝无产品读取权限、成员或租户失效 (%i,%i)', async (tn, un) => {
    login(tn, un)
    check(await read(), 403)
  })
  it('没有存储锁定值时不猜测默认包或候选', async () => {
    login(3)
    const r = await read()
    check(r, 200)
    expect(await r.json()).toEqual({ pinned: null, candidates: [], hasMore: false })
  })
  it('入驻商户读取真的数据库 lighting@1.0，不改写为 1.0.0，不把其他包的 1.0 后继算入', async () => {
    login(2)
    const r = await read()
    check(r, 200)
    expect(await r.json()).toEqual({
      pinned: { packCode: 'lighting', version: '1.0', status: 'PUBLISHED', publishedAt: lightingPublishedAt },
      candidates: [],
      hasMore: false,
    })
  })
  it('保留已锁定草稿的状态及空发布时间，不把其他分支当候选', async () => {
    login(4)
    const r = await read()
    check(r, 200)
    expect(await r.json()).toEqual({ pinned: { packCode: pack, version: '8.1', status: 'DRAFT', publishedAt: null }, candidates: [], hasMore: false })
  })
  it('只列同包直接发布的十个后继；按发布时间和版本文本降序。品类只比较代码集合，行 ID、标签、父级变化不算增删', async () => {
    const state = await checkpoint()
    const expected = {
      pinned: { packCode: pack, version: '1.0', status: 'RETIRED', publishedAt: pinDate },
      candidates: [
        candidate('3.9', tieDate, '2', '1'),
        candidate('3.10', tieDate, '0', '3'),
        ...Array.from({ length: 8 }, (_, i) => candidate(`4.${9 - i}`, day(10 - i), '0', '0')),
      ],
      hasMore: true,
    }
    for (let i = 0; i < 2; i++) {
      const r = await read()
      check(r, 200)
      expect(await r.json()).toEqual(expected)
    }
    expect(await checkpoint()).toEqual(state)
  })
  it('恰好十个直接发布的后继不报还有更多；空品类集比较得到字符串零', async () => {
    login(5)
    const r = await read()
    check(r, 200)
    expect(await r.json()).toEqual({
      pinned: { packCode: pack, version: '6.0', status: 'PUBLISHED', publishedAt: pinDate },
      candidates: Array.from({ length: 10 }, (_, i) => candidate(`6.0.${9 - i}`, day(10 - i), '0', '0')),
      hasMore: false,
    })
  })
  it('不能用查询参数替换会话租户的锁定版本', async () => {
    login(3)
    const r = await read(`?tenantId=${tenant(1)}`)
    if (r.status === 400) {
      check(r, 400)
      return
    }
    check(r, 200)
    expect(await r.json()).toEqual({ pinned: null, candidates: [], hasMore: false })
  })
})
