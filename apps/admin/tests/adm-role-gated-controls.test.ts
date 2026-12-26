// 一张矩阵：接口对某个角色回 403 的操作，页面就不向这个角色提供。页面函数与接口都走真实迁移。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
  getRequestConfig: (factory: unknown) => factory,
}))

const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const
type Role = (typeof ROLES)[number]
const ORIGIN = 'http://admin.test'

const json = (path: string, body: unknown, method = 'POST') =>
  new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const form = (path: string, fields: Record<string, string>) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: new URLSearchParams(fields) })
const get = (path: string) => new Request(`${ORIGIN}${path}`)
const ID = '00000000-0000-4000-8000-000000000001'

/** 渲染页面函数，返回元素树的文本；客户端组件的 props 也在里面。 */
async function tree(load: () => Promise<{ default: unknown }>): Promise<string> {
  const Page = (await load()).default as (props: unknown) => Promise<unknown>
  const seen = new WeakSet<object>()
  // 文案表这类模块对象带自引用，只展开一次
  return JSON.stringify(await Page({ searchParams: Promise.resolve({}), params: Promise.resolve({}) }), (_key, value) => {
    if (typeof value !== 'object' || value === null) return value
    if (seen.has(value)) return undefined
    seen.add(value)
    return value
  })
}
const open = (html: string) => !html.includes('data-role-gate')
const action = (html: string, name: string) => html.includes(`"value":"${name}"`)

const domains = () => import('@/app/site/domains/page')
const releases = () => import('@/app/site/releases/page')
const sharePreview = () => import('@/app/site/share-preview/page')
const brand = () => import('@/app/content/brand/page')
const glossary = () => import('@/app/content/glossary/page')
const audit = () => import('@/app/settings/audit/page')
const dataApi = () => import('@/app/settings/data-api/page')
const tickets = () => import('@/app/settings/tickets/page')
const contentHub = () => import('@/app/marketing/content-hub/page')
const campaigns = () => import('@/app/marketing/campaigns/page')
const interactions = () => import('@/app/marketing/interactions/page')
const r3 = async (fields: Record<string, string>) => (await import('@/app/api/r3/marketing/route')).POST(form('/api/r3/marketing', fields))
const inbox = async (fields: Record<string, string>) => (await import('@/app/api/r3/interactions/route')).POST(form('/api/r3/interactions', fields))
const growth = async (fields: Record<string, string>) => (await import('@/app/api/r3r4/growth/route')).POST(form('/api/r3r4/growth', fields))
const exportData = async (dataset: string) => (await import('@/app/api/r3r4/growth/route')).GET(get(`/api/r3r4/growth?export=${dataset}`))

interface Row {
  readonly name: string
  /** 页面上有没有这个控件 */
  readonly offered: () => Promise<boolean>
  /** 同一操作打到接口；校验通不过没关系，只看是不是 403 */
  readonly call: () => Promise<Response>
}

