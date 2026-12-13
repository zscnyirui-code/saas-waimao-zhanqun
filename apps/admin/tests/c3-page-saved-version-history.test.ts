// 直调真实 HTTP 处理函数；只替换会话、数据库连接，包含从正式草稿保存入口产生的两次版本。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { InquiryForm, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createHomeDraft, saveDraft } from '../src/server/pages.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const key = (k: number, n: number) => `c300000${k}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n),
  user = (n: number) => key(2, n),
  site = (n: number) => key(3, n),
  page = (n: number) => key(4, n)
const epoch = Date.UTC(2026, 0, 1, 12)
const types = ['SYSTEM', 'USER', 'AI'] as const
let t: TestDb
let savedPageId: string

function login(tn: number, un: number) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function call(pageId: string, compare: boolean, query: string) {
  const listPath = '../src/app/api/merchant/pages/[pageId]/saved-versions/route'
  const comparePath = '../src/app/api/merchant/pages/[pageId]/saved-versions/compare/route'
  const { GET } = (await import(compare ? comparePath : listPath)) as { GET: (req: Request, ctx: { params: Promise<{ pageId: string }> }) => Promise<Response> }
  return GET(new Request(`http://localhost/api/merchant/pages/${pageId}/saved-versions${compare ? '/compare' : ''}${query}`), {
    params: Promise.resolve({ pageId }),
  })
}
const history = (id: string, query = '') => call(id, false, query)
const diff = (id: string, from: number, to: number) => call(id, true, `?from=${from}&to=${to}`)
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}
const delta = (fromVersion: number, toVersion: number, en: string, cn: string, tw: string) => ({
  fromVersion,
  toVersion,
  locales: [
    { locale: 'en', change: en },
    { locale: 'zh-CN', change: cn },
    { locale: 'zh-TW', change: tw },
  ],
})
const item = (n: number) => ({ version: n, authorType: types[n % 3], createdAt: new Date(epoch - n * 1000).toISOString() })
function doc(n: number): Record<string, unknown> {
  if (n === 1) return { en: { a: 1, b: 2 }, 'zh-CN': {}, 'zh-TW': null }
  if (n === 2) return { en: { b: 2, a: 1 }, 'zh-TW': {} }
  if (n === 3) return { en: { a: 2 }, 'zh-TW': {} }
  if (n === 4) return { en: 'fixture', 'zh-CN': false, 'zh-TW': [] }
  return {}
}
async function state() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM page ORDER BY id) AS pages,
      ARRAY(SELECT concat(id,':',xmin::text) FROM page_version ORDER BY id) AS versions,
      (SELECT count(*)::int FROM site_release) AS published`)
    ).rows
  })
}
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenant(1)}','c3-history-a','Fixture A','甲','VN','lighting','1.0','ACTIVE'),
      ('${tenant(2)}','c3-history-b','Fixture B','乙','VN','lighting','1.0','ONBOARDING'),
      ('${tenant(3)}','c3-history-c','Fixture C','丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name)
      SELECT ('c3000002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'c3-history-' || i || '@example.invalid','Fixture' FROM generate_series(1,8) AS i;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(1)}','EDITOR','ACTIVE',NULL),('${tenant(1)}','${user(2)}','VIEWER','ACTIVE',NULL),
      ('${tenant(1)}','${user(3)}','ADMIN','ACTIVE',NULL),('${tenant(2)}','${user(4)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${user(5)}','SALES','ACTIVE',NULL),('${tenant(1)}','${user(6)}','FINANCE','ACTIVE',NULL),
      ('${tenant(1)}','${user(7)}','EDITOR','SUSPENDED',now()),('${tenant(3)}','${user(8)}','OWNER','ACTIVE',NULL);
    INSERT INTO site(id,tenant_id) VALUES ('${site(1)}','${tenant(1)}'),('${site(2)}','${tenant(2)}');
    INSERT INTO page(id,tenant_id,site_id,route,page_type,draft_version) VALUES
      ('${page(1)}','${tenant(1)}','${site(1)}','/history','CUSTOM',54),('${page(2)}','${tenant(1)}','${site(1)}','/empty','CUSTOM',0),
      ('${page(3)}','${tenant(2)}','${site(2)}','/','HOME',1);
    INSERT INTO page_version(tenant_id,page_id,version,author_type,data) VALUES ('${tenant(2)}','${page(3)}',1,'SYSTEM','{"schemaVersion":1,"locales":{}}');
    RESET ROLE;
  `)
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (let n = 1; n <= 53; n++) {
      const { authorType, createdAt } = item(n)
      await tx.query(
        `INSERT INTO page_version(tenant_id,page_id,version,author_type,author_id,data,locked_block_ids,created_at)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,ARRAY['fixture-private-block'],$7)`,
        [tenant(1), page(1), n, authorType, authorType === 'USER' ? user(1) : null, JSON.stringify({ schemaVersion: 1, locales: doc(n) }), createdAt],
      )
    }
  })
  const live = (title: string): PageData => ({
    root: { props: { title } },
    content: [{ type: 'InquiryForm', props: { id: 'fixture-form', ...InquiryForm.defaults } }],
  })
  const session = { tenantId: tenant(1), userId: user(1) }
  const created = await createHomeDraft(t.db, session, site(1), 'en', live('Private original'))
  savedPageId = created.pageId
  const updated = await saveDraft(t.db, session, {
    pageId: savedPageId,
    locale: 'en',
    baseVersion: 1,
    data: live('Private revision'),
    requiredBlockIds: ['fixture-form'],
  })
  expect(updated).toEqual({ ok: true, draftVersion: 2 })
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
  login(1, 1)
})

