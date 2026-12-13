// A7-01 / 0140: the real GET handler, member transaction, RLS and publication filters.
// Only the session/Next request context and connection provider are substituted.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { currentSession, getDb, cookies, headers } = vi.hoisted(() => ({
  currentSession: vi.fn(),
  getDb: vi.fn(),
  cookies: vi.fn(),
  headers: vi.fn(),
}))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({ cookies, headers }))

const tenant = 'a7010000-0000-4000-8000-000000000001'
const other = 'a7010000-0000-4000-8000-000000000002'
const viewer = 'a7010000-1111-4000-8000-000000000001'
const suspended = 'a7010000-1111-4000-8000-000000000002'
const owner = 'a7010000-1111-4000-8000-000000000003'
const domain = 'context=task:bind_domain'
const zh = { slug: 'domain', title: '绑定域名', bodyMd: '1. 复制记录\n![示意图](/help/domain-zh.png)', publishedAt: '2024-03-01T00:00:00.000Z' }
const en = { slug: 'domain', title: 'Bind a domain', bodyMd: '1. Copy DNS\n![DNS](/help/domain-en.png)', publishedAt: '2024-03-01T00:00:00.000Z' }
const facts = { slug: 'facts', title: '核对事实', bodyMd: '![事实](/help/facts.png)', publishedAt: '2024-02-01T00:00:00.000Z' }
const privacy = { slug: 'privacy', title: '隐私页', bodyMd: '![隐私](/help/privacy.png)', publishedAt: '2024-01-01T00:00:00.000Z' }
let fixture: TestDb

beforeAll(async () => {
  fixture = await createTestDb()
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${tenant}','a7-guides-a','Demo A','示例甲','SG','lighting','1.0'),
      ('${other}','a7-guides-b','Demo B','示例乙','SG','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${viewer}','a7-viewer@example.test','Viewer'), ('${suspended}','a7-former@example.test','Former'),
      ('${owner}','a7-owner@example.test','Owner');
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant}','${owner}','OWNER','ACTIVE',NULL), ('${other}','${owner}','OWNER','ACTIVE',NULL),
      ('${tenant}','${viewer}','VIEWER','ACTIVE',NULL), ('${tenant}','${suspended}','EDITOR','SUSPENDED',now()),
      ('${other}','${suspended}','SALES','ACTIVE',NULL);
    INSERT INTO help_article (slug,locale,title,body_md,context_keys,kind,status,published_at) VALUES
      ('old','zh-CN','旧版','![旧](/old.png)','{task:bind_domain}','GUIDE','PUBLISHED','2023-01-01T00:00:00Z'),
      ('verify','zh-CN','验证','![验证](/verify.png)','{task:bind_domain}','GUIDE','PUBLISHED','2024-03-01T00:00:00Z'),
      ('domain','zh-CN','绑定域名','1. 复制记录\n![示意图](/help/domain-zh.png)','{task:connect_social,task:bind_domain}','GUIDE','PUBLISHED','2024-03-01T08:00:00+08'),
      ('domain','en','Bind a domain','1. Copy DNS\n![DNS](/help/domain-en.png)','{task:bind_domain}','GUIDE','PUBLISHED','2024-03-01T00:00:00Z'),
      ('domain','vi','VI','not enabled','{task:bind_domain}','GUIDE','PUBLISHED',now()),
      ('facts','zh-CN','核对事实','![事实](/help/facts.png)','{wizard:FACTS}','GUIDE','PUBLISHED','2024-02-01T00:00:00Z'),
      ('privacy','zh-CN','隐私页','![隐私](/help/privacy.png)','{wizard:FACTS,blocker:missing_privacy_page}','GUIDE','PUBLISHED','2024-01-01T00:00:00Z'),
      ('new','zh-CN','未公开','draft','{task:bind_domain}','GUIDE','DRAFT',NULL),
      ('past','zh-CN','已下线','archive','{task:bind_domain}','GUIDE','ARCHIVED',now() - interval '1 day'),
      ('scheduled','zh-CN','待发布','future','{task:bind_domain}','GUIDE','PUBLISHED',now() + interval '1 day'),
      ('news','zh-CN','新功能','release notes','{task:bind_domain}','CHANGELOG','PUBLISHED',now()),
      ('longer','zh-CN','不同任务','partial match','{task:bind_domain_extra}','GUIDE','PUBLISHED',now()),
      ('near','zh-CN','近似键','underscore is literal','{task:bindxdomain}','GUIDE','PUBLISHED',now()),
      ('case','zh-CN','不同大小写','case mismatch','{task:BIND_DOMAIN}','GUIDE','PUBLISHED',now());
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: tenant, userId: viewer })
  getDb.mockReset().mockResolvedValue(fixture.db)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no external requests')))
})
afterEach(() => {
  const outbound = globalThis.fetch
  vi.unstubAllGlobals()
  expect(outbound).not.toHaveBeenCalled()
})

