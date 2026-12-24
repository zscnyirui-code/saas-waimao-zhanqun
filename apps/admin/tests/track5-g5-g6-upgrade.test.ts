import { createHmac } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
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
import DataExportAndOpenApiPage from '@/app/settings/data-api/page'
import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'
import { loadG5LiveReleasePages, loadG5SearchWorkspace, loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'

type Row = Record<string, unknown>
type Fields = Record<string, string | readonly string[]>

interface TenantActors {
  readonly tenantId: string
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

describe('Track 5 G5 & G6 Priority Upgrades (G6-01..03, G5-01..03 · real PGlite + admin entry)', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''
  let tenantA: TenantActors
  let tenantB: TenantActors
  let liveHomePageIdA = ''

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

    // 1. Seed confirmed fact (G6-01 facts)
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

    // 2. Seed product (G6-01 products)
    await sql(`INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1::uuid, $2, $3, $4, $5, 'ACTIVE')`, [
      tenantId,
      `SKU-G6-${marker}`,
      `MDL-${marker}-100`,
      `高棚灯-${marker}`,
      `highbay-${marker.toLowerCase()}`,
    ])

    // 3. Seed inquiry (G6-01 inquiries)
    await sql(
      `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, subject, message)
       VALUES ($1::uuid, 'WEB_FORM', $2, $3, $4, 'DE', $5, 'Need IES files and MOQ')`,
      [tenantId, `Buyer ${marker}`, `buyer-${marker.toLowerCase()}@corp.example`, `BuyerCorp-${marker}`, `RFQ-${marker}-500pcs`],
    )

    // 4. Seed CRM company + contact (G6-01 customers)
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

    // 5. Seed wallet + online CREDITED topup -> generates real wallet_ledger entry (G6-01 ledger)
    await sql(`INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1::uuid, 'USD', $2::uuid)`, [tenantId, ownerId])
    const topupId = await queryId(
      `INSERT INTO topup (tenant_id, currency, method, status, amount_minor, fee_minor, provider, provider_payment_id, created_by)
       VALUES ($1::uuid, 'USD', 'ONLINE', 'PENDING', $2, 0, 'stripe', $3, $4::uuid) RETURNING id::text AS id`,
      [tenantId, marker === 'A' ? 35000 : 88000, `pi_g6_${slug}`, ownerId],
    )
    await sql(`UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, topupId])

    // 6. Seed quote & trade show lead (backwards compatibility)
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

    // 7. Publish live site for Tenant A (for G5-01..03 live release page binding & diagnostics)
    if (marker === 'A') {
      const siteId = await queryId(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1::uuid, 'en', ARRAY['en']) RETURNING id::text AS id`, [
        tenantId,
      ])
      await sql(`INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`, [
        `${slug}.sites.neutral-host.test`,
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
      // Also insert a draft-only page that must NOT appear in live pages or accept G5 metrics
      await sql(`INSERT INTO page (tenant_id, site_id, route, page_type) VALUES ($1::uuid, $2::uuid, '/unpublished-draft', 'CUSTOM')`, [tenantId, siteId])
    }

    return { tenantId, ownerId, adminId, editorId, salesId, financeId, viewerId }
  }

  async function postForm(tenantId: string, userId: string, fields: Fields): Promise<{ status: number; body: Row }> {
    mocks.session.mockResolvedValue({ tenantId, userId })
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) {
      for (const item of typeof v === 'string' ? [v] : v) {
        form.append(k, item)
      }
    }
    const res = await postGrowth(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    const isJson = res.headers.get('content-type')?.includes('application/json')
    return { status: res.status, body: isJson ? ((await res.json()) as Row) : {} }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'track5-g5g6-static-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    tenantA = await seedTenantWithRoles('t5-g5g6-a', 'A')
    tenantB = await seedTenantWithRoles('t5-g5g6-b', 'B')
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  describe('G6-01: 5 core bulk exports (facts, products, inquiries, customers, ledger) + role scoping & tenant isolation', () => {
    it('exports all 5 core datasets as CSV and JSON for OWNER with strict tenant isolation', async () => {
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })

      const expectations: readonly [string, string, string, string][] = [
        ['facts', 'fact_id,subject_type,subject_id,attribute_key,value_json,status,risk_level,origin,valid_until,created_at', '240', '999'],
        ['products', 'sku,model_no,name_zh,slug,status', 'SKU-G6-A', 'SKU-G6-B'],
        ['inquiries', 'inquiry_id,channel,buyer_name,buyer_company,buyer_country,subject,created_at', 'RFQ-A-500pcs', 'RFQ-B-500pcs'],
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

      for (const [dataset, expectedHeader, mustContainA, mustNotContainB] of expectations) {
        const csvRes = await getGrowth(new Request(`${ORIGIN}/api/r3r4/growth?export=${dataset}`))
        expect(csvRes.status, `CSV status for ${dataset}`).toBe(200)
        expect(csvRes.headers.get('content-type')).toContain('text/csv')
        const csvText = await csvRes.text()
        expect(csvText.split('\n')[0]).toBe(expectedHeader)
        expect(csvText).toContain(mustContainA)
        expect(csvText).not.toContain(mustNotContainB)

        const jsonRes = await getGrowth(new Request(`${ORIGIN}/api/r3r4/growth?export=${dataset}&format=json`))
        expect(jsonRes.status, `JSON status for ${dataset}`).toBe(200)
        const jsonBody = (await jsonRes.json()) as { ok: boolean; readOnly: boolean; resource: string; count: number; items: Row[] }
        expect(jsonBody.ok).toBe(true)
        expect(jsonBody.readOnly).toBe(true)
        expect(jsonBody.resource).toBe(dataset)
        expect(jsonBody.count).toBeGreaterThanOrEqual(1)
        expect(JSON.stringify(jsonBody.items)).toContain(mustContainA)
        expect(JSON.stringify(jsonBody.items)).not.toContain(mustNotContainB)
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

      // Clear session cookie to prove /api/open/v1/[resource] works purely via X-API-Key behind Nginx (Authorization: "")
      mocks.session.mockResolvedValue(null)

      const datasets = ['facts', 'products', 'inquiries', 'customers', 'ledger', 'quotes', 'trade-show-leads'] as const
      for (const resource of datasets) {
        // 1. Live Nginx simulation: proxy_set_header Authorization ""; + X-API-Key header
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

        // 2. ?format=csv on /api/open/v1/[resource] matches member CSV export byte-for-byte
        const openCsvRes = await getOpenApi(
          new Request(`${ORIGIN}/api/open/v1/${resource}?format=csv`, {
            headers: { 'x-open-api-key': apiKey },
          }),
          { params: Promise.resolve({ resource }) },
        )
        expect(openCsvRes.status, `Open API CSV ${resource}`).toBe(200)
        const openCsv = await openCsvRes.text()

        // Also test X-API-Key on /api/r3r4/growth?export=<resource> when Authorization is stripped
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

      // 3. Conflicting X-API-Key and Authorization: Bearer must reject 401
      const conflictRes = await getOpenApi(
        new Request(`${ORIGIN}/api/open/v1/products`, {
          headers: {
            'X-API-Key': apiKey,
            authorization: 'Bearer tp_live_different_token_value',
          },
        }),
        { params: Promise.resolve({ resource: 'products' }) },
      )
      expect(conflictRes.status).toBe(401)
      expect((await conflictRes.json()).code).toBe('invalid_or_revoked_api_key')

      // 4. Browser session alone (without API key) must NOT authenticate /api/open/v1/[resource]
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const cookieOnlyRes = await getOpenApi(new Request(`${ORIGIN}/api/open/v1/products`), {
        params: Promise.resolve({ resource: 'products' }),
      })
      expect(cookieOnlyRes.status).toBe(401)
      expect((await cookieOnlyRes.json()).code).toBe('invalid_or_revoked_api_key')

      // 5. Scope enforcement: key with only facts:read gets 403 insufficient_api_key_scope on customers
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

      // 6. Read-only enforcement: POST / PUT / PATCH / DELETE return 405 read_only_open_api + Allow: GET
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

      // 7. Revoking key immediately blocks X-API-Key access with 401
      await postForm(tenantA.tenantId, tenantA.ownerId, { action: 'revoke_api_key', keyId })
      const revokedRes = await getOpenApi(new Request(`${ORIGIN}/api/open/v1/products`, { headers: { 'X-API-Key': apiKey } }), {
        params: Promise.resolve({ resource: 'products' }),
      })
      expect(revokedRes.status).toBe(401)
    })
  })

  describe('G6-03: Webhook event subscriptions (inquiry.created, payment.received, site.published, quote.sent) & signed delivery ledger', () => {
    it('registers selectable webhook events, records HMAC-signed event deliveries into tenant_webhook_delivery, and renders /settings/data-api cleanly', async () => {
      const badEvents = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'create_webhook',
        targetUrl: 'https://erp.merchant-a.example/webhooks/events',
        subscribedEvents: ['inquiry.created', 'invalid.event'],
      })
      expect(badEvents.status).toBe(400)

      const created = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'create_webhook',
        targetUrl: 'https://erp.merchant-a.example/webhooks/events',
        subscribedEvents: ['inquiry.created', 'payment.received', 'site.published'],
      })
      expect(created.status).toBe(303)

      const wsBefore = await loadG6OpenApiWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      const hook = wsBefore.webhooks.find((w) => w.targetUrl === 'https://erp.merchant-a.example/webhooks/events')
      if (!hook) throw new Error('Expected created webhook endpoint')
      expect(hook.subscribedEvents).toEqual(['inquiry.created', 'payment.received', 'site.published'])

      // Enqueue site.published & payment.received signed event deliveries
      const queuedPublish = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'enqueue_webhook_event',
        webhookId: hook.id,
        eventType: 'site.published',
        eventSummary: 'Release v2 live on residential-agent storefront',
      })
      expect(queuedPublish.status).toBe(303)

      const dryPayment = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'dry_run_webhook_signature',
        webhookId: hook.id,
        eventType: 'payment.received',
      })
      expect(dryPayment.status).toBe(200)
      expect(dryPayment.body.event).toBe('payment.received')

      // Unsubscribed quote.sent on this hook returns 409
      const unsubEvent = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'enqueue_webhook_event',
        webhookId: hook.id,
        eventType: 'quote.sent',
      })
      expect(unsubEvent.status).toBe(409)

      // Verify cryptographic HMAC-SHA256 signature stored in tenant_webhook_delivery
      const secretRow = (await sql<{ signing_secret_ref: string }>('SELECT signing_secret_ref FROM tenant_webhook_endpoint WHERE id = $1::uuid', [hook.id]))[0]
      const deliveriesInDb = await sql<{ event_type: string; payload: Row; signature_header: string; delivery_status: string }>(
        'SELECT event_type, payload, signature_header, delivery_status FROM tenant_webhook_delivery WHERE tenant_id = $1::uuid ORDER BY created_at DESC',
        [tenantA.tenantId],
      )
      expect(deliveriesInDb.length).toBe(2)
      expect(deliveriesInDb.map((d) => d.event_type)).toEqual(expect.arrayContaining(['site.published', 'payment.received']))
      for (const row of deliveriesInDb) {
        expect(row.delivery_status).toBe('SIGNED_OUTBOX_QUEUED')
        expect(row.signature_header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/)
        const [tPart, v1Part] = row.signature_header.split(',')
        const ts = tPart?.slice(2) ?? ''
        const expectedHmac = createHmac('sha256', String(secretRow?.signing_secret_ref))
          .update(`${ts}.${JSON.stringify(row.payload)}`, 'utf8')
          .digest('hex')
        expect(v1Part).toBe(`v1=${expectedHmac}`)
      }

      const wsAfter = await loadG6OpenApiWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      expect(wsAfter.deliveries.length).toBe(2)
      const wsTenantB = await loadG6OpenApiWorkspace({ tenantId: tenantB.tenantId, userId: tenantB.ownerId } as never)
      expect(wsTenantB.deliveries.length).toBe(0)

      // SSR check on /settings/data-api
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const html = renderToStaticMarkup(await DataExportAndOpenApiPage())
      for (const ds of ['facts', 'products', 'inquiries', 'customers', 'ledger', 'quotes', 'trade-show-leads']) {
        expect(html).toContain(`/api/r3r4/growth?export=${ds}`)
      }
      for (const sc of ['facts:read', 'products:read', 'inquiries:read', 'customers:read', 'ledger:read', 'quotes:read', 'trade_show_leads:read']) {
        expect(html).toContain(`value="${sc}"`)
      }
      for (const ev of ['inquiry.created', 'payment.received', 'site.published', 'quote.sent']) {
        expect(html).toContain(`value="${ev}"`)
      }
      expect(html).toContain('X-API-Key')
      expect(html).toContain('/api/open/v1/products')
      expect(html).toContain('site.published')
      expect(html).not.toContain('min-h-9')
    })
  })

  describe('G5-01, G5-02, G5-03: Search performance indexing anomalies, live page selector/binding, bulk CSV import & factual modification advice', () => {
    it('loads live release pages, binds single & bulk CSV queries to concrete pages, diagnoses indexing anomalies & low CTR, and renders /analytics/search-performance', async () => {
      const livePages = await loadG5LiveReleasePages({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      expect(livePages.length).toBe(1)
      expect(livePages[0]).toMatchObject({ id: liveHomePageIdA, route: '/', locale: 'en', pageType: 'HOME' })

      // 1. G5-01 & G5-03: Record individual indexing anomaly snapshots
      const anomalyCases: readonly [string, string, string][] = [
        ['industrial led highbay', 'BLOCKED_NOINDEX', '/seo'],
        ['legacy halogen fixture', 'NOT_FOUND_404', '/seo/redirects'],
        ['ip66 linear tri-proof light', 'CANONICAL_MISMATCH', 'canonical'],
        ['oem die-cast floodlight', 'CRAWLED_NOT_INDEXED', 'confirmed'],
      ]

      for (const [queryText, indexingStatus, expectedAdviceToken] of anomalyCases) {
        const res = await postForm(tenantA.tenantId, tenantA.ownerId, {
          action: 'seed_search_queries',
          queryText,
          pagePath: '/',
          searchEngine: 'GOOGLE',
          indexingStatus,
          impressions: '120',
          clicks: '2',
          avgPosition: '14.5',
        })
        expect(res.status, `seed ${indexingStatus}`).toBe(303)
        const rows = await loadG5SearchWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
        const saved = rows.find((r) => r.queryText === queryText)
        expect(saved?.indexingStatus).toBe(indexingStatus)
        expect(saved?.boundPageId).toBe(liveHomePageIdA)
        expect(saved?.boundPageRoute).toBe('/')
        expect(saved?.boundPageType).toBe('HOME')
        expect(saved?.optimizationHint?.toLowerCase()).toContain(expectedAdviceToken.toLowerCase())
      }

      // 2. G5-01: Bulk CSV import rejects draft-only routes atomically, then imports valid GSC/Bing lines with MANUAL_IMPORT_CSV
      const badCsvRes = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'import_search_csv',
        searchEngine: 'GOOGLE',
        csvText: [
          'query,page_path,impressions,clicks,avg_position,indexing_status',
          'valid home query,/,300,15,5.2,INDEXED',
          'draft route query,/unpublished-draft,100,4,9.0,INDEXED',
        ].join('\n'),
      })
      expect(badCsvRes.status).toBe(422)
      expect(badCsvRes.body.code).toBe('unverified_page_path')

      const goodCsvRes = await postForm(tenantA.tenantId, tenantA.ownerId, {
        action: 'import_search_csv',
        searchEngine: 'BING',
        csvText: [
          'query,page_path,impressions,clicks,avg_position,indexing_status',
          '"warehouse led bay, 200w",/,500,6,8.3,INDEXED',
          'commercial luminaire factory,/en,80,0,,DISCOVERED_NOT_INDEXED',
        ].join('\n'),
      })
      expect(goodCsvRes.status).toBe(303)

      const allQueries = await loadG5SearchWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId } as never)
      const importedLowCtr = allQueries.find((q) => q.queryText === 'warehouse led bay, 200w')
      expect(importedLowCtr).toMatchObject({
        searchEngine: 'BING',
        telemetryProvenance: 'MANUAL_IMPORT_CSV',
        indexingStatus: 'INDEXED',
        impressions: 500,
        clicks: 6,
        avgPositionTenths: 83,
        boundPageId: liveHomePageIdA,
      })
      expect(importedLowCtr?.optimizationHint).toContain('Low CTR')

      const importedDiscovered = allQueries.find((q) => q.queryText === 'commercial luminaire factory')
      expect(importedDiscovered).toMatchObject({
        telemetryProvenance: 'MANUAL_IMPORT_CSV',
        indexingStatus: 'DISCOVERED_NOT_INDEXED',
        avgPositionTenths: null,
        boundPageId: liveHomePageIdA,
      })
      expect(importedDiscovered?.optimizationHint).toContain('DISCOVERED_NOT_INDEXED')

      // 3. SSR check on /analytics/search-performance: Live Page <select>, /editor?pageId= link, page badge, CSV import form
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const html = renderToStaticMarkup(await SearchPerformancePage())
      expect(html).toContain(`<a href="/editor?pageId=${liveHomePageIdA}"`)
      expect(html).toContain('HOME')
      expect(html).toContain('import_search_csv')
      expect(html).toContain('BLOCKED_NOINDEX')
      expect(html).toContain('NOT_FOUND_404')
    })
  })
})
