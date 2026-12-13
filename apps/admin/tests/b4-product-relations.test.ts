// 完整迁移的隔离库，通过真实 GET/PUT 入口验证，只替换会话与连接。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const key = (kind: number, n: number) => `b400000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n)
const user = (n: number) => key(2, n)
const product = (n: number) => key(3, n)
const relation = (n: number) => key(4, n)
const stamp = '2026-01-03T04:05:06.789Z'
const origin = 'http://127.0.0.1:3100'
const kinds = ['RELATED', 'ACCESSORY', 'ALTERNATIVE'] as const
let t: TestDb

function login(tn: number, un: number) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function list(productId: string, query = '') {
  const path = '../src/app/api/merchant/products/[productId]/relations/route'
  const { GET } = (await import(path)) as { GET: (r: Request, ctx: { params: Promise<{ productId: string }> }) => Promise<Response> }
  return GET(new Request(`${origin}/api/merchant/products/${productId}/relations${query}`), { params: Promise.resolve({ productId }) })
}
async function put(productId: string, relatedProductId: string, kind: string, opts: { origin?: string | null; body?: string } = {}) {
  const path = '../src/app/api/merchant/products/[productId]/relations/[relatedProductId]/[kind]/route'
  const { PUT } = (await import(path)) as {
    PUT: (r: Request, ctx: { params: Promise<{ productId: string; relatedProductId: string; kind: string }> }) => Promise<Response>
  }
  const h = new Headers()
  if (opts.origin !== null) h.set('Origin', opts.origin ?? origin)
  return PUT(
    new Request(`${origin}/api/merchant/products/${productId}/relations/${relatedProductId}/${kind}`, { method: 'PUT', headers: h, body: opts.body }),
    { params: Promise.resolve({ productId, relatedProductId, kind }) },
  )
}
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}

