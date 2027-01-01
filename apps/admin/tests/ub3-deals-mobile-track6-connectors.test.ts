// @vitest-environment happy-dom
// UB-3 Wave 3 lane1 regression & real-flow verification suite:
// D-33 (open deals & reschedule human-readable buyer/company/title/stage/ref instead of ID only)
// D-63 (mobile funnel page 100% internal consistency across banner, stage counts, period & channel filters)
// D-60 (phone quote approval cards display whose quote: buyerName, buyerCompany, buyerEmail & quoteRef)
// D-62 (mobile lists contact companies resolved from company / deal / inquiry.buyer_company without em-dash clobbering)
// D-98 (Track 6 white-label domain PostgreSQL read/write on partner_agency_link + honest DNS/TLS proxy not-connected status)
// D-106 (Track 6 outside connectors: live Open API v1 + HMAC-SHA256 webhook counts + honest not-connected OAuth CRM/ERP & Trigger.dev/n8n guidance)

import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const mocks = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  locale: 'en' as EnabledAdminLocale,
  getDb: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => mocks.session,
  requireSession: async () => {
    if (!mocks.session) throw new Error('NEXT_REDIRECT;/login;')
    return mocks.session
  },
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => mocks.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: mocks.locale, messages: MESSAGES[mocks.locale], namespace }),
}))

import AgencyPage from '@/app/agency/page'
import { GET as listContacts } from '@/app/api/crm/contacts/route'
import { GET as listBaselines } from '@/app/api/crm/deals/edit-baselines/route'
import * as dealsRoute from '@/app/api/crm/deals/route'
import { POST as partnersPost } from '@/app/api/r4/partners/route'
import OpenDealsPage from '@/app/customers/open-deals/page'
import DealReschedulePage from '@/app/customers/reschedule/page'
import { loadFunnelStoredCounts } from '@/app/mobile/analytics/funnel/load-stored-counts'
import { MobileFunnelWorkbench } from '@/app/mobile/analytics/funnel/mobile-funnel-workbench'
import { MobileListsWorkbench } from '@/app/mobile/lists/mobile-lists-workbench'
import PartnersPage from '@/app/partners/page'
import DataExportAndOpenApiPage from '@/app/settings/data-api/page'
import ExtensionsPage from '@/app/settings/extensions/page'
import { AppShell } from '@/components/app-shell'
import { MobileApprovalWorkbench } from '@/components/mobile/mobile-approval-workbench'

const ORIGIN = 'https://admin.ub3-lane1.test'

