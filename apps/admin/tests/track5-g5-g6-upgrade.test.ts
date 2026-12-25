import { createHmac } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { dispatchTenantWebhooksForEvent, recordPublicStorefrontPageviewInDb } from '@platform/db-repositories/tenant-webhook-dispatch'
import type { PageData } from '@platform/sitespec'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { handleApiRequest } from '../../storefront-worker/src/api.ts'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  getDb: vi.fn(),
  locale: 'en' as 'en' | 'zh-CN',
  cookieMap: new Map<string, string>(),
}))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      const val = mocks.cookieMap.get(name)
      return val !== undefined ? { name, value: val } : undefined
    },
  }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  usePathname: () => '/settings/data-api',
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ title, children }: { title: string; children: unknown }) => createElement('div', { 'data-shell-title': title }, children as never),
}))

import SearchPerformancePage from '@/app/analytics/search-performance/page'
import { DELETE as deleteOpenApi, GET as getOpenApi, PATCH as patchOpenApi, POST as postOpenApi, PUT as putOpenApi } from '@/app/api/open/v1/[resource]/route'
import { GET as getGrowth, POST as postGrowth } from '@/app/api/r3r4/growth/route'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { executeEditorAtomicPublish } from '@/app/editor/static-root-publish'
import DataExportAndOpenApiPage from '@/app/settings/data-api/page'
import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { createHomeDraft, saveDraft } from '@/server/pages'
import { loadF8CampaignsWorkspace } from '@/server/r3-marketing-store'
import { loadG5LiveReleasePages, loadG5SearchWorkspace, loadG5SiteRouteCatalog, loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'
import { decodeOneTimeWebhookReceiptCookie, ONE_TIME_WEBHOOK_RECEIPT_COOKIE } from '@/server/tenant-webhooks'

type Row = Record<string, unknown>
type Fields = Record<string, string | readonly string[]>

interface TenantActors {
  readonly tenantId: string
  readonly slug: string
  readonly siteId: string
  readonly hostname: string
  readonly ownerId: string
  readonly adminId: string
  readonly editorId: string
  readonly salesId: string
  readonly financeId: string
  readonly viewerId: string
}

const ORIGIN = 'https://admin.residential-agent.com'

function buildHomePage(factId: string): PageData {
  return {
    root: { props: { title: 'Precision Industrial Lighting', description: 'Confirmed factory direct LED luminaires' } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero',
          _v: 1,
          headline: 'Precision Industrial Lighting',
          subheadline: 'Confirmed factory specs',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      { type: 'FactoryStats', props: { id: 'stats', _v: 1, title: 'Factory Scale', items: [{ label: 'Engineers', value: { $fact: factId } }] } },
      {
        type: 'InquiryForm',
        props: {
          id: 'form',
          _v: 1,
          title: 'Request Technical Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Submit RFQ',
          consentText: 'We only use your contact details to respond to your inquiry.',
          successMessage: 'Thank you — our engineering sales team will respond shortly.',
        },
      },
    ],
  }
}

describe('Track 5 G5, G6 & F8-03 Real-Flow Upgrades (G6-01..03, G5-01..03, F8-03 · real PGlite + admin & edge entries)', () => {
  let tdb: TestDb
  let db: Db
  let edgeDb: Db
  let staticRoot = ''
  let tenantA: TenantActors
  let tenantB: TenantActors
  let liveHomePageIdA = ''
  let confirmedFactIdA = ''

  async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  const queryId = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)

  async function seedTenantWithRoles(slug: string, marker: 'A' | 'B'): Promise<TenantActors> {
    const tenantId = await queryId(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $3, 'SG', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
      [slug, `Track5 G5G6 ${marker} Ltd`, `五轨测试商户${marker}`],
    )

    const mkUser = async (role: string): Promise<string> => {
      const uid = await queryId('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [
        `${role.toLowerCase()}-${slug}@example.test`,
        `${role} ${marker}`,
      ])
      await sql('INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, $4)', [tenantId, uid, role, 'ACTIVE'])
      return uid
    }

    const ownerId = await mkUser('OWNER')
    const adminId = await mkUser('ADMIN')
    const editorId = await mkUser('EDITOR')
    const salesId = await mkUser('SALES')
    const financeId = await mkUser('FINANCE')
    const viewerId = await mkUser('VIEWER')

    const repos = createPgDatabaseRepositories(db)
    const draftFact = await repos.createDraftFactInDb({
      tenantId,
      userId: ownerId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: marker === 'A' ? 240 : 999 },
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    const confirmedFact = await repos.confirmFactInDb({
      tenantId,
      actor: { type: 'USER', id: ownerId },
      factId: draftFact.id,
    })

    await sql(`INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1::uuid, $2, $3, $4, $5, 'ACTIVE')`, [
      tenantId,
      `SKU-G6-${marker}`,
      `MDL-${marker}-100`,
      `高棚灯-${marker}`,
      `highbay-${marker.toLowerCase()}`,
    ])

    await sql(
      `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, subject, message)
       VALUES ($1::uuid, 'WEB_FORM', $2, $3, $4, 'DE', $5, 'Need IES files and MOQ')`,
      [tenantId, `Buyer ${marker}`, `buyer-${marker.toLowerCase()}@corp.example`, `BuyerCorp-${marker}`, `RFQ-${marker}-500pcs`],
    )

    const companyId = await queryId(
      `INSERT INTO company (tenant_id, name, email_domain, country, source)
       VALUES ($1::uuid, $2, $3, 'DE', 'INQUIRY') RETURNING id::text AS id`,
      [tenantId, `CustomerCompany-${marker} GmbH`, `cust-${marker.toLowerCase()}.example`],
    )
    await sql(
      `INSERT INTO contact (tenant_id, company_id, name, email, phone, country, tags, source)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'DE', ARRAY['vip', $6], 'INQUIRY')`,
      [
        tenantId,
        companyId,
        `Contact ${marker}`,
        `contact-${marker.toLowerCase()}@cust-${marker.toLowerCase()}.example`,
        marker === 'A' ? '+491511111111' : '+491522222222',
        `tier-${marker.toLowerCase()}`,
      ],
    )

    await sql(`INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1::uuid, 'USD', $2::uuid)`, [tenantId, ownerId])
    const topupId = await queryId(
      `INSERT INTO topup (tenant_id, currency, method, status, amount_minor, fee_minor, provider, provider_payment_id, created_by)
       VALUES ($1::uuid, 'USD', 'ONLINE', 'PENDING', $2, 0, 'stripe', $3, $4::uuid) RETURNING id::text AS id`,
      [tenantId, marker === 'A' ? 35000 : 88000, `pi_g6_${slug}`, ownerId],
    )
    await sql(`UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, topupId])

    await sql(`INSERT INTO quote (tenant_id, kind, status, currency, incoterm) VALUES ($1::uuid, 'QUOTE', 'DRAFT', $2, 'FOB')`, [
      tenantId,
      marker === 'A' ? 'USD' : 'EUR',
    ])
    const showId = await queryId(
      `INSERT INTO trade_show_event (tenant_id, show_name, city_country, booth_no, checkin_slug)
       VALUES ($1::uuid, $2, 'Frankfurt DE', 'B12', $3) RETURNING id::text AS id`,
      [tenantId, `Expo ${marker}`, `expo-${slug}`],
    )
    await sql(
      `INSERT INTO trade_show_lead (tenant_id, show_id, buyer_name, buyer_company, buyer_email, buyer_country, country_verified, source_method)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'DE', true, 'BOOTH_QR')`,
      [tenantId, showId, `ShowLead ${marker}`, `ShowCo-${marker}`, `showlead-${marker.toLowerCase()}@example.test`],
    )

    const hostname = `${slug}.sites.neutral-host.test`
    let siteId = ''
    if (marker === 'A') {
      confirmedFactIdA = confirmedFact.confirmed.id
      siteId = await queryId(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1::uuid, 'en', ARRAY['en']) RETURNING id::text AS id`, [tenantId])
      await sql(`INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`, [
        hostname,
        tenantId,
        siteId,
      ])
      const pageData = buildHomePage(confirmedFact.confirmed.id)
      const ownerActor = { tenantId, userId: ownerId }
      const home = await createHomeDraft(db, ownerActor, siteId, 'en', pageData)
      liveHomePageIdA = home.pageId
      const saved = await saveDraft(db, ownerActor, {
        pageId: home.pageId,
        locale: 'en',
        baseVersion: home.draftVersion,
        data: toPuckData(pageData),
        requiredBlockIds: requiredBlockIdsOf(pageData),
      })
      if (!saved.ok) throw new Error('Failed to save home draft for G5 test')
      mocks.session.mockResolvedValue(ownerActor)
      const pub = await runPublishRelease(toPuckData(pageData), 'en', {
        hasExplicitTarget: true,
        target: { siteId, pageId: home.pageId, expectedDraftVersion: saved.draftVersion },
      })
      if (!pub.ok) throw new Error(`Failed to publish release for G5 test: ${JSON.stringify(pub)}`)
      await sql(`INSERT INTO page (tenant_id, site_id, route, page_type) VALUES ($1::uuid, $2::uuid, '/unpublished-draft', 'CUSTOM')`, [tenantId, siteId])
    }

    return { tenantId, slug, siteId, hostname, ownerId, adminId, editorId, salesId, financeId, viewerId }
  }

  async function postForm(
    tenantId: string,
    userId: string,
    fields: Fields,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; body: Row; headers: Headers }> {
    mocks.session.mockResolvedValue({ tenantId, userId })
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) {
      for (const item of typeof v === 'string' ? [v] : v) {
        form.append(k, item)
      }
    }
    const res = await postGrowth(
      new Request(`${ORIGIN}/api/r3r4/growth`, {
        method: 'POST',
        headers: { origin: ORIGIN, ...extraHeaders },
        body: form,
      }),
    )
    const isJson = res.headers.get('content-type')?.includes('application/json')
    return { status: res.status, body: isJson ? ((await res.json()) as Row) : {}, headers: res.headers }
  }

  beforeAll(async () => {
    process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64') // webhook signing secrets are stored encrypted
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    edgeDb = createEntryDb(tdb.appDriver, 'edge')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'track5-g5g6-static-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    tenantA = await seedTenantWithRoles('t5-g5g6-a', 'A')
    tenantB = await seedTenantWithRoles('t5-g5g6-b', 'B')
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  describe('G6-01: 5 core bulk exports (facts, products, inquiries, customers, ledger) + role scoping & tenant isolation', () => {
    it('exports all 5 core datasets as CSV and JSON for OWNER with strict tenant isolation', async () => {
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })

      const expectations: readonly [string, string, string, string][] = [
        ['facts', 'fact_id,subject_type,subject_id,attribute_key,value_json,status,risk_level,origin,valid_until,created_at,product_slug', '240', '999'],
        ['products', 'sku,model_no,name_zh,slug,status', 'SKU-G6-A', 'SKU-G6-B'],
        [
          'inquiries',
          'inquiry_id,channel,buyer_name,buyer_company,buyer_country,subject,created_at,buyer_email,buyer_phone,status,message',
          'RFQ-A-500pcs',
          'RFQ-B-500pcs',
        ],
        [
          'customers',
          'contact_id,name,email,phone,company_name,country,source,data_source,tags,created_at',
          'CustomerCompany-A GmbH',
          'CustomerCompany-B GmbH',
        ],
        [
          'ledger',
          'entry_id,ledger_source,kind,currency,amount_micros,balance_after_micros,gross_minor,net_minor,settlement_status,reference,created_at',
          '350000000',
          '880000000',
        ],
      ]

      // Row IDs and timestamps are random hex/digits and may contain "240" or "999" by chance; only exported data counts.
      const data = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '')

      for (const [dataset, expectedHeader, mustContainA, mustNotContainB] of expectations) {
        const csvRes = await getGrowth(new Request(`${ORIGIN}/api/r3r4/growth?export=${dataset}`))
        expect(csvRes.status, `CSV status for ${dataset}`).toBe(200)
        expect(csvRes.headers.get('content-type')).toContain('text/csv')
        const csvText = await csvRes.text()
        expect(csvText.replace(/^\uFEFF/, '').split('\n')[0]).toBe(expectedHeader)
        expect(data(csvText)).toContain(mustContainA)
        expect(data(csvText)).not.toContain(mustNotContainB)

        const jsonRes = await getGrowth(new Request(`${ORIGIN}/api/r3r4/growth?export=${dataset}&format=json`))
        expect(jsonRes.status, `JSON status for ${dataset}`).toBe(200)
        const jsonBody = (await jsonRes.json()) as { ok: boolean; readOnly: boolean; resource: string; count: number; items: Row[] }
        expect(jsonBody.ok).toBe(true)
        expect(jsonBody.readOnly).toBe(true)
        expect(jsonBody.resource).toBe(dataset)
        expect(jsonBody.count).toBeGreaterThanOrEqual(1)
        expect(data(JSON.stringify(jsonBody.items))).toContain(mustContainA)
        expect(data(JSON.stringify(jsonBody.items))).not.toContain(mustNotContainB)
      }
    })

    it('enforces exact DATASET_ALLOWED_ROLES across OWNER, ADMIN, EDITOR, SALES, FINANCE, and VIEWER', async () => {
      const matrix: readonly [string, string, readonly string[]][] = [
        ['OWNER', tenantA.ownerId, ['facts', 'products', 'inquiries', 'customers', 'ledger', 'quotes', 'trade-show-leads']],
        ['ADMIN', tenantA.adminId, ['facts', 'products', 'inquiries', 'customers', 'ledger', 'quotes', 'trade-show-leads']],
        ['EDITOR', tenantA.editorId, ['facts', 'products']],
        ['SALES', tenantA.salesId, ['inquiries']],
        ['FINANCE', tenantA.financeId, ['ledger', 'quotes']],
        ['VIEWER', tenantA.viewerId, []],
      ]
      const allDatasets = ['facts', 'products', 'inquiries', 'customers', 'ledger', 'quotes', 'trade-show-leads'] as const

      for (const [roleName, userId, allowedList] of matrix) {
        mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId })
        for (const ds of allDatasets) {
          const res = await getGrowth(new Request(`${ORIGIN}/api/r3r4/growth?export=${ds}`))
          const expectedStatus = allowedList.includes(ds) ? 200 : 403
          expect(res.status, `${roleName} -> ${ds}`).toBe(expectedStatus)
        }
      }
    })
  })

  describe('G6-02: Nginx-safe read-only Open API v1 (/api/open/v1/[resource]) with X-API-Key & scope enforcement', () => {
    it('authenticates X-API-Key even when Nginx strips Authorization to empty string, returns JSON/CSV across all 7 scopes, and rejects write methods with 405', async () => {
      const allScopes = ['facts:read', 'products:read', 'inquiries:read', 'customers:read', 'ledger:read', 'quotes:read', 'trade_show_leads:read'] as const

      const issued = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'create_api_key',
        keyLabel: 'Full Read-Only ERP Integration',
        scopes: allScopes,
      })
      expect(issued.status).toBe(201)
      const apiKey = String(issued.body.apiKeyOnce)
      const keyId = String(issued.body.keyId)
      expect(apiKey.startsWith('tp_live_')).toBe(true)

      mocks.session.mockResolvedValue(null)

      const datasets = ['facts', 'products', 'inquiries', 'customers', 'ledger', 'quotes', 'trade-show-leads'] as const
      for (const resource of datasets) {
        const openJsonRes = await getOpenApi(
          new Request(`${ORIGIN}/api/open/v1/${resource}`, {
            headers: { 'X-API-Key': apiKey, authorization: '' },
          }),
          { params: Promise.resolve({ resource }) },
        )
        expect(openJsonRes.status, `Open API JSON ${resource}`).toBe(200)
        const payload = (await openJsonRes.json()) as { ok: boolean; readOnly: boolean; resource: string; count: number; items: Row[] }
        expect(payload.ok).toBe(true)
        expect(payload.readOnly).toBe(true)
        expect(payload.resource).toBe(resource)
        expect(payload.count).toBe(1)

        const openCsvRes = await getOpenApi(
          new Request(`${ORIGIN}/api/open/v1/${resource}?format=csv`, {
            headers: { 'x-open-api-key': apiKey },
          }),
          { params: Promise.resolve({ resource }) },
        )
        expect(openCsvRes.status, `Open API CSV ${resource}`).toBe(200)
        const openCsv = await openCsvRes.text()

        const growthKeyCsvRes = await getGrowth(
          new Request(`${ORIGIN}/api/r3r4/growth?export=${resource}`, {
            headers: { 'X-API-Key': apiKey, authorization: '' },
          }),
        )
        expect(growthKeyCsvRes.status).toBe(200)
        expect(await growthKeyCsvRes.text()).toBe(openCsv)

        mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
        const memberCsv = await (await getGrowth(new Request(`${ORIGIN}/api/r3r4/growth?export=${resource}`))).text()
        expect(openCsv).toBe(memberCsv)
        mocks.session.mockResolvedValue(null)
      }

      const conflictRes = await getOpenApi(
        new Request(`${ORIGIN}/api/open/v1/products`, {
          headers: { 'X-API-Key': apiKey, authorization: 'Bearer tp_live_different_token_value' },
        }),
        { params: Promise.resolve({ resource: 'products' }) },
      )
      expect(conflictRes.status).toBe(401)

      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const cookieOnlyRes = await getOpenApi(new Request(`${ORIGIN}/api/open/v1/products`), {
        params: Promise.resolve({ resource: 'products' }),
      })
      expect(cookieOnlyRes.status).toBe(401)

      const narrow = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'create_api_key',
        keyLabel: 'Facts Only Key',
        scopes: ['facts:read'],
      })
      const narrowKey = String(narrow.body.apiKeyOnce)
      const forbiddenScopeRes = await getOpenApi(new Request(`${ORIGIN}/api/open/v1/customers`, { headers: { 'X-API-Key': narrowKey } }), {
        params: Promise.resolve({ resource: 'customers' }),
      })
      expect(forbiddenScopeRes.status).toBe(403)
      expect((await forbiddenScopeRes.json()).code).toBe('insufficient_api_key_scope')

      for (const [method, handler] of [
        ['POST', postOpenApi],
        ['PUT', putOpenApi],
        ['PATCH', patchOpenApi],
        ['DELETE', deleteOpenApi],
      ] as const) {
        const res = await handler(new Request(`${ORIGIN}/api/open/v1/products`, { method, headers: { 'X-API-Key': apiKey } }), {
          params: Promise.resolve({ resource: 'products' }),
        })
        expect(res.status, `${method} /api/open/v1/products`).toBe(405)
        expect(res.headers.get('allow')).toBe('GET')
        expect(await res.json()).toMatchObject({ code: 'read_only_open_api', allow: 'GET' })
      }

      await postForm(tenantA.tenantId, tenantA.ownerId, { action: 'revoke_api_key', keyId })
      const revokedRes = await getOpenApi(new Request(`${ORIGIN}/api/open/v1/products`, { headers: { 'X-API-Key': apiKey } }), {
        params: Promise.resolve({ resource: 'products' }),
      })
      expect(revokedRes.status).toBe(401)
    })
  })

  describe('G6-03 & F8-03: One-time webhook secret reveal, DNS SSRF guard, real HTTPS POST delivery, business event hooks & storefront UTM attribution', () => {
    it('reveals one-time signing secret via HttpOnly cookie, blocks SSRF DNS IPs, delivers real HMAC-signed POSTs, and wires inquiry/publish/quote events + F8-03 pageview/UTM attribution', async () => {
      const capturedDeliveries: { url: string; headers: Headers; rawBody: string }[] = []
      const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const headers = new Headers(init?.headers)
        const rawBody = typeof init?.body === 'string' ? init.body : ''
        capturedDeliveries.push({ url, headers, rawBody })
        return new Response('{"received":true}', { status: 202, headers: { 'content-type': 'application/json' } })
      })
      vi.stubGlobal('fetch', fetchSpy)

      // 1. Create webhook -> 303 redirect with signed HttpOnly cookie (never in URL!)
      const created = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'create_webhook',
        targetUrl: 'https://erp.merchant-a.example/webhooks/events',
        subscribedEvents: ['inquiry.created', 'payment.received', 'site.published', 'quote.sent'],
        returnTo: '/settings/data-api',
      })
      expect(created.status).toBe(303)
      expect(created.headers.get('location')).toBe(`${ORIGIN}/settings/data-api`)
      const setCookie = created.headers.get('set-cookie') ?? ''
      expect(setCookie).toContain(`${ONE_TIME_WEBHOOK_RECEIPT_COOKIE}=`)
      const cookieVal = new RegExp(`${ONE_TIME_WEBHOOK_RECEIPT_COOKIE}=([^;]+)`).exec(setCookie)?.[1] ?? ''
      expect(cookieVal.length).toBeGreaterThan(20)
      mocks.cookieMap.set(ONE_TIME_WEBHOOK_RECEIPT_COOKIE, decodeURIComponent(cookieVal))

      const wsBefore = await loadG6OpenApiWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      expect(wsBefore.outboundDispatchEnabled).toBe(true)
      const hook = wsBefore.webhooks.find((w) => w.targetUrl === 'https://erp.merchant-a.example/webhooks/events')
      if (!hook) throw new Error('Expected created webhook endpoint')

      const receipt = decodeOneTimeWebhookReceiptCookie(decodeURIComponent(cookieVal), { tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const hookSigRef = String(receipt?.issuedCredential ?? '')
      expect(hookSigRef.startsWith('tphook_')).toBe(true)
      // Stored as ciphertext, never as the issued secret
      const sigRefRow = (await sql<{ signing_secret_ref: string }>('SELECT signing_secret_ref FROM tenant_webhook_endpoint WHERE id = $1::uuid', [hook.id]))[0]
      expect(String(sigRefRow?.signing_secret_ref)).toMatch(/^enc:v1:/)
      expect(String(sigRefRow?.signing_secret_ref)).not.toContain(hookSigRef)

      // SSR check: one-time signing credential banner appears on /settings/data-api
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const htmlWithReceiptBanner = renderToStaticMarkup(await DataExportAndOpenApiPage())
      expect(htmlWithReceiptBanner).toContain(hookSigRef)
      expect(htmlWithReceiptBanner).not.toContain('min-h-9')
      mocks.cookieMap.delete(ONE_TIME_WEBHOOK_RECEIPT_COOKIE)

      // 2. DNS SSRF protection: resolving to metadata/loopback IP blocks BEFORE fetch is invoked
      const ssrfOutcomes = await dispatchTenantWebhooksForEvent({
        db,
        actorMode: 'member',
        tenantId: tenantA.tenantId,
        userId: tenantA.ownerId,
        webhookId: hook.id,
        eventType: 'payment.received',
        payload: { test: 'ssrf_probe' },
        fetchImpl: fetchSpy as unknown as typeof fetch,
        lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
      })
      expect(ssrfOutcomes).toHaveLength(1)
      expect(ssrfOutcomes[0]?.deliveryStatus).toBe('FAILED')
      expect(ssrfOutcomes[0]?.responseExcerpt).toContain('ssrf_blocked_resolved_ip:169.254.169.254')
      expect(fetchSpy).not.toHaveBeenCalled()

      // 3. Live test_webhook / enqueue_webhook_event dispatches real signed HTTPS POST and verifies HMAC signature
      const liveTestRes = await postForm(
        tenantA.tenantId,
        tenantA.ownerId,
        {
          action: 'test_webhook',
          webhookId: hook.id,
          eventType: 'payment.received',
          eventSummary: 'Invoice INV-2026-88 paid',
        },
        { accept: 'application/json' },
      )
      expect(liveTestRes.status).toBe(200)
      expect(capturedDeliveries.length).toBe(1)
      const firstCall = capturedDeliveries[0]
      if (!firstCall) throw new Error('Expected captured webhook POST')
      expect(firstCall.headers.get('x-webhook-event')).toBe('payment.received')
      const tsHeader = firstCall.headers.get('x-webhook-timestamp') ?? ''
      const sigHeader = firstCall.headers.get('x-webhook-signature') ?? ''
      const expectedSig = `sha256=${createHmac('sha256', hookSigRef).update(`${tsHeader}.${firstCall.rawBody}`, 'utf8').digest('hex')}`
      expect(sigHeader).toBe(expectedSig)

      // 4. Real business events: quote.sent & site.published fire signed webhooks automatically
      const draftQuote = await createMerchantQuoteDraft(db, { tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never, {
        kind: 'QUOTE',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [{ description: '200W Highbay Luminaire', quantity: '50', unit: 'pcs', unitPriceMinor: '12000' }],
      })
      await approveAndSendMerchantQuote(db, { tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never, draftQuote.id)

      const pageData = buildHomePage(confirmedFactIdA)
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const pubRes = await executeEditorAtomicPublish(toPuckData(pageData), 'en')
      expect(pubRes.ok).toBe(true)

      // 5. F8-03 + inquiry.created: Storefront PAGE_VIEW via edgeDb (app_public) & Referer landingUrl + UTM inquiry submission
      await sql(
        `INSERT INTO marketing_campaign (
           tenant_id, campaign_name, channel, campaign_type, objective, landing_slug,
           headline, offer_cta, utm_source, utm_medium, utm_campaign, status
         ) VALUES ($1::uuid, 'Spring LED Promo', 'LINKEDIN_ADS', 'NEW_PRODUCT', 'RFQ_LEAD_GEN', 'spring-highbay',
                   'Spring Highbay Offer', 'Get Quote', 'linkedin', 'social', 'spring-highbay-2027', 'DRAFT')`,
        [tenantA.tenantId],
      )

      // Record both an ORGANIC_SEARCH visit from Google and a campaign visit via edgeDb (app_public)
      const organicRecorded = await recordPublicStorefrontPageviewInDb(edgeDb, {
        tenantId: tenantA.tenantId,
        siteId: tenantA.siteId,
        pagePath: '/products/highbay-a',
        referrer: 'https://www.google.com/search?q=industrial+led+highbay',
      })
      expect(organicRecorded).toBe(true)

      const campaignVisitRecorded = await recordPublicStorefrontPageviewInDb(edgeDb, {
        tenantId: tenantA.tenantId,
        siteId: tenantA.siteId,
        pagePath: '/lp/spring-highbay',
        referrer: 'https://www.linkedin.com/feed/',
        searchParams: new URLSearchParams('utm_source=linkedin&utm_medium=social&utm_campaign=spring-highbay-2027'),
      })
      expect(campaignVisitRecorded).toBe(true)

      // Submit storefront inquiry via /_api/inquiry WITHOUT landingPath field (relying on same-origin Referer with UTM!)
      const runtime = createPlatformBackendRuntime()
      const liveRel = (await sql<{ id: string }>('SELECT current_release_id::text AS id FROM site WHERE id = $1::uuid', [tenantA.siteId]))[0]?.id ?? 'rel-live'
      await runtime.adapters.storage.putObject({
        tenantId: tenantA.tenantId,
        path: `releases/${tenantA.tenantId}/${liveRel}/index.html`,
        body: new TextEncoder().encode('<!doctype html><html><body>Live</body></html>'),
        contentType: 'text/html; charset=utf-8',
      })
      await runtime.adapters.edgeKv.putRoute({
        hostname: tenantA.hostname,
        tenantId: tenantA.tenantId,
        releaseId: liveRel,
        storagePrefix: `releases/${tenantA.tenantId}/${liveRel}`,
      })

      const formBody = new URLSearchParams({
        name: 'Lukas Weber',
        email: 'lukas.weber@munich-lighting.example',
        company: 'Munich Lighting GmbH',
        message: 'Interested in 300pcs Spring Highbay promo pricing.',
        consent: 'true',
        'cf-turnstile-response': 'local-turnstile-pass',
      }).toString()
      const inqReq = new Request(`https://${tenantA.hostname}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: `https://${tenantA.hostname}`,
          referer: `https://${tenantA.hostname}/lp/spring-highbay?utm_source=linkedin&utm_medium=social&utm_campaign=spring-highbay-2027`,
        },
        body: formBody,
      })
      const inqRes = await handleApiRequest({
        request: inqReq,
        url: new URL(inqReq.url),
        hostname: tenantA.hostname,
        runtime,
        maxJsonBodyBytes: 64 * 1024,
        pgEdge: {
          edgeDb,
          resolveSiteTarget: async () => ({
            tenantId: tenantA.tenantId,
            siteId: tenantA.siteId,
            releaseId: liveRel,
            canonicalSiteUrl: `https://${tenantA.hostname}/`,
          }),
        },
      })
      expect(inqRes.status).toBe(202)

      // Webhooks are sent in the background; a slow machine needs longer than a fixed pause
      // Publish, quote and inquiry each send theirs on their own, in no fixed order: wait for every one, not only the last sent
      await vi.waitFor(
        () =>
          expect(capturedDeliveries.map((d) => d.headers.get('x-webhook-event'))).toEqual(
            expect.arrayContaining(['payment.received', 'quote.sent', 'site.published', 'inquiry.created']),
          ),
        { timeout: 10_000 },
      )

      // Verify inquiry.landing_url & inquiry.utm persisted and F8-03 campaign metrics reflect both visit & inquiry!
      const savedInq = (
        await sql<{ landing_url: string; utm: Row }>('SELECT landing_url, utm FROM inquiry WHERE tenant_id = $1::uuid AND buyer_email = $2 LIMIT 1', [
          tenantA.tenantId,
          'lukas.weber@munich-lighting.example',
        ])
      )[0]
      expect(savedInq?.landing_url).toBe(`https://${tenantA.hostname}/lp/spring-highbay`)
      expect(savedInq?.utm).toEqual({
        source: 'linkedin',
        medium: 'social',
        campaign: 'spring-highbay-2027',
      })

      const campaigns = await loadF8CampaignsWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      const springCamp = campaigns.find((c) => c.landingSlug === 'spring-highbay')
      expect(springCamp?.visitsCount).toBe(1)
      expect(springCamp?.inquiriesCount).toBe(1)

      const eventTypesDelivered = capturedDeliveries.map((d) => d.headers.get('x-webhook-event'))
      expect(eventTypesDelivered).toEqual(expect.arrayContaining(['payment.received', 'quote.sent', 'site.published', 'inquiry.created']))

      const wsAfter = await loadG6OpenApiWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      const updatedHook = wsAfter.webhooks.find((w) => w.id === hook.id)
      expect(updatedHook?.deliveryVerified).toBe(true)
      expect(updatedHook?.lastStatusCode).toBe(202)
      const wsTenantB = await loadG6OpenApiWorkspace({ tenantId: tenantB.tenantId, userId: tenantB.ownerId } as never)
      expect(wsTenantB.deliveries.length).toBe(0)
    })
  })

  describe('G5-01, G5-02, G5-03: GSC/Bing CSV+JSON import, full URLs, /products & 404 routes, &locale= editor link, bilingual zh-CN hints & HTML error banner', () => {
    it('imports real GSC header CSV & JSON with full URLs, binds /products/<slug> & NOT_FOUND_404, renders &locale= editor link, and localizes zh-CN advice', async () => {
      const livePages = await loadG5LiveReleasePages({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      expect(livePages.length).toBe(1)
      expect(livePages[0]).toMatchObject({ id: liveHomePageIdA, route: '/', locale: 'en', pageType: 'HOME' })

      const catalog = await loadG5SiteRouteCatalog({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      expect(catalog.organicPageviewsCount).toBeGreaterThanOrEqual(1)

      // 1. Real Google Search Console header CSV with full URLs, CTR%, human-readable Reason strings, /products/highbay-a, and 404 URL
      const gscHeaderCsv = [
        'Top queries,Page,Clicks,Impressions,CTR,Position,Reason',
        `"200w ufo highbay",https://${tenantA.hostname}/products/highbay-a?utm_source=gsc,3,180,1.67%,6.8,Submitted and indexed`,
        `"ip66 led luminaire",https://${tenantA.hostname}/,1,90,1.11%,11.2,"Excluded by 'noindex' tag"`,
        `"",https://${tenantA.hostname}/old-2021-datasheet.pdf,0,0,0%,,"Not found (404)"`,
        `"niche spec query",https://${tenantA.hostname}/contact,0,5,0%,4.2,Indexed`,
      ].join('\n')

      const gscCsvRes = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'import_search_csv',
        searchEngine: 'GOOGLE',
        csvText: gscHeaderCsv,
      })
      expect(gscCsvRes.status).toBe(303)

      // 2. Real JSON import (GSC Search Analytics rows format)
      const gscJsonRes = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'import_search_csv',
        searchEngine: 'BING',
        csvText: JSON.stringify({
          rows: [
            {
              keys: ['industrial led catalog', `https://${tenantA.hostname}/products`],
              clicks: 2,
              impressions: 140,
              position: 8.5,
              status: 'Crawled - currently not indexed',
            },
          ],
        }),
      })
      expect(gscJsonRes.status).toBe(303)

      // 3. Draft-only non-404 route in CSV still rejects atomically with 422 (API caller) and 303 ?error=unverified_page_path (HTML form caller)
      const badApiRes = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'seed_search_queries',
        queryText: 'draft page query',
        pagePath: `https://${tenantA.hostname}/unpublished-draft`,
        impressions: '50',
        clicks: '2',
      })
      expect(badApiRes.status).toBe(422)

      const badHtmlFormRes = await postForm(
        tenantA.tenantId,
        tenantA.ownerId,
        {
          action: 'seed_search_queries',
          queryText: 'draft page query',
          pagePath: '/unpublished-draft',
          impressions: '50',
          clicks: '2',
          returnTo: '/analytics/search-performance',
        },
        { accept: 'text/html,application/xhtml+xml' },
      )
      expect(badHtmlFormRes.status).toBe(303)
      expect(badHtmlFormRes.headers.get('location')).toBe(`${ORIGIN}/analytics/search-performance?error=unverified_page_path`)

      const allQueries = await loadG5SearchWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      const prodDetailRow = allQueries.find((q) => q.queryText === '200w ufo highbay')
      expect(prodDetailRow).toMatchObject({
        pagePath: '/products/highbay-a',
        boundPageId: null,
        boundPageType: 'PRODUCT_DETAIL',
        indexingStatus: 'INDEXED',
        impressions: 180,
        clicks: 3,
      })
      expect(prodDetailRow?.optimizationHint).toContain('Low CTR')

      const dead404Row = allQueries.find((q) => q.pagePath === '/old-2021-datasheet.pdf')
      expect(dead404Row).toMatchObject({
        queryText: '(page indexing)',
        boundPageId: null,
        indexingStatus: 'NOT_FOUND_404',
      })
      expect(dead404Row?.optimizationHint).toContain('/seo/redirects')

      // Small sample (<10 impressions) must NOT trigger Low CTR alert
      const tinySampleRow = allQueries.find((q) => q.queryText === 'niche spec query')
      expect(tinySampleRow?.impressions).toBe(5)
      expect(tinySampleRow?.optimizationHint).not.toContain('Low CTR')

      // 4. English SSR check: /editor?pageId=<id>&locale=en, live storefront URL link, and error banner
      mocks.locale = 'en'
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const enHtml = renderToStaticMarkup(await SearchPerformancePage({ searchParams: Promise.resolve({ error: 'unverified_page_path' }) }))
      expect(enHtml).toContain(`/editor?pageId=${liveHomePageIdA}&amp;locale=en`)
      expect(enHtml).toContain(`https://${tenantA.hostname}/products/highbay-a`)
      expect(enHtml).toContain('role="alert"')

      // 5. Chinese (zh-CN) SSR check: localized status badges and Chinese modification advice
      mocks.locale = 'zh-CN'
      const zhHtml = renderToStaticMarkup(await SearchPerformancePage())
      expect(zhHtml).toContain('被 noindex 标签排除')
      expect(zhHtml).toContain('配置 301 永久重定向')
      expect(zhHtml).toContain('点击率偏低')
      mocks.locale = 'en'
    })
  })
})
