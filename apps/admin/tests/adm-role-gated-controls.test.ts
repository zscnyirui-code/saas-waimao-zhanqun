// 一张矩阵：接口对某个角色回 403 的操作，页面就不向这个角色提供。页面函数与接口都走真实迁移。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
// 删除请求先验动态码再看角色；这里只验角色
vi.mock('@/server/privacy-requests', async (original) => ({ ...(await original<object>()), verifyRequesterCode: async () => 'ok' }))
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
async function tree(load: () => Promise<{ default: unknown }>, params: Record<string, string> = {}): Promise<string> {
  const Page = (await load()).default as (props: unknown) => Promise<unknown>
  const seen = new WeakSet<object>()
  // 文案表这类模块对象带自引用，只展开一次
  return JSON.stringify(await Page({ searchParams: Promise.resolve({}), params: Promise.resolve(params) }), (_key, value) => {
    if (typeof value !== 'object' || value === null) return value
    // 只读成员的表单换成了渲染为空的组件（见 outreach 页），它的内容不算提供
    if (typeof value.type === 'function' && String(value.type).endsWith('=> null')) return undefined
    if (seen.has(value)) return undefined
    seen.add(value)
    return value
  })
}
const open = (html: string) => !html.includes('data-role-gate')
const action = (html: string, name: string) => html.includes(`"value":"${name}"`)

const domains = () => import('@/app/site/domains/page')
const facts = () => import('@/app/facts/page')
const catalog = () => import('@/app/products/catalog/page')
const inbound = () => import('@/app/inquiries/page')
const quotes = () => import('@/app/quotes/page')
const analytics = () => import('@/app/analytics/page')
const mobileApprovals = () => import('@/app/mobile/approvals/page')
const marketing = () => import('@/app/marketing/page')
const adjudicate = () => import('@/app/facts/adjudicate/page')
const incoterms = () => import('@/app/facts/incoterms/page')
const cardScan = () => import('@/app/customers/card-scan/page')
const contactImport = () => import('@/app/customers/import/page')
const customers = () => import('@/app/customers/page')
const attribute = () => import('@/app/products/custom-attributes/new/page')
const assets = () => import('@/app/assets/page')
const assetUpload = () => import('@/app/assets/upload/page')
const outreach = () => import('@/app/marketing/outreach/page')
const killSwitch = () => import('@/app/marketing/kill-switch/page')
const privacy = () => import('@/app/settings/privacy-dsar/page')
const profileBrand = () => import('@/app/settings/profile-brand/page')
const importContacts = async () =>
  (await import('@/app/api/crm/contacts/import/route')).POST(json('/api/crm/contacts/import?dryRun=1', { dataSource: 'fair', csv: 'email\na@example.com\n' }))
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

let draftFact: () => Promise<string>

