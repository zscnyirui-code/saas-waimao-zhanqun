// 通过实际商户 GET/PATCH 验收；只替换真实会话和数据库连接的来源。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const key = (k: number, n: number) => `b410000${k}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n),
  user = (n: number) => key(2, n),
  cat = (n: number) => key(3, n)
const origin = 'http://localhost:3100'
const example = { en: 'Original', 'zh-CN': '存储标签', vi: 'Bản lưu' }
const legacy = '旧'.repeat(120),
  token = '0'.repeat(64)
let t: TestDb
const login = (tn: number, un: number) => currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
async function call(method: 'GET' | 'PATCH', categoryId: string, locale: string, data?: string, from: string | null = origin, mime = 'application/json') {
  const path = '../src/app/api/merchant/products/categories/[categoryId]/localized-labels/[locale]/route'
  const route = (await import(path)) as Record<
    'GET' | 'PATCH',
    (r: Request, ctx: { params: Promise<{ categoryId: string; locale: string }> }) => Promise<Response>
  >
  const headers = new Headers()
  if (method === 'PATCH') {
    if (from !== null) headers.set('origin', from)
    headers.set('content-type', mime)
  }
  return route[method](
    new Request(origin + '/api/merchant/products/categories/' + categoryId + '/localized-labels/' + locale, { method, headers, body: data }),
    { params: Promise.resolve({ categoryId, locale }) },
  )
}
const get = (n: number, locale: string) => call('GET', cat(n), locale)
const body = (expectedRevision: string, name: string) => JSON.stringify({ expectedRevision, name })
const patch = (n: number, locale: string, rev: string, name: string) => call('PATCH', cat(n), locale, body(rev, name))
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  expect(r.headers.get('cache-control')).toMatch(/\bprivate\b/i)
}
async function value(r: Response, locale: string, name: string | null) {
  check(r, 200)
  const item = (await r.json()) as { revision: string }
  expect(item).toEqual({ locale, name, revision: expect.stringMatching(/^[a-f0-9]{64}$/) })
  return item.revision
}
async function dbCat(n: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const row = (
      await tx.query<{ names: Record<string, string>; rest: Record<string, unknown>; xid: string }>(
        "SELECT names,to_jsonb(c)-'names' AS rest,xmin::text AS xid FROM product_category c WHERE id=$1",
        [cat(n)],
      )
    ).rows[0]
    if (!row) throw Error('缺少分类夹具')
    return row
  })
}
async function adjacent() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
      ARRAY(SELECT concat(id,':',xmin::text) FROM pack_category ORDER BY id) AS packs,
      ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits,
      ARRAY(SELECT concat(id,':',xmin::text) FROM event_outbox ORDER BY id) AS events,
      ARRAY(SELECT concat(id,':',xmin::text) FROM site_release ORDER BY id) AS releases`)
    ).rows
  })
}
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [n, status] of [
      [1, 'ACTIVE'],
      [2, 'ONBOARDING'],
      [3, 'SUSPENDED'],
    ] as const)
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [tenant(n), `b4-label-${n}`, status],
      )
    for (const [n, tn, role, inactive] of [
      [1, 1, 'OWNER', false],
      [2, 1, 'ADMIN', false],
      [3, 1, 'EDITOR', false],
      [4, 1, 'SALES', false],
      [5, 1, 'VIEWER', false],
      [6, 1, 'FINANCE', false],
      [7, 1, 'EDITOR', true],
      [8, 2, 'OWNER', false],
      [9, 3, 'OWNER', false],
    ] as const) {
      await tx.query(`INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')`, [user(n), `b4-label-${n}@example.invalid`])
      await tx.query(`INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,$3,$4,CASE WHEN $5::boolean THEN now() END)`, [
        tenant(tn),
        user(n),
        role,
        inactive ? 'SUSPENDED' : 'ACTIVE',
        inactive,
      ])
    }
    for (let n = 1; n <= 14; n++) {
      const tn = n === 13 ? 2 : n === 14 ? 3 : 1
      const names = n === 13 ? { en: 'Other only' } : n === 8 ? { ...example, en: legacy } : example
      await tx.query(
        `INSERT INTO product_category(id,tenant_id,parent_id,name_zh,slug,sort_order,pack_category_code,names)
        VALUES ($1,$2,$3,'旧中文名称',$4,$5,'legacy_pack_code',$6::jsonb)`,
        [cat(n), tenant(tn), n === 1 || tn !== 1 ? null : cat(1), `fixture-category-${n}`, 90 - n, JSON.stringify(names)],
      )
    }
    await tx.query(`INSERT INTO product(id,tenant_id,category_id,name_zh,slug) VALUES ($1,$2,$3,'示例','fixture-product')`, [key(4, 1), tenant(1), cat(3)])
  })
  expect((await dbCat(3)).rest.parent_id).toBe(cat(1))
  expect((await adjacent())[0]).toBeDefined()
}, 120_000)
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
  login(1, 1)
})
afterAll(async () => {
  await t?.close()
})
describe('B4 商户产品分类：逐语言标签', () => {
  it('两个方法均要求登录', async () => {
    currentSession.mockResolvedValue(null)
    check(await get(1, 'en'), 401)
    check(await patch(1, 'en', token, 'Name'), 401)
  })
  it('销售和浏览者可读不可写；财务、停用成员、其他租户用户和停用租户都不能读写', async () => {
    const old = await dbCat(2)
    for (const u of [4, 5]) {
      login(1, u)
      const rev = await value(await get(2, 'en'), 'en', example.en)
      check(await patch(2, 'en', rev, 'Name'), 403)
    }
    for (const [tn, u, n] of [
      [1, 6, 2],
      [1, 7, 2],
      [1, 8, 2],
      [3, 9, 14],
    ] as const) {
      login(tn, u)
      check(await get(n, 'en'), 403)
      check(await patch(n, 'en', token, 'Name'), 403)
    }
    expect(await dbCat(2)).toEqual(old)
  })
  it('路径只接受开放语言精确值和 UUID，数据库中已有但未开放的语言也不能改', async () => {
    const state = await dbCat(2)
    for (const locale of ['zh', 'zh-cn', 'zh_Hant', 'vi', 'EN']) {
      check(await get(2, locale), 400)
      check(await patch(2, locale, token, 'Name'), 400)
    }
    check(await call('GET', 'not-a-uuid', 'en'), 400)
    check(await call('PATCH', 'not-a-uuid', 'en', body(token, 'Name')), 400)
    expect(await dbCat(2)).toEqual(state)
  })
  it('其他租户与不存在的分类读写同为 404；入驻商户可修改自己分类', async () => {
    for (const method of ['GET', 'PATCH'] as const) {
      const query = (n: number) => call(method, cat(n), 'en', method === 'GET' ? undefined : body(token, 'Name'))
      const other = await query(13),
        missing = await query(99)
      check(other, 404)
      check(missing, 404)
      expect(await other.json()).toEqual(await missing.json())
    }
    login(2, 8)
    const current = await value(await get(13, 'en'), 'en', 'Other only')
    await value(await patch(13, 'en', current, 'Own edit'), 'en', 'Own edit')
  })
  it('读取三个独立键；缺繁体返回 null，不回退简体、英文或旧中文名，不修改行', async () => {
    const before = await dbCat(2)
    for (const [locale, name] of [
      ['en', example.en],
      ['zh-CN', example['zh-CN']],
      ['zh-TW', null],
    ] as const)
      await value(await get(2, locale), locale, name)
    expect(await dbCat(2)).toEqual(before)
  })
  it('编辑只改一个名称。保留其他键（含未开放语言）、旧中文名、树、包映射及产品；不审计、不发布、不发事件', async () => {
    login(1, 3)
    const before = await dbCat(3),
      parent = await dbCat(1),
      elsewhere = await adjacent()
    const old = await value(await get(3, 'zh-TW'), 'zh-TW', null)
    const newName = '儲存分類'
    const fresh = await value(await patch(3, 'zh-TW', old, `  ${newName}  `), 'zh-TW', newName)
    expect(fresh).not.toBe(old)
    expect(await value(await get(3, 'zh-TW'), 'zh-TW', newName)).toBe(fresh)
    const saved = await dbCat(3)
    expect(saved.rest).toEqual(before.rest)
    expect(saved.names).toEqual({ ...example, 'zh-TW': newName })
    expect(await dbCat(1)).toEqual(parent)
    expect(await adjacent()).toEqual(elsewhere)
  })
  it('ADMIN 用旧 token 重放相同名称成功且不重写，旧 token 改为另一名称冲突', async () => {
    login(1, 2)
    const old = await value(await get(4, 'en'), 'en', example.en)
    const fresh = await value(await patch(4, 'en', old, 'New'), 'en', 'New')
    const saved = await dbCat(4)
    expect(await value(await patch(4, 'en', old, ' New '), 'en', 'New')).toBe(fresh)
    check(await patch(4, 'en', old, 'Different'), 409)
    expect(await dbCat(4)).toEqual(saved)
  })
  it('只修改同级其他语言不使本语言 token 过期', async () => {
    const en = await value(await get(5, 'en'), 'en', example.en)
    const zh = await value(await get(5, 'zh-CN'), 'zh-CN', example['zh-CN'])
    await value(await patch(5, 'zh-CN', zh, '新标签'), 'zh-CN', '新标签')
    expect(await value(await get(5, 'en'), 'en', example.en)).toBe(en)
    await value(await patch(5, 'en', en, 'New label'), 'en', 'New label')
    expect((await dbCat(5)).names).toEqual({ ...example, en: 'New label', 'zh-CN': '新标签' })
  })
  it('允许恰好 100 个非 BMP 码点；实际 UTF-8 字节超 2048 拒绝，恰好 2048 成功', async () => {
    const name = '🌱'.repeat(100),
      rev = await value(await get(6, 'en'), 'en', example.en),
      before = await dbCat(6)
    const raw = body(rev, name),
      padded = raw + ' '.repeat(2048 - Buffer.byteLength(raw, 'utf8'))
    expect(Buffer.byteLength(padded, 'utf8')).toBe(2048)
    const large = await call('PATCH', cat(6), 'en', padded + ' ')
    expect([400, 413]).toContain(large.status)
    expect(large.headers.get('cache-control')).toMatch(/\bno-store\b/i)
    expect(await dbCat(6)).toEqual(before)
    await value(await call('PATCH', cat(6), 'en', padded), 'en', name)
  })
  it('超过上限的既有标签不截断，可使用它返回的 token 改为合规值', async () => {
    const rev = await value(await get(8, 'en'), 'en', legacy)
    await value(await patch(8, 'en', rev, 'Short'), 'en', 'Short')
    expect((await dbCat(8)).names).toEqual({ ...example, en: 'Short' })
  })
  it('拒绝删除、空白、超长、裁剪前的控制字符、不合法版本及额外请求字段，不留写入', async () => {
    const rev = await value(await get(7, 'en'), 'en', example.en),
      before = await dbCat(7)
    const invalid: unknown[] = [
      {},
      [],
      null,
      { expectedRevision: rev },
      { name: 'Valid' },
      ...[null, 7, {}, '', '  ', '🌱'.repeat(101), '\tLabel', 'Label\n', 'A\u0001B', 'A\u007fB', 'A\u0085B', 'A\u009fB'].map((name) => ({
        expectedRevision: rev,
        name,
      })),
      { expectedRevision: 'A'.repeat(64), name: 'Valid' },
      { expectedRevision: '123', name: 'Valid' },
      { expectedRevision: rev, name: 'Valid', locale: 'vi' },
      { expectedRevision: rev, name: 'Valid', tenantId: tenant(2) },
    ]
    for (const v of invalid) check(await call('PATCH', cat(7), 'en', JSON.stringify(v)), 400)
    check(await call('PATCH', cat(7), 'en', '{invalid'), 400)
    expect(await dbCat(7)).toEqual(before)
  })
  it('PATCH 仅接受同源 JSON；不能因来路或格式错误发生更新', async () => {
    const rev = await value(await get(9, 'en'), 'en', example.en),
      before = await dbCat(9)
    for (const [from, mime] of [
      [null, 'application/json'],
      ['https://other.invalid', 'application/json'],
      [origin, 'text/plain'],
    ] as const) {
      const r = await call('PATCH', cat(9), 'en', body(rev, 'Change'), from, mime)
      expect([400, 403, 415]).toContain(r.status)
      expect(r.headers.get('cache-control')).toMatch(/\bno-store\b/i)
    }
    expect(await dbCat(9)).toEqual(before)
  })
  it('并发修改不同语言均成功，不丢任何一个键；原生 PG 用独立池连接', async () => {
    for (const n of [10, 11]) {
      const a = await value(await get(n, 'en'), 'en', example.en),
        b = await value(await get(n, 'zh-TW'), 'zh-TW', null)
      const [x, y] = await Promise.all([patch(n, 'en', a, 'Revised'), patch(n, 'zh-TW', b, '新分類')])
      await value(x, 'en', 'Revised')
      await value(y, 'zh-TW', '新分類')
      expect((await dbCat(n)).names).toEqual({ ...example, en: 'Revised', 'zh-TW': '新分類' })
    }
  })
  it('并发修改同一语言不同名称只允许一次成功，持久化获胜者', async () => {
    const rev = await value(await get(12, 'en'), 'en', example.en)
    const [a, b] = await Promise.all([patch(12, 'en', rev, 'One'), patch(12, 'en', rev, 'Two')])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const [winner, loser, desired] = a.status === 200 ? ([a, b, 'One'] as const) : ([b, a, 'Two'] as const)
    check(loser, 409)
    const fresh = await value(winner, 'en', desired)
    expect(await value(await get(12, 'en'), 'en', desired)).toBe(fresh)
    expect((await dbCat(12)).names).toEqual({ ...example, en: desired })
  })
})