describe('UB-3 Wave 3 lane1 — D-33, D-63, D-60, D-62, D-98, D-106', () => {
  let tdb: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root

  let tenantId = ''
  let ownerId = ''
  let salesId = ''
  let salesMembershipId = ''
  let dealWithContactId = ''
  let dealWithInquiryOnlyId = ''
  let contactFreeEmailId = ''
  let contactSoloId = ''

  async function adminSql<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, [...params])).rows
    })
  }

  async function mountWithIntl(node: ReactNode, locale: EnabledAdminLocale = 'en') {
    mocks.locale = locale
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await Promise.resolve()
      })
    }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured-ub3-lane1')
    tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)

    tenantId = randomUUID()
    ownerId = randomUUID()
    salesId = randomUUID()
    salesMembershipId = randomUUID()
    const ownerMembershipId = randomUUID()
    const companyId = randomUUID()
    const contactLinkedId = randomUUID()
    contactFreeEmailId = randomUUID()
    contactSoloId = randomUUID()
    const inquiryOnlyId = randomUUID()
    const inquiryFreeEmailId = randomUUID()
    dealWithContactId = 'd3300000-0000-4000-8000-000000000101'
    dealWithInquiryOnlyId = 'd3300000-0000-4000-8000-000000000102'

    // the events below may fall in last month; a new database only has partitions from the current month on
    await tdb.admin.exec("SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date - 15)")
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'ub3-lane1', 'UB3 Lane1 Manufacturing Ltd', '三波一巷制造厂', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1::uuid, 'owner@ub3-lane1.test', 'Owner Lin'),
                ($2::uuid, 'sales@ub3-lane1.test', 'Sales Chen')`,
        [ownerId, salesId],
      )
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
                ($4::uuid, $2::uuid, $5::uuid, 'SALES', 'ACTIVE')`,
        [ownerMembershipId, tenantId, ownerId, salesMembershipId, salesId],
      )

      // D-33 & D-62 fixtures
      await tx.query(
        `INSERT INTO company (id, tenant_id, name, email_domain, country) VALUES ($1::uuid, $2::uuid, 'Nordic Luminaire GmbH', 'nordic-lum.de', 'DE')`,
        [companyId, tenantId],
      )
      await tx.query(
        `INSERT INTO contact (id, tenant_id, company_id, name, email, country, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'Clara Meyer', 'clara@nordic-lum.de', 'DE', $4::uuid),
                ($5::uuid, $2::uuid, NULL, 'Lucas Silva', 'lucas.silva@gmail.com', 'BR', $4::uuid),
                ($6::uuid, $2::uuid, NULL, 'Mei Lin', 'mei@solo-buyer.example', 'SG', $4::uuid)`,
        [contactLinkedId, tenantId, companyId, salesId, contactFreeEmailId, contactSoloId],
      )

      await tx.query(
        `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_company, subject, message, contact_id, assignee_id, created_at, received_at)
         VALUES ($1::uuid, $2::uuid, 'WEB_FORM', 'Henrik Lind', 'henrik@baltic-marine.no', 'Baltic Marine AS', 'IP66 Deck Floodlights 200pcs', 'Need marine floodlight quote', NULL, $3::uuid, now() - interval '2 days', now() - interval '2 days'),
                ($4::uuid, $2::uuid, 'EMAIL', 'Lucas Silva', 'lucas.silva@gmail.com', 'Paulista Solar Ltda', 'Solar street light inquiry', 'Requesting 150W solar lights', $5::uuid, $3::uuid, now() - interval '15 days', now() - interval '15 days')`,
        [inquiryOnlyId, tenantId, salesId, inquiryFreeEmailId, contactFreeEmailId],
      )

      await tx.query(
        `INSERT INTO deal (id, tenant_id, title, stage, amount_minor, currency, next_follow_up_on, contact_id, company_id, inquiry_id, owner_membership_id, created_by, created_at)
         VALUES ($1::uuid, $2::uuid, 'Warehouse Retrofit 500x LED', 'NEGOTIATING', 1250000, 'USD', '2027-01-20'::date, $3::uuid, $4::uuid, NULL, $5::uuid, $6::uuid, now() - interval '1 day'),
                ($7::uuid, $2::uuid, 'Marine Deck Floodlight RFQ', 'QUOTED', 480000, 'EUR', '2027-01-25'::date, NULL, NULL, $8::uuid, $5::uuid, $6::uuid, now() - interval '20 days')`,
        [dealWithContactId, tenantId, contactLinkedId, companyId, salesMembershipId, salesId, dealWithInquiryOnlyId, inquiryOnlyId],
      )

      // D-63 funnel analytics fixtures: 0 pageviews in 7d (but 1 inquiry & 1 deal in 7d!), 2 DIRECT pageviews + 1 DIRECT product view 15 days ago (in 30d)
      const productId = randomUUID()
      await tx.query(`INSERT INTO product (id, tenant_id, name_zh, slug) VALUES ($1::uuid, $2::uuid, '200W Highbay Pro', 'highbay-pro-200w')`, [
        productId,
        tenantId,
      ])
      await tx.query(
        `INSERT INTO analytics_event (tenant_id, event_type, occurred_at, visitor_hash, channel, page_path)
         SELECT $1::uuid, 'PAGE_VIEW', now() - interval '15 days', repeat('b', 64), 'DIRECT', '/'
         FROM generate_series(1, 2)`,
        [tenantId],
      )
      await tx.query(
        `INSERT INTO analytics_event (tenant_id, event_type, occurred_at, visitor_hash, channel, page_path, product_id)
         VALUES ($1::uuid, 'PRODUCT_VIEW', now() - interval '15 days', repeat('b', 64), 'DIRECT', '/products/highbay-pro-200w', $2::uuid)`,
        [tenantId, productId],
      )

      // D-106 outside connectors fixtures: 1 active Open API key + 1 active Webhook endpoint
      await tx.query(
        `INSERT INTO tenant_open_api_key (tenant_id, key_label, key_prefix, key_sha256, scopes)
         VALUES ($1::uuid, 'Trigger.dev Catalog Reader', 'tp_live_ub3a', repeat('c', 64), ARRAY['products:read', 'inquiries:read'])`,
        [tenantId],
      )
      await tx.query(
        `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref, active)
         VALUES ($1::uuid, 'https://hooks.merchant-erp.example/trade', ARRAY['inquiry.created', 'quote.sent'], 'enc:v1:placeholder', true)`,
        [tenantId],
      )
    })

    // Seed sent quote via real member transaction (quoteMachine requires DRAFT -> priced line -> member SENT)
    await db.asTenant({ tenantId, userId: ownerId, actor: 'MEMBER' }, async (tx) => {
      const qRes = await tx.query<{ id: string }>(
        `INSERT INTO quote (tenant_id, kind, inquiry_id, currency, created_by)
         VALUES ($1::uuid, 'QUOTE', $2::uuid, 'EUR', $3::uuid) RETURNING id`,
        [tenantId, inquiryOnlyId, ownerId],
      )
      const qRow = qRes.rows[0]
      if (!qRow) throw new Error('Expected inserted quote row')
      const qId = qRow.id
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'IP66 Marine Deck Floodlight', 200, 'pcs', 2400, 'MANUAL')`,
        [tenantId, qId],
      )
      await tx.query(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $3::uuid,
                valid_until = now() + interval '14 days',
                public_token_hash = decode(repeat('ab', 32), 'hex')
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [tenantId, qId, ownerId],
      )
      await tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, kind, number, revision, currency, total_minor, approved_by, document, content_sha256)
         VALUES ($1::uuid, $2::uuid, 'QUOTE', 'QT', 1, 'EUR', 480000, $3::uuid, '{"lines":1}'::jsonb, decode(repeat('cd', 32), 'hex'))`,
        [tenantId, qId, ownerId],
      )
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured-ub3-lane1')
    mocks.getDb.mockResolvedValue(db)
    mocks.session = { tenantId, userId: ownerId }
    mocks.locale = 'en'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('D-33: /api/crm/deals, /customers/open-deals, and /customers/reschedule display buyer name, company, title, stage, and short ref instead of raw ID only', async () => {
    mocks.session = { tenantId, userId: salesId }

    // 1. GET /api/crm/deals returns joined contact/company/inquiry/quote details
    const getDeals = (dealsRoute as { GET?: (req: Request) => Promise<Response> }).GET
    expect(typeof getDeals).toBe('function')
    if (typeof getDeals !== 'function') throw new Error('Expected GET /api/crm/deals')
    const dealsRes = await getDeals(new Request(`${ORIGIN}/api/crm/deals`))
    expect(dealsRes.status).toBe(200)
    const dealsJson = (await dealsRes.json()) as {
      items: Array<{
        id: string
        shortRef: string
        title: string
        stage: string
        buyerName: string | null
        companyName: string | null
        quoteNumber: string | null
      }>
    }
    const d1 = dealsJson.items.find((d) => d.id === dealWithContactId)
    const d2 = dealsJson.items.find((d) => d.id === dealWithInquiryOnlyId)
    expect(d1).toMatchObject({
      title: 'Warehouse Retrofit 500x LED',
      stage: 'NEGOTIATING',
      buyerName: 'Clara Meyer',
      companyName: 'Nordic Luminaire GmbH',
    })
    expect(d1?.shortRef).toMatch(/^#D3300000$/i)
    expect(d2).toMatchObject({
      title: 'Marine Deck Floodlight RFQ',
      stage: 'QUOTED',
      buyerName: 'Henrik Lind',
      companyName: 'Baltic Marine AS',
      quoteNumber: expect.stringMatching(/^QT-\d{4}-0001$/),
    })

    // 2. /customers/open-deals renders buyer name, company name, stage, quote ref, and short ref
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, ORIGIN)
        if (url.pathname === '/api/crm/deals/edit-baselines') {
          return listBaselines(new Request(url.href))
        }
        throw new Error(`Unexpected fetch: ${url.pathname}`)
      }),
    )

    const openShell = await OpenDealsPage()
    const openTree = await AppShell(openShell.props)
    await mountWithIntl(openTree, 'en')

    const viewBtn = Array.from(host.querySelectorAll('button')).find((b) => /view deals/i.test(b.textContent ?? ''))
    if (!viewBtn) throw new Error('Missing View deals button')
    await act(async () => {
      viewBtn.click()
    })
    for (let i = 0; i < 6; i += 1) await act(async () => Promise.resolve())

    const openText = host.textContent ?? ''
    expect(openText).toContain('Warehouse Retrofit 500x LED')
    expect(openText).toContain('Clara Meyer')
    expect(openText).toContain('Nordic Luminaire GmbH')
    expect(openText).toContain('Negotiating')
    expect(openText).toContain('Marine Deck Floodlight RFQ')
    expect(openText).toContain('Henrik Lind')
    expect(openText).toContain('Baltic Marine AS')
    expect(openText).toContain('Quoted')
    expect(openText).toMatch(/QT-\d{4}-0001/)

    // 3. /customers/reschedule also renders deal title, buyer name, company, and stage instead of raw UUID only
    const reschedShell = await DealReschedulePage()
    const reschedTree = await AppShell(reschedShell.props)
    await mountWithIntl(reschedTree, 'en')

    const loadReschedBtn = host.querySelector<HTMLButtonElement>('[data-action="load-reschedule-deals"]')
    if (!loadReschedBtn) throw new Error('Missing load-reschedule-deals button')
    await act(async () => {
      loadReschedBtn.click()
    })
    for (let i = 0; i < 6; i += 1) await act(async () => Promise.resolve())

    const reschedText = host.textContent ?? ''
    expect(reschedText).toContain('Warehouse Retrofit 500x LED')
    expect(reschedText).toContain('Clara Meyer')
    expect(reschedText).toContain('Nordic Luminaire GmbH')
    expect(reschedText).toContain('Henrik Lind')
    expect(reschedText).toContain('Baltic Marine AS')
  })

  it('D-63: /mobile/analytics/funnel agrees 100% across filtered-empty banner, Stage 1-5 counts, Card 3-5 tables, and period/channel switches', async () => {
    mocks.session = { tenantId, userId: ownerId }
    const stored = await loadFunnelStoredCounts(mocks.session)
    expect(stored).not.toBeNull()

    // Stub 30d client endpoints with non-zero 30d data so we also prove 7d does not leak 30d product/channel rows!
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, ORIGIN)
        if (url.pathname === '/api/analytics/pageviews') return Response.json({ items: stored?.days ?? [] })
        if (url.pathname === '/api/analytics/traffic-sources') return Response.json({ sources: [{ channel: 'DIRECT', views: '2' }] })
        if (url.pathname === '/api/analytics/top-products') {
          return Response.json({ products: [{ productId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', views: '1' }], totalProductViews: '1' })
        }
        throw new Error(`Unexpected funnel fetch: ${url.pathname}`)
      }),
    )

    await mountWithIntl(h(MobileFunnelWorkbench, { locale: 'en', initialPeriod: '7d', stored }), 'en')

    const val = (k: string) => host.querySelector(`[data-funnel-value="${k}"]`)?.textContent?.trim()

    // In 7d: 0 visits, 0 product views, 1 inquiry, 0 quotes, 1 deal.
    // 1) No false "No records match current filters" banner when inquiries=1 & deals=1!
    expect(host.querySelector('[data-funnel-a09]')).toBeNull()
    // 2) Stage 1 Visits ("0") and Card 5 Recorded Window Views ("0") agree 100% (no "0" vs "Unknown" contradiction)
    expect(val('stage-pageviews')).toBe('0')
    expect(val('observed-sum')).toBe('0')
    expect(val('stage-product-views')).toBe('0')
    expect(val('stage-inquiries')).toBe('1')
    expect(val('stage-deals')).toBe('1')
    // 3) Card 3 Traffic Sources & Card 4 Top Products in 7d do NOT contradict Stage 1=0 / Stage 2=0 with 30d rows
    expect(host.querySelector('table[data-funnel-table="traffic-sources"]')).toBeNull()
    expect(host.querySelector('table[data-funnel-table="top-products"]')).toBeNull()

    // Switch to 30d: 2 DIRECT visits, 1 product view, 2 inquiries, 2 deals -> all cards match
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-funnel-period="30d"]')?.click()
    })
    expect(val('stage-pageviews')).toBe('2')
    expect(val('observed-sum')).toBe('2')
    expect(val('stage-product-views')).toBe('1')
    expect(host.querySelector('table[data-funnel-table="traffic-sources"] [data-col="views"]')?.textContent?.trim()).toBe('2')
    expect(host.querySelector('table[data-funnel-table="top-products"] [data-col="views"]')?.textContent?.trim()).toBe('1')

    // Filter to PAID channel (0 views in 30d): Stage 1 & Card 5 drop to 0, Stage 2 drops to 0, unattributed Stage 3 shows Unknown
    const channelSelect = host.querySelector<HTMLSelectElement>('select[data-funnel-channel-select]')
    if (!channelSelect) throw new Error('Missing channel select')
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(channelSelect, 'PAID')
      channelSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(host.querySelector('[data-funnel-a09]')).not.toBeNull()
    expect(val('stage-pageviews')).toBe('0')
    expect(val('observed-sum')).toBe('0')
    expect(val('stage-product-views')).toBe('0')
    expect(val('stage-inquiries')).toBe('Unknown')
  })

  it('D-60: MobileApprovalWorkbench displays whose quote each draft is (buyerName, buyerCompany, buyerEmail, and quoteRef)', async () => {
    const quoteId = '60000000-0000-4000-8000-000000000042'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith('/api/merchant/quotes')) {
          return Response.json({
            quotes: [
              {
                id: quoteId,
                kind: 'QUOTE',
                status: 'DRAFT',
                number: null,
                quoteNumber: 'QT-DRAFT-0042',
                buyerName: 'Elena Rossi',
                buyerCompany: 'Milano Luce S.r.l.',
                buyerEmail: 'elena@milano-luce.example',
                currency: 'EUR',
                totalMinor: '245000',
                incoterm: 'CIF',
                incotermPlace: 'Genoa',
                paymentTerms: '30% T/T deposit',
                leadTime: '14 days',
                validUntilIso: '2027-02-01T00:00:00.000Z',
                lineCount: 3,
              },
            ],
          })
        }
        if (url.endsWith('/api/merchant/facts')) return Response.json({ items: [] })
        if (url.endsWith('/api/releases')) return Response.json({ site: null, releases: [] })
        return Response.json({}, { status: 404 })
      }),
    )

    await mountWithIntl(h(MobileApprovalWorkbench, { locale: 'en', initialTab: 'quotes', autoLoad: true }), 'en')

    const card = host.querySelector(`[data-quote-approval-card="${quoteId}"]`)
    expect(card).not.toBeNull()
    const text = card?.textContent ?? ''
    expect(text).toContain('Elena Rossi')
    expect(text).toContain('Milano Luce S.r.l.')
    expect(text).toContain('elena@milano-luce.example')
    expect(text).toContain('QT-DRAFT-0042')
    expect(text).toContain('EUR 2,450.00')
  })

  it('D-62: /api/crm/contacts and /mobile/lists display real stored company names (including inquiry.buyer_company fallback) and never clobber fallback with em-dash', async () => {
    mocks.session = { tenantId, userId: ownerId }

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, ORIGIN)
        if (url.pathname === '/api/crm/contacts') return listContacts(new Request(url.href))
        if (url.pathname === '/api/crm/deals/due-followups') return Response.json({ items: [] })
        throw new Error(`Unexpected mobile lists fetch: ${url.pathname}`)
      }),
    )

    await mountWithIntl(h(MobileListsWorkbench, { locale: 'en', initialTab: 'contacts', initialThroughOn: '2027-01-15' }), 'en')

    const listText = host.querySelector('[data-contacts-list]')?.textContent ?? ''
    expect(listText).toContain('Clara Meyer')
    expect(listText).toContain('Nordic Luminaire GmbH')
    // Free-email contact resolved from inquiry.buyer_company!
    expect(listText).toContain('Lucas Silva')
    expect(listText).toContain('Paulista Solar Ltda')
    // Solo buyer without any company uses localized fallback ("Company not specified"), not raw "—"
    expect(listText).toContain('Mei Lin')
    expect(listText).toContain('Company not specified')
    expect(listText).not.toContain('— · SG')
  })

  it('D-98 & D-106: Track 6 white-label PostgreSQL read/write + honest DNS proxy not-connected status, and Outside Connectors catalog with live API/webhook counts & governed OSS guidance', async () => {
    mocks.session = { tenantId, userId: ownerId }
    mocks.locale = 'en'

    const postPartnerForm = (fields: Record<string, string>) => {
      const form = new FormData()
      for (const [k, v] of Object.entries(fields)) form.set(k, v)
      return partnersPost(new Request(`${ORIGIN}/api/r4/partners`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    }

    // D-98: authorize_partner with whiteLabelDomain persists to partner_agency_link, and update_white_label updates it
    const authRes = await postPartnerForm({
      action: 'authorize_partner',
      agencyName: 'Baltic Export Partners',
      agencyContactEmail: 'ops@baltic-partners.test',
      accessScope: 'OPERATE_NO_PAYOUT',
      whiteLabelDomain: 'portal.baltic-partners.example',
      revenueSharePct: '12',
    })
    expect(authRes.status).toBe(303)

    const [createdLink] = await adminSql<{ id: string; white_label_domain: string | null }>(
      `SELECT id::text AS id, white_label_domain FROM partner_agency_link WHERE tenant_id = $1::uuid AND agency_contact_email = 'ops@baltic-partners.test'`,
      [tenantId],
    )
    if (!createdLink) throw new Error('Expected created partner agency link')
    expect(createdLink.white_label_domain).toBe('portal.baltic-partners.example')

    // Reject invalid hostname on update_white_label
    const badDomainRes = await postPartnerForm({
      action: 'update_white_label',
      linkId: createdLink.id,
      whiteLabelDomain: 'localhost',
    })
    expect(badDomainRes.status).toBe(400)

    // Valid update_white_label updates PostgreSQL row
    const updateRes = await postPartnerForm({
      action: 'update_white_label',
      linkId: createdLink.id,
      whiteLabelDomain: 'clients.baltic-partners.example',
    })
    expect(updateRes.status).toBe(303)

    const renderAsyncPageHtml = async (el: { props: Parameters<typeof AppShell>[0] }) => {
      const tree = await AppShell(el.props)
      return renderToStaticMarkup(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, tree))
    }

    const partnersHtml = await renderAsyncPageHtml(await PartnersPage({}))
    expect(partnersHtml).toContain('name="whiteLabelDomain"')
    expect(partnersHtml).toContain('clients.baltic-partners.example')
    expect(partnersHtml).toContain('data-white-label-proxy-status="not-connected"')
    expect(partnersHtml).toContain('Not connected')

    const agencyHtml = await renderAsyncPageHtml(await AgencyPage({}))
    expect(agencyHtml).toContain('data-white-label-proxy-status="not-connected"')

    // D-106: Outside connectors rendered honestly across /settings/extensions, /partners, and /settings/data-api
    const extensionsHtml = await renderAsyncPageHtml(await ExtensionsPage())
    expect(extensionsHtml).toContain('data-outside-connectors-section')
    expect(extensionsHtml).toContain('data-connector-status="not-connected"')
    expect(extensionsHtml).toContain('1 active')
    expect(extensionsHtml).toContain('HubSpot')
    expect(extensionsHtml).toContain('Salesforce')
    expect(extensionsHtml).toContain('Trigger.dev')
    expect(extensionsHtml).toContain('n8n')
    expect(extensionsHtml).toContain('Standard Webhooks')
    expect(extensionsHtml).toContain('/settings/data-api')

    expect(partnersHtml).toContain('data-outside-connectors-section')
    const dataApiHtml = await renderAsyncPageHtml(await DataExportAndOpenApiPage())
    expect(dataApiHtml).toContain('data-outside-connectors-section')
    expect(dataApiHtml).toContain('Trigger.dev')
  })
})
