// 只替换身份和 DB 连接；使用真实 GET、完整迁移和租户行级权限，不启动翻译、保存或发布工作流。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const key = (k: number, n: number) => `c500000${k}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n)
const user = (n: number) => key(2, n)
const site = (n: number) => key(3, n)
const page = (n: number) => key(4, n)
let t: TestDb

function login(tn: number, un: number) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function read(pageId: string) {
  const path = '../src/app/api/merchant/pages/[pageId]/locale-coverage/route'
  const { GET } = (await import(path)) as { GET: (req: Request, ctx: { params: Promise<{ pageId: string }> }) => Promise<Response> }
  return GET(new Request(`http://localhost/api/merchant/pages/${pageId}/locale-coverage`), { params: Promise.resolve({ pageId }) })
}
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  const h = r.headers.get('cache-control')
  expect(h).toMatch(/\bprivate\b/i)
  expect(h).toMatch(/\bno-store\b/i)
}
function locale(locale: string, enabled: boolean, hasDraft: boolean, status: string | null = null, sourceLocale: string | null = null) {
  return { locale, enabled, hasDraft, status, sourceLocale }
}
async function stored() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM page ORDER BY id) AS pages,
      ARRAY(SELECT concat(id,':',xmin::text) FROM translation_status ORDER BY id) AS translations,
      ARRAY(SELECT concat(id,':',xmin::text) FROM site ORDER BY id) AS sites,(SELECT count(*)::int FROM page_version) AS versions,
      (SELECT count(*)::int FROM site_release) AS releases,(SELECT count(*)::int FROM workflow_run) AS runs`)
    ).rows
  })
}
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenant(1)}','c5-coverage-active','Fixture A','甲','VN','lighting','1.0','ACTIVE'),
      ('${tenant(2)}','c5-coverage-onboarding','Fixture B','乙','VN','lighting','1.0','ONBOARDING'),
      ('${tenant(3)}','c5-coverage-paused','Fixture C','丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name)
      SELECT ('c5000002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'c5-coverage-' || i || '@example.invalid','Fixture' FROM generate_series(1,9) AS i;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(1)}','EDITOR','ACTIVE',NULL),('${tenant(1)}','${user(2)}','ADMIN','ACTIVE',NULL),
      ('${tenant(1)}','${user(3)}','VIEWER','ACTIVE',NULL),('${tenant(2)}','${user(4)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${user(5)}','SALES','ACTIVE',NULL),('${tenant(1)}','${user(6)}','FINANCE','ACTIVE',NULL),
      ('${tenant(1)}','${user(7)}','EDITOR','SUSPENDED',now()),('${tenant(3)}','${user(8)}','OWNER','ACTIVE',NULL);
    INSERT INTO site(id,tenant_id,default_locale,locales) VALUES
      ('${site(1)}','${tenant(1)}','en',ARRAY['zh-TW','en']),('${site(2)}','${tenant(2)}','zh-CN',ARRAY['zh-CN']);
    INSERT INTO page(id,tenant_id,site_id,route,page_type,draft_data) VALUES
      ('${page(1)}','${tenant(1)}','${site(1)}','/','HOME',
       '{"schemaVersion":1,"locales":{"zh-TW":null,"zh-CN":{"fixture":"private draft metadata"},"en":{}}}'),
      ('${page(2)}','${tenant(1)}','${site(1)}','/shape','CUSTOM',
       '{"schemaVersion":1,"locales":{"en":"text","zh-CN":[],"zh-TW":true}}'),
      ('${page(3)}','${tenant(1)}','${site(1)}','/missing','CUSTOM',
       '{"schemaVersion":1,"locales":{"en":0}}'),
      ('${page(4)}','${tenant(2)}','${site(2)}','/','HOME',
       '{"schemaVersion":1,"locales":{"en":{"fixture":"other private draft"}}}');
    INSERT INTO translation_status(tenant_id,page_id,locale,source_locale,status) VALUES
      ('${tenant(1)}','${page(1)}','zh-TW','en','MANUAL_LOCKED'),('${tenant(1)}','${page(1)}','zh-CN','zh-TW','STALE'),
      ('${tenant(1)}','${page(2)}','en','zh-CN','UP_TO_DATE'),('${tenant(2)}','${page(4)}','zh-CN','en','UP_TO_DATE');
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

describe('C5 GET /api/merchant/pages/[pageId]/locale-coverage', () => {
  it('无会话时返回 401，不查库', async () => {
    currentSession.mockResolvedValue(null)
    check(await read(page(1)), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    [1, 5],
    [1, 6],
    [1, 7],
    [1, 4],
    [3, 8],
  ])('权限不足、失效或跨租户成员不能读 (%i,%i)', async (tn, un) => {
    login(tn, un)
    check(await read(page(1)), 403)
  })
  it('无效 UUID 返回 400', async () => {
    check(await read('not-a-uuid'), 400)
  })
  it('按界面规定固定顺序返回而非站点配置顺序；禁用不清除草稿状态，空对象也算已保存，JSON null 不算', async () => {
    login(1, 3)
    const before = await stored()
    const expected = {
      locales: [locale('en', true, true), locale('zh-CN', false, true, 'STALE', 'zh-TW'), locale('zh-TW', true, false, 'MANUAL_LOCKED', 'en')],
    }
    for (let i = 0; i < 2; i++) {
      const r = await read(page(1))
      check(r, 200)
      expect(await r.json()).toEqual(expected)
    }
    expect(await stored()).toEqual(before)
  })
  it('字符串、数组、布尔值都不是草稿对象；只读指定页面的翻译行，状态可独立于草稿内容', async () => {
    login(1, 2)
    const r = await read(page(2))
    check(r, 200)
    expect(await r.json()).toEqual({ locales: [locale('en', true, false, 'UP_TO_DATE', 'zh-CN'), locale('zh-CN', false, false), locale('zh-TW', true, false)] })
  })
  it('完整缺失、数字类型及未登记状态均不猜测；启用语言仍从自有站点读取', async () => {
    const r = await read(page(3))
    check(r, 200)
    expect(await r.json()).toEqual({ locales: [locale('en', true, false), locale('zh-CN', false, false), locale('zh-TW', true, false)] })
  })
  it('入驻中的商户可读自己站点的独立配置和页面，不存在或其他租户页面一律相同的 404', async () => {
    login(2, 4)
    const own = await read(page(4))
    check(own, 200)
    expect(await own.json()).toEqual({ locales: [locale('en', false, true), locale('zh-CN', true, false, 'UP_TO_DATE', 'en'), locale('zh-TW', false, false)] })
    const absent = await read(page(99)),
      other = await read(page(1))
    check(absent, 404)
    check(other, 404)
    expect(await other.json()).toEqual(await absent.json())
  })
})