const MATRIX: readonly Row[] = [
  {
    name: 'bind a custom domain',
    offered: async () => open(await tree(domains)),
    call: async () => (await import('@/app/api/site/domains/route')).POST(json('/api/site/domains', { hostname: 'shop.gate-example.com' })),
  },
  {
    name: 'publish the website',
    offered: async () => /"canPublish":true/.test(await tree(releases)),
    call: async () => (await import('@/app/api/releases/route')).POST(json('/api/releases', {})),
  },
  {
    name: 'share a preview link',
    offered: async () => /"canPreview":true/.test(await tree(sharePreview)),
    call: async () =>
      (await import('@/app/api/merchant/sites/[siteId]/preview-links/route')).GET(get('/api/merchant/sites/current/preview-links'), {
        params: Promise.resolve({ siteId: 'current' }),
      }),
  },
  {
    name: 'save the brand profile',
    offered: async () => /"canWrite":true/.test(await tree(brand)),
    call: async () =>
      (await import('@/app/api/company/brand-profile/route')).PATCH(
        json(
          '/api/company/brand-profile',
          {
            locale: 'en',
            profile: {
              legalName: 'a',
              displayName: 'a',
              companyStory: '',
              contactPhone: '',
              contactEmail: '',
              factoryAddress: '',
              primaryColor: '#000000',
              onPrimaryColor: '#ffffff',
              fonts: { heading: 'inter', body: 'inter' },
            },
            visibility: {},
            expectedStoryRevision: null,
          },
          'PATCH',
        ),
      ),
  },
  {
    name: 'lock a glossary term',
    offered: async () => /"canWrite":true/.test(await tree(glossary)),
    call: async () =>
      (await import('@/app/api/glossary/do-not-translate/route')).POST(
        json('/api/glossary/do-not-translate', { sourceLocale: 'zh-CN', sourceTerm: 'a', targetLocale: 'en', locked: true }),
      ),
  },
  {
    name: 'save a standard translation',
    offered: async () => /"canWrite":true/.test(await tree(glossary)),
    call: async () =>
      (await import('@/app/api/glossary/terms/route')).POST(
        json('/api/glossary/terms', { sourceLocale: 'zh-CN', sourceTerm: 'a', targetLocale: 'en', target: 'b' }),
      ),
  },
  {
    name: 'read the audit log',
    offered: async () => open(await tree(audit)),
    call: async () => (await import('@/app/api/audit/events/route')).GET(get('/api/audit/events')),
  },
  {
    name: 'issue an open API key',
    offered: async () => action(await tree(dataApi), 'create_api_key'),
    call: () => growth({ action: 'create_api_key' }),
  },
  {
    name: 'add a webhook',
    offered: async () => action(await tree(dataApi), 'create_webhook'),
    call: () => growth({ action: 'create_webhook' }),
  },
  ...['facts', 'products', 'inquiries', 'customers', 'ledger', 'quotes'].map((dataset) => ({
    name: `export ${dataset}`,
    offered: async () => (await tree(dataApi)).includes(`/api/r3r4/growth?export=${dataset}"`),
    call: () => exportData(dataset),
  })),
  {
    name: 'open a support ticket',
    offered: async () => /"canSubmit":true/.test(await tree(tickets)),
    call: async () =>
      (await import('@/app/api/support/tickets/route')).POST(
        json('/api/support/tickets', { category: 'GENERAL', subject: 'a', body: 'a', idempotencyKey: 'gate-1' }),
      ),
  },
  {
    name: 'create an article',
    offered: async () => action(await tree(contentHub), 'create_article'),
    call: () => r3({ action: 'create_article' }),
  },
  {
    name: 'change the content publishing policy',
    offered: async () => action(await tree(contentHub), 'update_content_policy'),
    call: () => r3({ action: 'update_content_policy' }),
  },
  {
    name: 'create a campaign',
    offered: async () => action(await tree(campaigns), 'create_campaign'),
    call: () => r3({ action: 'create_campaign' }),
  },
  {
    name: 'record an inbound interaction',
    offered: async () => action(await tree(interactions), 'create_interaction'),
    call: () => inbox({ action: 'create_interaction' }),
  },
  {
    name: 'change the auto-reply grant',
    offered: async () => action(await tree(interactions), 'update_autoreply_grant'),
    call: () => inbox({ action: 'update_autoreply_grant', interactionId: ID }),
  },
]

describe('controls a role may not use are not offered to it', () => {
  let tdb: TestDb
  const who = {} as Record<Role, { tenantId: string; userId: string }>
  const one = async (text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return String((await tx.query<{ id: string }>(text, params)).rows[0]?.id)
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('gate', 'gate', 'gate', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    // 自定义域名要企业验证过（T1）；否则所有角色都是 403，这一行就比不出角色差别
    await one(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
       VALUES ($1, 'APPROVED', 'CN', '914400009999000110', 'Factory', 'Rep', 'Addr', now(), now(), now()) RETURNING id`,
      [tenantId],
    )
    await one("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1 RETURNING id", [tenantId])
    for (const role of ROLES) {
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role.toLowerCase()}@gate.test`])
      await one("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [tenantId, userId, role])
      who[role] = { tenantId, userId }
    }
  }, 180_000)
  afterAll(async () => tdb?.close())

  it('offers a control exactly when the server does not answer 403 for that role', async () => {
    const wrong: string[] = []
    for (const row of MATRIX) {
      let refused = 0
      for (const role of ROLES) {
        mocks.session.mockResolvedValue(who[role])
        const status = (await row.call()).status
        const offered = await row.offered()
        if (status === 403) refused++
        if (offered === (status === 403)) wrong.push(`${row.name} / ${role}: offered=${offered} status=${status}`)
      }
      // 一行里没有任何角色被拒，说明请求没走到权限判断，这一行就什么也没证明
      if (refused === 0 || refused === ROLES.length) wrong.push(`${row.name}: refused ${refused} of ${ROLES.length} roles`)
    }
    expect(wrong).toEqual([])
  })
})