type Row = { id: string; related_product_id: string; kind: string; sort_order: number; created_at: Date; version: string }
async function rows(n: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<Row>(
        `SELECT id,related_product_id,kind,sort_order,created_at,xmin::text AS version FROM product_relation WHERE product_id=$1 ORDER BY id`,
        [product(n)],
      )
    ).rows
  })
}
function publicItem(r: Row) {
  return { id: r.id, relatedProductId: r.related_product_id, kind: r.kind, sortOrder: r.sort_order, createdAt: r.created_at.toISOString() }
}
async function unchangedTables() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
      ARRAY(SELECT concat(id,':',xmin::text) FROM price_tier ORDER BY id) AS prices,
      ARRAY(SELECT concat(id,':',xmin::text) FROM product_revision ORDER BY id) AS revisions,
      ARRAY(SELECT concat(id,':',xmin::text) FROM site_release ORDER BY id) AS releases`)
    ).rows
  })
}
const pageItem = (i: number) => ({ id: relation(i), relatedProductId: product(i + 1), kind: kinds[(i - 1) % 3], sortOrder: 54 - i, createdAt: stamp })

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenant(1)}','b4-relations-a','Fixture A','甲','VN','lighting','1.0','ACTIVE'),
      ('${tenant(2)}','b4-relations-b','Fixture B','乙','VN','lighting','1.0','ONBOARDING'),
      ('${tenant(3)}','b4-relations-c','Fixture C','丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name)
      SELECT ('b4000002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'b4-rel' || i || '@example.invalid','Fixture ' || i FROM generate_series(1,9) AS i;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(1)}','EDITOR','ACTIVE',NULL), ('${tenant(1)}','${user(2)}','ADMIN','ACTIVE',NULL),
      ('${tenant(1)}','${user(3)}','OWNER','ACTIVE',NULL), ('${tenant(2)}','${user(4)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${user(5)}','SALES','ACTIVE',NULL), ('${tenant(1)}','${user(6)}','VIEWER','ACTIVE',NULL),
      ('${tenant(1)}','${user(7)}','FINANCE','ACTIVE',NULL), ('${tenant(1)}','${user(8)}','EDITOR','SUSPENDED',now()),
      ('${tenant(3)}','${user(9)}','OWNER','ACTIVE',NULL);
    INSERT INTO product (id,tenant_id,name_zh,slug)
      SELECT ('b4000003-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'${tenant(1)}','示例 ' || i,'b4-item-' || i
      FROM generate_series(1,62) AS i;
    INSERT INTO product(id,tenant_id,name_zh,slug) VALUES
      ('${product(80)}','${tenant(2)}','乙一','b4-other-1'),('${product(81)}','${tenant(2)}','乙二','b4-other-2');
    INSERT INTO product_relation(id,tenant_id,product_id,related_product_id,kind,sort_order,created_at)
      SELECT ('b4000004-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'${tenant(1)}','${product(1)}',
        ('b4000003-0000-4000-8000-' || lpad((i+1)::text,12,'0'))::uuid,(ARRAY['RELATED','ACCESSORY','ALTERNATIVE'])[(i-1)%3+1],54-i,'${stamp}'
      FROM generate_series(53,1,-1) AS i;
    INSERT INTO product_relation(id,tenant_id,product_id,related_product_id,kind,sort_order,created_at) VALUES
      ('${relation(80)}','${tenant(2)}','${product(80)}','${product(81)}','ALTERNATIVE',5,'${stamp}'),
      ('${relation(101)}','${tenant(1)}','${product(56)}','${product(57)}','ACCESSORY',-7,'${stamp}');
    INSERT INTO price_tier(tenant_id,product_id,kind,currency,price_minor) VALUES ('${tenant(1)}','${product(58)}','COST','USD',123);
    INSERT INTO product_revision(tenant_id,product_id,revision,snapshot,author_type) VALUES ('${tenant(1)}','${product(58)}',1,'{}','SYSTEM');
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

describe('B4 GET/PUT 商户产品的定向关联', () => {
  it('两个入口未登录均为 401，不查询数据库', async () => {
    currentSession.mockResolvedValue(null)
    check(await list(product(1)), 401)
    check(await put(product(61), product(62), 'RELATED'), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it('业务和只读成员可看但不可写，财务、非本租户、停用成员/租户不可看或写', async () => {
    for (const u of [5, 6]) {
      login(1, u)
      check(await list(product(1)), 200)
      check(await put(product(61), product(62), 'RELATED'), 403)
    }
    for (const [tn, un] of [
      [1, 7],
      [1, 4],
      [1, 8],
      [3, 9],
    ] as const) {
      login(tn, un)
      check(await list(product(1)), 403)
      check(await put(product(61), product(62), 'RELATED'), 403)
    }
    expect(await rows(61)).toEqual([])
  })
  it('空关联和不存在的产品有区别；其他租户与不存在的产品返回相同 404，入驻商户能看自己的', async () => {
    const empty = await list(product(55))
    check(empty, 200)
    expect(await empty.json()).toEqual({ items: [], nextCursor: null })
    const absent = await list(product(99)),
      other = await list(product(80))
    check(absent, 404)
    check(other, 404)
    expect(await other.json()).toEqual(await absent.json())
    login(2, 4)
    const own = await list(product(80))
    check(own, 200)
    expect(await own.json()).toEqual({
      items: [{ id: relation(80), relatedProductId: product(81), kind: 'ALTERNATIVE', sortOrder: 5, createdAt: stamp }],
      nextCursor: null,
    })
  })
  it('只返回允许字段，严格按关系 UUID 升序取 50 条；下一页用排他游标，无跨产品数据', async () => {
    const first = await list(product(1))
    check(first, 200)
    const body = await first.json()
    expect(body).toEqual({ items: Array.from({ length: 50 }, (_, i) => pageItem(i + 1)), nextCursor: relation(50) })
    const next = await list(product(1), `?after=${body.nextCursor}`)
    check(next, 200)
    expect(await next.json()).toEqual({ items: [pageItem(51), pageItem(52), pageItem(53)], nextCursor: null })
  })
  it('剩余恰好 50 条时不多发游标，超过末尾返回空页', async () => {
    const exact = await list(product(1), `?after=${relation(3)}`)
    check(exact, 200)
    expect(await exact.json()).toEqual({ items: Array.from({ length: 50 }, (_, i) => pageItem(i + 4)), nextCursor: null })
    const end = await list(product(1), `?after=${relation(99)}`)
    check(end, 200)
    expect(await end.json()).toEqual({ items: [], nextCursor: null })
  })
  it('拒绝非法产品/游标/类型、自关联（含大小写不同的同一 UUID）；不写关系', async () => {
    check(await list('bad'), 400)
    for (const query of ['?after=', '?after=invalid', `?after=${relation(1)}&after=${relation(2)}`]) check(await list(product(1), query), 400)
    for (const [src, dst, kind] of [
      ['bad', product(62), 'RELATED'],
      [product(62), 'bad', 'RELATED'],
      [product(62), product(61), 'INVALID'],
      [product(62), product(61), 'related'],
      [product(62), product(62).toUpperCase(), 'RELATED'],
    ] as const) {
      check(await put(src, dst, kind), 400)
    }
    expect(await rows(62)).toEqual([])
  })
  it('跨来源或无 Origin 的 PUT 和非空正文都不产生关系', async () => {
    for (const host of [null, 'https://other.example.invalid']) check(await put(product(62), product(61), 'ACCESSORY', { origin: host }), 403)
    check(await put(product(62), product(61), 'ACCESSORY', { body: '{"sortOrder":1}' }), 400)
    expect(await rows(62)).toEqual([])
  })
  it('任一端缺失或属于其他租户均为同一通用 404，不误写', async () => {
    const absent = await put(product(99), product(61), 'RELATED')
    check(absent, 404)
    const expected = await absent.json()
    for (const [a, b] of [
      [61, 99],
      [61, 81],
      [80, 61],
      [80, 81],
    ] as const) {
      const r = await put(product(a), product(b), 'RELATED')
      check(r, 404)
      expect(await r.json()).toEqual(expected)
    }
    expect(await rows(61)).toEqual([])
    expect(await rows(80)).toHaveLength(1)
  })
  it('已有边幂等：保留原 ID、非默认排序、时间，连数据库行版本也不变', async () => {
    login(1, 2)
    const before = await rows(56)
    expect(before).toHaveLength(1)
    const r = await put(product(56), product(57), 'ACCESSORY')
    check(r, 200)
    expect(await r.json()).toEqual({ item: { id: relation(101), relatedProductId: product(57), kind: 'ACCESSORY', sortOrder: -7, createdAt: stamp } })
    expect(await rows(56)).toEqual(before)
  })
  it('创建单向关联、同向可有多个种类；重试不变，反向不自动出现，产品、价格、版本、发布不变', async () => {
    const untouched = await unchangedTables()
    for (const kind of kinds) {
      const r = await put(product(58), product(59), kind)
      check(r, 200)
      const edges = await rows(58)
      const row = edges.find((e) => e.kind === kind)
      if (!row) throw new Error('未持久化本次关联')
      expect(row.related_product_id).toBe(product(59))
      expect(row.sort_order).toBe(0)
      expect(await r.json()).toEqual({ item: publicItem(row) })
      const replay = await put(product(58), product(59), kind)
      check(replay, 200)
      expect(await replay.json()).toEqual({ item: publicItem(row) })
      expect(await rows(58)).toEqual(edges)
    }
    const edges = await rows(58)
    expect(edges).toHaveLength(3)
    const listed = await list(product(58))
    check(listed, 200)
    expect(await listed.json()).toEqual({ items: edges.map(publicItem), nextCursor: null })
    expect(await rows(59)).toEqual([])
    expect(await unchangedTables()).toEqual(untouched)
  })
  it('两个同时到达的首次请求仅建立一条边，返回相同持久化结果', async () => {
    login(1, 3)
    const go = () => put(product(60), product(61), 'ALTERNATIVE')
    const [a, b] = await Promise.all([go(), go()])
    check(a, 200)
    check(b, 200)
    const edges = await rows(60)
    const row = edges[0]
    if (!row) throw new Error('并行请求没有持久化结果')
    expect(edges).toHaveLength(1)
    expect(await a.json()).toEqual({ item: publicItem(row) })
    expect(await b.json()).toEqual({ item: publicItem(row) })
    expect(await rows(61)).toEqual([])
  })
})