const MATRIX: readonly Row[] = [
  {
    name: 'bind a custom domain',
    // the page itself is readable by whoever may read the list; what is offered or not is adding
    offered: async () => /"viewerCanBind":true/.test(await tree(domains)),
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
  {
    name: 'confirm or reject a fact on the adjudication page',
    offered: async () => /"canWrite":true/.test(await tree(adjudicate)),
    call: async () => {
      const factId = await draftFact()
      return (await import('@/app/api/merchant/facts/[factId]/confirm/route')).POST(json(`/api/merchant/facts/${factId}/confirm`, {}), {
        params: Promise.resolve({ factId }),
      })
    },
  },
  {
    name: 'edit Incoterms',
    offered: async () => /"canWrite":true/.test(await tree(incoterms)),
    call: async () =>
      (await import('@/app/api/merchant/company/trade-terms/incoterms/route')).PUT(
        json('/api/merchant/company/trade-terms/incoterms', { expectedRevision: '0'.repeat(64), incoterms: ['FOB'] }, 'PUT'),
      ),
  },
  {
    name: 'save a scanned business card',
    offered: async () => open(await tree(cardScan)),
    call: async () => (await import('@/app/api/customers/card-scan/save/route')).POST(json('/api/customers/card-scan/save', {})),
  },
  { name: 'import a contact file', offered: async () => open(await tree(contactImport)), call: importContacts },
  { name: 'add a customer from the list', offered: async () => /"canAdd":true/.test(await tree(customers)), call: importContacts },
  {
    name: 'define a custom attribute',
    offered: async () => open(await tree(attribute)),
    call: async () =>
      (await import('@/app/api/catalog/custom-attributes/route')).POST(
        json('/api/catalog/custom-attributes', {
          key: 'x_gate',
          names: { en: 'a', 'zh-CN': 'a' },
          valueType: 'text',
        }),
      ),
  },
  ...(
    [
      ['upload from the asset library', async () => /"canUpload":true/.test(await tree(assets))],
      ['open the upload page', async () => open(await tree(assetUpload))],
    ] as const
  ).map(([name, offered]) => ({
    name,
    offered,
    call: async () =>
      (await import('@/app/api/merchant/assets/uploads/route')).POST(
        json('/api/merchant/assets/uploads', { fileName: 'a.png', mimeType: 'image/png', sizeBytes: 8, group: 'product', originKind: 'uploaded' }),
      ),
  })),
  {
    name: 'start an outreach sequence',
    offered: async () => action(await tree(outreach), 'create_sequence'),
    call: async () => (await import('@/app/api/r3r4/d6-f7/route')).POST(form('/api/r3r4/d6-f7', { action: 'create_sequence' })),
  },
  {
    name: 'pause automation from the kill switch page',
    offered: async () => /"mayPause":true/.test(await tree(killSwitch)),
    call: async () => (await import('@/app/api/automation/pause/route')).POST(json('/api/automation/pause', {})),
  },
  {
    // 页面把角色交给组件，组件只给所有者发起删除（canInitiateErasure）
    name: 'request account erasure',
    offered: async () => /"actorRole":"owner"/.test(await tree(privacy)),
    call: async () =>
      (await import('@/app/api/privacy/requests/route')).POST(
        json('/api/privacy/requests', { kind: 'erasure', reason: 'a', recoveryWindowDays: 30, stepUpCode: '000000' }),
      ),
  },
  {
    name: 'save the company profile in settings',
    offered: async () => /"canEditCompany":true/.test(await tree(profileBrand)),
    call: async () =>
      (await import('@/app/api/company/profile/route')).PUT(
        json('/api/company/profile', { companyName: 'a', registeredAddress: 'a', employeeCount: 1, foundedYear: 2000 }, 'PUT'),
      ),
  },
  {
    name: 'save the brand archive in settings',
    offered: async () => /"canEditBrand":true/.test(await tree(profileBrand)),
    call: async () =>
      (await import('@/app/api/company/brand/fonts/route')).POST(
        json('/api/company/brand/fonts', {
          colors: { primaryColor: '#000000', onPrimaryColor: '#ffffff', backgroundColor: '#ffffff', textColor: '#000000' },
          bannedTerms: [],
          fonts: { heading: 'inter', body: 'inter' },
          uploadedFonts: [],
        }),
      ),
  },
  {
    name: 'dispute evidence on the quotes page',
    offered: async () => (await tree(quotes)).includes('data-dispute-evidence-section'),
    call: async () => (await import('@/app/api/merchant/disputes/evidence-queue/route')).GET(get('/api/merchant/disputes/evidence-queue')),
  },
  {
    name: 'traffic sources on the analytics page',
    offered: async () => !(await tree(analytics)).includes('data-role-note'),
    call: async () => (await import('@/app/api/analytics/traffic-sources/route')).GET(get('/api/analytics/traffic-sources')),
  },
  {
    name: 'follow-up baselines on the customers page',
    offered: async () => /"canFollowUp":true/.test(await tree(customers)),
    call: async () => (await import('@/app/api/crm/deals/edit-baselines/route')).GET(get('/api/crm/deals/edit-baselines')),
  },
  {
    name: 'quotes on mobile approvals',
    offered: async () => /"quotes":true/.test(await tree(mobileApprovals)),
    call: async () => (await import('@/app/api/merchant/quotes/route')).GET(get('/api/merchant/quotes')),
  },
  {
    name: 'releases on mobile approvals',
    offered: async () => /"site":true/.test(await tree(mobileApprovals)),
    call: async () => (await import('@/app/api/releases/route')).GET(get('/api/releases')),
  },
  {
    name: 'facts on mobile approvals',
    offered: async () => /"facts":true/.test(await tree(mobileApprovals)),
    call: async () => (await import('@/app/api/merchant/facts/route')).GET(get('/api/merchant/facts')),
  },
  {
    name: 'social accounts on the marketing page',
    offered: async () => /"canViewAccounts":true/.test(await tree(marketing)),
    call: async () => (await import('@/app/api/merchant/social-accounts/route')).GET(get('/api/merchant/social-accounts')),
  },
  {
    name: 'confirm or reject a bank slip on a payment request',
    offered: async () => {
      return /"canReview":true/.test(await tree(() => import('@/app/quotes/payments/[requestId]/page'), { requestId: ID }))
    },
    call: async () =>
      (await import('@/app/api/payment-requests/[requestId]/bank-slips/[slipId]/route')).PATCH(
        json(`/api/payment-requests/${ID}/bank-slips/${ID}`, { status: 'ACCEPTED' }, 'PATCH'),
        { params: Promise.resolve({ requestId: ID, slipId: ID }) },
      ),
  },
  {
    name: 'add a fact on the facts page',
    offered: async () => /"canWrite":true/.test(await tree(facts)),
    call: async () =>
      (await import('@/app/api/merchant/facts/route')).POST(
        json('/api/merchant/facts', { subjectType: 'COMPANY', subjectId: null, attributeKey: 'gate_new', value: { t: 'text', text: 'a' } }),
      ),
  },
  {
    name: 'add a product in the catalog',
    offered: async () => /"canWrite":true/.test(await tree(catalog)),
    call: async () => (await import('@/app/api/merchant/products/route')).POST(json('/api/merchant/products', { nameZh: 'a', slug: 'gate-product' })),
  },
  {
    name: 'record an inquiry by hand',
    offered: async () => /"canReply":true/.test(await tree(inbound)),
    call: async () =>
      (await import('@/app/api/merchant/inquiries/route')).POST(json('/api/merchant/inquiries', { idempotencyKey: ID, buyerName: 'a', message: 'a' })),
  },
  {
    name: 'start a new quote',
    offered: async () => /"canCreate":true/.test(await tree(quotes)),
    call: async () =>
      (await import('@/app/api/merchant/quotes/route')).POST(
        json('/api/merchant/quotes', { currency: 'USD', lines: [{ description: 'a', quantity: '1', unit: 'pcs', unitPriceMinor: '100' }] }),
      ),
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
    let n = 0
    draftFact = () =>
      one(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status)
         VALUES ($1, 'COMPANY', $2, '{"t":"text","text":"a"}', 'OWNER_INPUT', 'DRAFT') RETURNING id`,
        [tenantId, `gate_${++n}`],
      )
    // 公司资料接口没有数据库地址时先回 503
    vi.stubEnv('DATABASE_URL', 'postgres://gate.invalid/gate')
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  // 一行一个用例：某一行不符时直接看得到是哪一行
  it.each(MATRIX.map((row) => [row.name, row] as const))('%s is offered exactly when the server does not answer 403', async (_name, row) => {
    const wrong: string[] = []
    let refused = 0
    for (const role of ROLES) {
      mocks.session.mockResolvedValue(who[role])
      const status = (await row.call()).status
      const offered = await row.offered()
      if (status === 403) refused++
      if (offered === (status === 403)) wrong.push(`${role}: offered=${offered} status=${status}`)
    }
    // 没有任何角色被拒，说明请求没走到权限判断，这一行就什么也没证明
    expect(refused).toBeGreaterThan(0)
    expect(refused).toBeLessThan(ROLES.length)
    expect(wrong).toEqual([])
  })
})
