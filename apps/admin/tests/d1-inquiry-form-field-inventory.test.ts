// 独立的草稿配置验收；不接收、不提交任何询盘，只替换会话与 DB 连接。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const key = (kind: number, n: number) => `d100000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n),
  user = (n: number) => key(2, n),
  site = (n: number) => key(3, n),
  page = (n: number) => key(4, n)
let t: TestDb

function login(tn: number, un: number) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function read(siteId: string, query = '?locale=en') {
  const path = '../src/app/api/merchant/sites/[siteId]/inquiry-form-fields/route'
  const { GET } = (await import(path)) as { GET: (req: Request, ctx: { params: Promise<{ siteId: string }> }) => Promise<Response> }
  return GET(new Request(`http://localhost/api/merchant/sites/${siteId}/inquiry-form-fields${query}`), { params: Promise.resolve({ siteId }) })
}
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}

const data = (content: unknown[]) => ({ root: { props: { title: 'Private fixture title' } }, content })
const form = (id: string, extraFields: string[]) => ({
  type: 'InquiryForm',
  props: { id, title: 'Fixture title', submitLabel: 'Fixture send', successMessage: 'Fixture message', consentText: 'Fixture consent', extraFields },
})
const section = (id: string, children: unknown[]) => ({
  type: 'Section',
  props: { id, children, background: 'default', width: 'container', padding: 'normal' },
})
const spacer = (id: string) => ({ type: 'Spacer', props: { id, size: 'md', divider: false } })
const nested = data([
  {
    type: 'Columns',
    props: {
      id: 'two-columns',
      ratio: '1:1',
      stackOrder: 'first',
      first: [section('inner', [form('nested', ['attachment', 'quantity', 'company'])])],
      second: [form('second', [])],
      third: [],
    },
  },
  {
    ...spacer('spacing'),
    props: { ...spacer('spacing').props, children: [form('not-in-a-slot', ['phone'])], metadata: { content: [form('also-not-a-block', ['country'])] } },
  },
])
// 合法的单个富文本区块：字符数未达 128 Ki，而数据库 UTF-8 字节数超限。
const large = data([
  form('discard-size', ['quantity']),
  {
    type: 'RichText',
    props: { id: 'bulk', width: 'normal', content: { blocks: Array.from({ length: 12 }, () => ({ type: 'p', children: [{ text: '字'.repeat(3900) }] })) } },
  },
])
const many = data([
  form('discard-count', []),
  ...Array.from({ length: 5 }, (_, i) =>
    section(
      `s-${i}`,
      Array.from({ length: 50 }, (_, j) => spacer(`s-${i}-${j}`)),
    ),
  ),
])
const deep = data([form('discard-depth', []), Array.from({ length: 20 }, (_, i) => i).reduce<unknown>((x, i) => section(`depth-${i}`, [x]), spacer('last'))])
function drafts(n: number): Record<string, unknown> {
  switch (n) {
    case 1:
      return { en: nested, 'zh-CN': data([form('zh-only', ['phone'])]) }
    case 2:
      return { 'zh-CN': data([form('no-fallback', ['company'])]) }
    case 3:
      return { en: null }
    case 4:
      return { en: { root: { props: { title: 'Fixture' } }, content: {} } }
    case 5:
      return { en: data([form('discard-invalid', ['country']), form('bad-enum', ['unknown'])]) }
    case 6:
      return { en: large }
    case 7:
      return { en: many }
    case 8:
      return { en: deep }
    case 9:
      return { en: data([spacer('ordinary')]), 'zh-CN': large }
    case 10:
      return { en: data([form('not a valid ID', ['country'])]) }
    case 11:
      return { en: 'not-an-object' }
    case 12:
      return { en: data([{ type: 'InquiryForm', props: { id: 'missing-fields' } }]) }
    case 13:
      return { en: data([form('all', ['attachment', 'country', 'company', 'quantity', 'phone'])]) }
    default:
      return { en: data([]) }
  }
}
async function state() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM page ORDER BY id) AS pages,
      (SELECT count(*)::int FROM page_version) AS versions,(SELECT count(*)::int FROM site_release) AS releases,
      (SELECT count(*)::int FROM inquiry) AS inquiries,(SELECT count(*)::int FROM workflow_run) AS runs`)
    ).rows
  })
}
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenant(1)}','d1-inventory-a','Fixture A','甲','VN','lighting','1.0','ACTIVE'),
      ('${tenant(2)}','d1-inventory-b','Fixture B','乙','VN','lighting','1.0','ONBOARDING'),
      ('${tenant(3)}','d1-inventory-c','Fixture C','丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name)
      SELECT ('d1000002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'d1-inventory-' || i || '@example.invalid','Fixture' FROM generate_series(1,8) AS i;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(1)}','EDITOR','ACTIVE',NULL),('${tenant(1)}','${user(2)}','VIEWER','ACTIVE',NULL),
      ('${tenant(1)}','${user(3)}','ADMIN','ACTIVE',NULL),('${tenant(2)}','${user(4)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${user(5)}','SALES','ACTIVE',NULL),('${tenant(1)}','${user(6)}','FINANCE','ACTIVE',NULL),
      ('${tenant(1)}','${user(7)}','EDITOR','SUSPENDED',now()),('${tenant(3)}','${user(8)}','OWNER','ACTIVE',NULL);
    INSERT INTO site(id,tenant_id,default_locale,locales) VALUES
      ('${site(1)}','${tenant(1)}','en',ARRAY['en','zh-CN']),('${site(2)}','${tenant(2)}','zh-TW',ARRAY['zh-TW','en','zh-CN']);
    RESET ROLE;`)
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (let n = 23; n >= 1; n--) {
      const tn = n === 23 ? 2 : 1
      const locales =
        tn === 2
          ? {
              'zh-TW': data([form('other-own', [])]),
              en: data([{ type: 'Grid', props: { id: 'outer-grid', columns: 3, gap: 'md', items: [form('inside-grid', ['country', 'quantity'])] } }]),
              // Breadcrumb 的 items 是普通导航项，不是 Grid.items 那样的区块插槽。
              'zh-CN': data([
                { type: 'Breadcrumb', props: { id: 'navigation', homeLabel: 'Home', items: [{ label: 'Fixtures' }] } },
                form('alongside-navigation', ['phone']),
              ]),
            }
          : drafts(n)
      await tx.query(
        `INSERT INTO page(id,tenant_id,site_id,route,page_type,draft_version,draft_data)
        VALUES ($1,$2,$3,$4,'CUSTOM',$5,$6::jsonb)`,
        [page(n), tenant(tn), site(tn), `/inventory-${n}`, n, JSON.stringify({ schemaVersion: 1, locales })],
      )
    }
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
  login(1, 1)
})
const result = (n: number, scanState: string, forms: { blockId: string; extraFields: string[] }[] = []) => ({
  pageId: page(n),
  draftVersion: n,
  scanState,
  forms,
})