describe('C3 商户已保存的页面版本历史和比较', () => {
  it('两个接口未登录均为 401，不查库', async () => {
    currentSession.mockResolvedValue(null)
    check(await history(page(1)), 401)
    check(await diff(page(1), 1, 2), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    [1, 5],
    [1, 6],
    [1, 7],
    [1, 4],
    [3, 8],
  ])('所需权限、成员或租户失效时两接口均为 403 (%i,%i)', async (tn, un) => {
    login(tn, un)
    check(await history(page(1)), 403)
    check(await diff(page(1), 1, 2), 403)
  })
  it('参数必须是单个正十进制 INT32；两个比较端点都必需，非法页面 UUID 为 400', async () => {
    check(await history('invalid'), 400)
    check(await diff('invalid', 1, 2), 400)
    for (const q of ['?before=', '?before=0', '?before=-1', '?before=1.0', '?before=1e2', '?before=2147483648', '?before=1&before=2'])
      check(await history(page(1), q), 400)
    for (const q of [
      '',
      '?from=1',
      '?to=2',
      '?from=&to=2',
      '?from=0&to=1',
      '?from=1&to=2147483648',
      '?from=1&to=2.5',
      '?from=1&from=2&to=1',
      '?from=1&to=2&to=3',
    ])
      check(await call(page(1), true, q), 400)
    check(await history(page(1), '?before=2147483647'), 200)
  })
  it('已建但未保存的页面返回空列表；跨租户、缺页、缺版本用相同通用 404，入驻中的拥有者可读自己的', async () => {
    check(await history(page(2)), 200)
    expect(await (await history(page(2))).json()).toEqual({ currentDraftVersion: 0, versions: [], nextBefore: null })
    const absent = await history(page(99))
    check(absent, 404)
    const error = await absent.json()
    for (const r of [
      await history(page(3)),
      await diff(page(3), 1, 1),
      await diff(page(99), 1, 1),
      await diff(page(1), 54, 1),
      await diff(page(1), 1, 54),
      await diff(page(2), 1, 2),
    ]) {
      check(r, 404)
      expect(await r.json()).toEqual(error)
    }
    login(2, 4)
    check(await history(page(3)), 200)
    const own = await diff(page(3), 1, 1)
    check(own, 200)
    expect(await own.json()).toEqual(delta(1, 1, 'ABSENT_BOTH', 'ABSENT_BOTH', 'ABSENT_BOTH'))
  })
  it('最新列表仅返回元数据，按已存版本号降序而非写入日期；草稿号与历史最大值分开', async () => {
    login(1, 2)
    const r = await history(page(1))
    check(r, 200)
    expect(await r.json()).toEqual({ currentDraftVersion: 54, versions: Array.from({ length: 50 }, (_, i) => item(53 - i)), nextBefore: 4 })
    const tail = await history(page(1), '?before=4')
    check(tail, 200)
    expect(await tail.json()).toEqual({ currentDraftVersion: 54, versions: [item(3), item(2), item(1)], nextBefore: null })
    const exact = await history(page(1), '?before=51')
    check(exact, 200)
    expect(await exact.json()).toEqual({ currentDraftVersion: 54, versions: Array.from({ length: 50 }, (_, i) => item(50 - i)), nextBefore: null })
    const empty = await history(page(1), '?before=1')
    check(empty, 200)
    expect(await empty.json()).toEqual({ currentDraftVersion: 54, versions: [], nextBefore: null })
  })
  it('按语言键和 JSONB 值有方向地比较，仅返回变更类型；同版本、不存在、无效值不混淆', async () => {
    login(1, 3)
    const before = await state()
    for (const expected of [
      delta(1, 2, 'UNCHANGED', 'REMOVED', 'UNAVAILABLE'),
      delta(2, 1, 'UNCHANGED', 'ADDED', 'UNAVAILABLE'),
      delta(2, 3, 'CHANGED', 'ABSENT_BOTH', 'UNCHANGED'),
      delta(1, 1, 'UNCHANGED', 'UNCHANGED', 'UNAVAILABLE'),
      delta(4, 5, 'UNAVAILABLE', 'UNAVAILABLE', 'UNAVAILABLE'),
      delta(5, 4, 'UNAVAILABLE', 'UNAVAILABLE', 'UNAVAILABLE'),
    ]) {
      const r = await diff(page(1), expected.fromVersion, expected.toVersion)
      check(r, 200)
      expect(await r.json()).toEqual(expected)
    }
    expect(await state()).toEqual(before)
  })
  it('真实商户创建、再次保存首页后，两版均可读且英文显示已改；读取不会发布或恢复', async () => {
    const before = await state()
    const r = await history(savedPageId)
    check(r, 200)
    const iso = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(await r.json()).toEqual({
      currentDraftVersion: 2,
      versions: [
        { version: 2, authorType: 'USER', createdAt: iso },
        { version: 1, authorType: 'USER', createdAt: iso },
      ],
      nextBefore: null,
    })
    const compared = await diff(savedPageId, 1, 2)
    check(compared, 200)
    expect(await compared.json()).toEqual(delta(1, 2, 'CHANGED', 'ABSENT_BOTH', 'ABSENT_BOTH'))
    expect(await state()).toEqual(before)
  })
})