async function request(query: string, locale?: string, acceptLanguage?: string) {
  const { GET } = await import('../src/app/api/help/guides/route')
  const req = new Request(`http://localhost/api/help/guides?${query}`)
  if (locale) req.headers.set('Cookie', `locale=${locale}`)
  if (acceptLanguage) req.headers.set('Accept-Language', acceptLanguage)
  cookies.mockResolvedValue({ get: (name: string) => (name === 'locale' && locale ? { name, value: locale } : undefined) })
  headers.mockResolvedValue(req.headers)
  const res = await GET(req)
  expect(res.headers.get('cache-control')).toContain('private')
  expect(res.headers.get('cache-control')).toContain('no-store')
  return res
}

describe('A7-01 GET /api/help/guides', () => {
  it('只读当前会员可见、已到发布时间且上下文精确匹配的指南；最新优先，同刻按 slug 升序', async () => {
    const asTenant = vi.fn(fixture.db.asTenant.bind(fixture.db))
    getDb.mockResolvedValue({ asTenant })
    const res = await request(`${domain}&tenantId=${other}&userId=${owner}&locale=en`, 'zh-CN', 'en-US')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      locale: 'zh-CN',
      items: [
        zh,
        { slug: 'verify', title: '验证', bodyMd: '![验证](/verify.png)', publishedAt: '2024-03-01T00:00:00.000Z' },
        { slug: 'old', title: '旧版', bodyMd: '![旧](/old.png)', publishedAt: '2023-01-01T00:00:00.000Z' },
      ],
    })
    expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ tenantId: tenant, userId: viewer, actor: 'MEMBER', readOnly: true })
  })

  it('后台 Cookie 优先，未开放的越南文回退到浏览器偏好，保留英文 Markdown 和截图', async () => {
    for (const [locale, lang] of [
      ['en', 'zh-CN'],
      ['vi', 'zh-CN;q=0.2,en-US;q=0.9'],
      [undefined, 'en-US'],
    ] as const) {
      const res = await request(domain, locale, lang)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ locale: 'en', items: [en] })
    }
  })

  it('按向导步骤或阻断项读取平台共用指南；无匹配或无当前语言时返回空列表', async () => {
    currentSession.mockResolvedValue({ tenantId: other, userId: suspended })
    const wizard = await request('context=wizard%3AFACTS')
    expect(wizard.status).toBe(200)
    expect(await wizard.json()).toEqual({ locale: 'zh-CN', items: [facts, privacy] })
    expect(await (await request('context=blocker:missing_privacy_page')).json()).toEqual({ locale: 'zh-CN', items: [privacy] })
    expect(await (await request('context=task:connect_payments')).json()).toEqual({ locale: 'zh-CN', items: [] })
    expect(await (await request('context=wizard:FACTS', 'en')).json()).toEqual({ locale: 'en', items: [] })
  })

  it('缺失、空、格式不合法或重复的上下文不能退化成查询全部指南', async () => {
    for (const query of [
      '',
      'context=',
      'context=task:',
      'context=task:bind%20domain',
      'context=other:key',
      `${domain}&${domain}`,
      `${domain}&context=wizard:FACTS`,
    ]) {
      const res = await request(query)
      expect(res.status, query).toBe(400)
      expect(await res.json()).toEqual({ code: 'invalid_input' })
    }
  })

  it('无会话时不连数据库', async () => {
    currentSession.mockResolvedValue(null)
    const res = await request(domain)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ code: 'unauthenticated' })
    expect(getDb).not.toHaveBeenCalled()
  })

  it.each([
    ['非本租户成员', other, viewer],
    ['本租户已停权、另一租户仍有效', tenant, suspended],
  ])('%s 不能靠请求参数冒用有效成员', async (_, tenantId, userId) => {
    currentSession.mockResolvedValue({ tenantId, userId })
    const res = await request(`${domain}&tenantId=${tenant}&userId=${owner}`)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'forbidden' })
  })

  it('数据库异常不泄露内部信息，也不能冒充无匹配结果', async () => {
    getDb.mockRejectedValue(new Error('private connection details'))
    const res = await request(domain)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ code: 'external_unavailable' })
  })
})