describe('D1 商户草稿询价表单字段盘点', () => {
  it('无会话时返回 401，不连接数据库', async () => {
    currentSession.mockResolvedValue(null)
    check(await read(site(1)), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    [1, 5],
    [1, 6],
    [1, 7],
    [1, 4],
    [3, 8],
  ])('拒绝权限或租户/成员状态不符的请求 (%i,%i)', async (tn, un) => {
    login(tn, un)
    check(await read(site(1)), 403)
  })
  it('站点/游标 UUID、必需的单一 locale 严格校验；启用简体不代表启用繁体', async () => {
    check(await read('invalid'), 400)
    for (const q of [
      '',
      '?locale=',
      '?locale=zh',
      '?locale=zh-cn',
      '?locale=zh-TW',
      '?locale=en&locale=en',
      '?locale=en&after=',
      '?locale=en&after=bad',
      `?locale=en&after=${page(1)}&after=${page(2)}`,
    ])
      check(await read(site(1), q), 400)
  })
  it('先核实站点归属，缺失与其他租户相同 404，不按他人的语言配置返回 400；入驻中商户能查自己的', async () => {
    login(2, 4)
    const own = await read(site(2), '?locale=zh-TW')
    check(own, 200)
    expect(await own.json()).toEqual({ pages: [result(23, 'CHECKED', [{ blockId: 'other-own', extraFields: [] }])], nextCursor: null })
    const absent = await read(site(99), '?locale=zh-TW'),
      foreign = await read(site(1), '?locale=zh-TW')
    check(absent, 404)
    check(foreign, 404)
    expect(await foreign.json()).toEqual(await absent.json())
  })
  it('只列真实插槽内的表单；部分错误不返回半份结果。区分缺失、非法、超限及已查过但没有表单，不返回草稿内容', async () => {
    login(1, 2)
    const before = await state()
    const r = await read(site(1))
    check(r, 200)
    expect(await r.json()).toEqual({
      pages: [
        result(1, 'CHECKED', [
          { blockId: 'nested', extraFields: ['attachment', 'quantity', 'company'] },
          { blockId: 'second', extraFields: [] },
        ]),
        result(2, 'NO_DRAFT'),
        result(3, 'INVALID_DRAFT'),
        result(4, 'INVALID_DRAFT'),
        result(5, 'INVALID_DRAFT'),
        result(6, 'OVER_BUDGET'),
        result(7, 'OVER_BUDGET'),
        result(8, 'OVER_BUDGET'),
        result(9, 'CHECKED'),
        result(10, 'INVALID_DRAFT'),
        result(11, 'INVALID_DRAFT'),
        result(12, 'INVALID_DRAFT'),
        result(13, 'CHECKED', [{ blockId: 'all', extraFields: ['attachment', 'country', 'company', 'quantity', 'phone'] }]),
        ...Array.from({ length: 7 }, (_, i) => result(i + 14, 'CHECKED')),
      ],
      nextCursor: page(20),
    })
    expect(await state()).toEqual(before)
  })
  it('游标按 UUID 严格排他，恰好 20 页不回游标，末页与空页不混入其他租户', async () => {
    login(1, 3)
    const exact = await read(site(1), `?locale=en&after=${page(2)}`)
    check(exact, 200)
    const body = await exact.json()
    expect(body.pages.map((p: { pageId: string }) => p.pageId)).toEqual(Array.from({ length: 20 }, (_, i) => page(i + 3)))
    expect(body.nextCursor).toBeNull()
    const tail = await read(site(1), `?locale=en&after=${page(20)}`)
    check(tail, 200)
    expect(await tail.json()).toEqual({ pages: [result(21, 'CHECKED'), result(22, 'CHECKED')], nextCursor: null })
    const end = await read(site(1), `?locale=en&after=${page(22)}`)
    check(end, 200)
    expect(await end.json()).toEqual({ pages: [], nextCursor: null })
  })
  it('只检查请求的那种语言：缺失不做跨语言回退，大文档限制仅对所选语言计算', async () => {
    const r = await read(site(1), '?locale=zh-CN')
    check(r, 200)
    const expected = Array.from({ length: 20 }, (_, i) => result(i + 1, 'NO_DRAFT'))
    expected[0] = result(1, 'CHECKED', [{ blockId: 'zh-only', extraFields: ['phone'] }])
    expected[1] = result(2, 'CHECKED', [{ blockId: 'no-fallback', extraFields: ['company'] }])
    expected[8] = result(9, 'OVER_BUDGET')
    expect(await r.json()).toEqual({ pages: expected, nextCursor: page(20) })
  })
  it('完整编辑器注册表的 Grid.items 是真实插槽，能盘点里面的询价表单', async () => {
    login(2, 4)
    const r = await read(site(2), '?locale=en')
    check(r, 200)
    expect(await r.json()).toEqual({ pages: [result(23, 'CHECKED', [{ blockId: 'inside-grid', extraFields: ['country', 'quantity'] }])], nextCursor: null })
  })
  it('有效扩展叶子 Breadcrumb 不会使同页表单失效，其普通 items 并非区块', async () => {
    login(2, 4)
    const r = await read(site(2), '?locale=zh-CN')
    check(r, 200)
    expect(await r.json()).toEqual({ pages: [result(23, 'CHECKED', [{ blockId: 'alongside-navigation', extraFields: ['phone'] }])], nextCursor: null })
  })
})
