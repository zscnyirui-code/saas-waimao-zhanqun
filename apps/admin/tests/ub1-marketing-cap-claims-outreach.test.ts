// Wave 1 UB-1 Worker 2 regression suite:
// D-100 (cap-held article must not go live on next site publish),
// D-88  (campaign landing page review-first draft + zero unbacked claims),
// D-95  (outreach unsubscribe URL resolves real public origin & fails closed on unresolvable/test hosts),
// D-96  (outreach footer enforces real physical postal address & states contact provenance/consent honestly),
// D-93  (social posts split from article produce clean copy, live-only URLs, /marketing/posts sync & edit/copy controls).
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const mocks = vi.hoisted(() => ({
  session: null as AdminSession | null,
  getDb: vi.fn<() => Promise<Db>>(),
  headersMap: new Map<string, string>(),
}))

vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => mocks.session,
  requireSession: async () => {
    if (!mocks.session) throw new Error('unauthenticated')
    return mocks.session
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(Object.fromEntries(mocks.headersMap.entries())),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { GET as getSocialPostDrafts } from '@/app/api/merchant/social-post-drafts/route'
import { POST as postMarketing } from '@/app/api/r3/marketing/route'
import { POST as postOutreach } from '@/app/api/r3r4/d6-f7/route'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import MarketingCampaignsPage from '@/app/marketing/campaigns/page'
import ContentHubPage from '@/app/marketing/content-hub/page'
import CompliantOutreachPage from '@/app/marketing/outreach/page'
import { toPuckData } from '@/editor/puck-data'
import { buildRecipientCompliantOutreachEmail, evaluateCountryOutreachRule, loadF7CompliantOutreachWorkspace } from '@/server/d6-f7-operations-pg'
import {
  configureStorefrontPublishTarget,
  getDefaultStorefrontPublishBundle,
  resetDefaultStorefrontPublishBundle,
  runPublishRelease,
} from '@/server/editor-publish'
import { buildCampaignLandingPage } from '@/server/marketing-evidence'
import { createHomeDraft, saveDraft } from '@/server/pages'
import { loadF6ContentHubWorkspace, loadF8CampaignsWorkspace } from '@/server/r3-marketing-store'

type Row = Record<string, unknown>
type Fields = Record<string, string | readonly string[]>

const ADMIN_ORIGIN = 'https://admin.exporter-cloud.com'

function makePublishableHome(headline: string, factId: string): PageData {
  return {
    root: { props: { title: headline, description: `${headline} export manufacturing site` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-ub1-home',
          _v: 1,
          headline,
          subheadline: 'Commercial luminaire manufacturing',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-ub1-home',
          _v: 1,
          title: 'Factory Overview',
          items: [{ label: 'Staff', value: { $fact: factId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'form-ub1-home',
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Submit Inquiry',
          consentText: 'We process your contact details solely to reply to your inquiry.',
          successMessage: 'Thank you. Your inquiry has been received.',
        },
      },
    ],
  }
}

describe('UB-1 Wave 1 Lane 2: D-100, D-88, D-95, D-96, D-93 regressions (real PGlite + admin entry)', () => {
  let fixture: TestDb
  let db: Db
  let staticRoot = ''

  async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  async function confirmFact(owner: AdminSession, attributeKey: string, value: unknown): Promise<string> {
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      tenantId: owner.tenantId,
      userId: owner.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      origin: 'OWNER_INPUT',
      value,
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    return (await repos.confirmFactInDb({ tenantId: owner.tenantId, actor: { type: 'USER', id: owner.userId }, factId: draft.id })).confirmed.id
  }

  async function seedTenant(prefix: string) {
    const tenantId = randomUUID()
    const ownerId = randomUUID()
    const siteId = randomUUID()
    const slug = `${prefix}-${tenantId.slice(0, 8)}`
    const hostname = `${slug}.residential-agent.com`

    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1::uuid, $2, 'Apex Architectural Lighting Co., Ltd.', '艾派建筑照明有限公司', 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, slug],
    )
    await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [ownerId, `owner-${slug}@exporter-cloud.com`, 'Owner'])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [tenantId, ownerId])
    await sql(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en', 'zh-CN']::text[])`, [siteId, tenantId])
    await sql(
      `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
       VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`,
      [hostname, tenantId, siteId],
    )

    const owner: AdminSession = { tenantId, userId: ownerId }
    const staffFactId = await confirmFact(owner, 'employee_count', { t: 'number', n: 160 })
    const homePage = makePublishableHome('Apex Architectural Lighting', staffFactId)
    const createdHome = await createHomeDraft(db, owner, siteId, 'en', homePage)
    const savedHome = await saveDraft(db, owner, {
      pageId: createdHome.pageId,
      locale: 'en',
      baseVersion: createdHome.draftVersion,
      data: toPuckData(homePage),
      requiredBlockIds: requiredBlockIdsOf(homePage),
    })
    if (!savedHome.ok) throw new Error(`fixture: failed saving home draft ${JSON.stringify(savedHome)}`)

    return {
      tenantId,
      slug,
      siteId,
      hostname,
      owner,
      staffFactId,
      home: { pageId: createdHome.pageId, draftVersion: savedHome.draftVersion, page: homePage },
    }
  }

  async function callMarketing(
    session: AdminSession,
    fields: Fields,
    headers?: Record<string, string>,
  ): Promise<{ status: number; location: string | null; body: Row | null }> {
    mocks.session = session
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) {
      if (typeof v === 'string') form.append(k, v)
      else for (const item of v) form.append(k, item)
    }
    const res = await postMarketing(
      new Request(`${ADMIN_ORIGIN}/api/r3/marketing`, {
        method: 'POST',
        headers: { origin: ADMIN_ORIGIN, ...headers },
        body: form,
      }),
    )
    const isJson = (res.headers.get('content-type') ?? '').includes('application/json')
    return {
      status: res.status,
      location: res.headers.get('location'),
      body: isJson ? ((await res.json()) as Row) : null,
    }
  }

  async function callOutreach(
    session: AdminSession,
    fields: Fields,
    options?: { url?: string; headers?: Record<string, string> },
  ): Promise<{ status: number; location: string | null; body: Row }> {
    mocks.session = session
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) {
      if (typeof v === 'string') form.append(k, v)
      else for (const item of v) form.append(k, item)
    }
    const reqUrl = options?.url ?? `${ADMIN_ORIGIN}/api/r3r4/d6-f7`
    const reqOrigin = new URL(reqUrl).origin
    const res = await postOutreach(
      new Request(reqUrl, {
        method: 'POST',
        headers: {
          origin: reqOrigin,
          accept: 'application/json',
          ...options?.headers,
        },
        body: form,
      }),
    )
    const isJson = (res.headers.get('content-type') ?? '').includes('application/json')
    return {
      status: res.status,
      location: res.headers.get('location'),
      body: isJson ? ((await res.json()) as Row) : {},
    }
  }

  const renderHtml = async (node: Promise<ReactNode>): Promise<string> => renderToStaticMarkup(createElement('div', null, await node))

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(fixture.appDriver, 'admin')
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'ub1-lane2-static-'))
  }, 180_000)

  beforeEach(() => {
    mocks.getDb.mockReset().mockResolvedValue(db)
    mocks.session = null
    mocks.headersMap.clear()
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('SESSION_SECRET', 'test-ub1-lane2-unsubscribe-hmac-secret-32ch')
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await fixture?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  }, 60_000)

  it('D-100: article held by monthly cap never creates or leaves a public.page row and does NOT go live on subsequent site publish', async () => {
    const ws = await seedTenant('d100')

    // Set monthly cap = 1
    expect((await callMarketing(ws.owner, { action: 'update_content_policy', publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: '1' })).status).toBe(303)

    // Create and publish Article 1 (reaches 1/1 monthly cap)
    await callMarketing(ws.owner, {
      action: 'create_article',
      contentKind: 'APPLICATION_GUIDE',
      title: 'Corridor Recessed Downlight Thermal Clearance Guide',
      summary: 'Covers plenum thermal airflow clearance and driver earth continuity before commissioning.',
      bodyMarkdown: 'Installers should maintain heatsink thermal clearance and segregate control bus pairs in recessed ceilings.',
      factIds: [ws.staffFactId],
    })
    const art1 = (await loadF6ContentHubWorkspace(ws.owner)).articles[0]
    expect(art1).toBeDefined()
    expect(
      (
        await callMarketing(ws.owner, {
          action: 'one_click_publish_article',
          articleId: String(art1?.id),
          factIds: [ws.staffFactId],
        })
      ).status,
    ).toBe(303)

    // Create Article 2 while monthly cap (1/1) is already reached
    await callMarketing(ws.owner, {
      action: 'create_article',
      contentKind: 'SELECTION_GUIDE',
      title: ' Cleanroom Gasket Compression Maintenance Protocol',
      summary: 'Explains cleanroom luminaire gasket inspection intervals and housing washdown checks.',
      bodyMarkdown: 'Facility engineers inspect silicone gasket compression and latch torque during scheduled cleanroom maintenance.',
      factIds: [ws.staffFactId],
    })
    const art2 = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.id !== art1?.id)
    if (!art2) throw new Error('missing art2')

    // Both one_click_publish_article (with inline citations) and review_article_facts must block on monthly_article_cap_reached
    const capOneClick = await callMarketing(ws.owner, {
      action: 'one_click_publish_article',
      articleId: art2.id,
      factIds: [ws.staffFactId],
    })
    expect(capOneClick.status).toBe(409)
    expect(capOneClick.body?.code).toBe('monthly_article_cap_reached')

    const capReview = await callMarketing(ws.owner, {
      action: 'review_article_facts',
      articleId: art2.id,
      factIds: [ws.staffFactId],
    })
    expect(capReview.status).toBe(409)
    expect(capReview.body?.code).toBe('monthly_article_cap_reached')

    // Verify zero public.page row exists for cap-held Article 2
    const leakedPages = await sql<{ id: string }>('SELECT id::text AS id FROM page WHERE tenant_id = $1::uuid AND route = $2', [
      ws.tenantId,
      `/resources/${art2.slug}`,
    ])
    expect(leakedPages).toHaveLength(0)

    // Now merchant triggers a normal site publish from Site Editor on HOME
    mocks.session = ws.owner
    const homeRow = (await sql<{ draft_version: number }>('SELECT draft_version FROM page WHERE id = $1::uuid', [ws.home.pageId]))[0]
    const pubRes = await runPublishRelease(toPuckData(ws.home.page), 'en', {
      hasExplicitTarget: true,
      target: { siteId: ws.siteId, pageId: ws.home.pageId, expectedDraftVersion: Number(homeRow?.draft_version ?? ws.home.draftVersion) },
    })
    expect(pubRes.ok).toBe(true)
    if (!pubRes.ok) throw new Error('expected home publish to succeed')

    // Cap-held Article 2 MUST NOT be in the live SiteSpec pages or compiled static files!
    const specRow = (
      await sql<{ routes: string[] }>(
        `SELECT array_agg(p.entry ->> 'route') AS routes
           FROM site_release r
           JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
          CROSS JOIN LATERAL jsonb_array_elements(v.spec -> 'pages') AS p(entry)
          WHERE r.id = $1::uuid`,
        [pubRes.releaseId],
      )
    )[0]
    expect(specRow?.routes ?? []).toContain(`/resources/${String(art1?.slug)}`)
    expect(specRow?.routes ?? []).not.toContain(`/resources/${art2.slug}`)

    const leakedHtml = await getDefaultStorefrontPublishBundle()?.storage.getObject({
      tenantId: ws.tenantId,
      path: `releases/${ws.tenantId}/${pubRes.releaseId}/resources/${art2.slug}/index.html`,
    })
    expect(leakedHtml).toBeNull()
  })

  it('D-88: campaign creation saves as DRAFT for review first, templates contain zero unconfirmed capabilities, and unbacked claims block live publish', async () => {
    const ws = await seedTenant('d88')
    mocks.session = ws.owner

    // 1. Generated templates contain zero unbacked OEM / certification / discount / lead-time claims
    for (const templateKey of ['PRODUCT_LAUNCH', 'TRADE_SHOW_BOOTH', 'SEASONAL_PROMO'] as const) {
      const page = buildCampaignLandingPage({
        templateKey,
        headline: 'Autumn Commercial Lighting Showcase',
        campaignName: 'Autumn Showcase',
        offerCta: 'Request Project Quotation',
        startDate: '2027-09-01',
        endDate: '2027-09-30',
        tenantName: 'Apex Architectural Lighting Co., Ltd.',
      })
      const serialized = JSON.stringify(page)
      expect(serialized).not.toMatch(/\bOEM\b|\bODM\b|ISO\s*\d+|\bCE\b|\bUL\b|\d+%\s*off|lead\s*time/i)
      expect(serialized).toContain('2027-09-01')
      expect(serialized).toContain('Apex Architectural Lighting Co., Ltd.')
    }

    // 2. /marketing/campaigns UI form does NOT force hidden autoCreateLanding="true" — creating a campaign saves as DRAFT for review
    const formHtml = await renderHtml(MarketingCampaignsPage())
    expect(formHtml).not.toMatch(/name="autoCreateLanding"\s+value="true"/)

    const createdDraft = await callMarketing(ws.owner, {
      action: 'create_campaign',
      campaignName: 'Frankfurt Booth & Linear Series',
      channel: 'LINKEDIN_ADS',
      campaignType: 'NEW_PRODUCT',
      objective: 'RFQ_LEAD_GEN',
      targetInquiries: '20',
      budgetUsd: '1500',
      startDate: '2027-10-01',
      endDate: '2027-10-20',
      headline: 'ISO 9001 Certified 25% Discount & 48-hour dispatch',
      offerCta: 'Claim 25% Promo & Free Sample',
      utmSource: 'linkedin',
      utmMedium: 'cpc',
      utmCampaign: 'frankfurt-oct',
    })
    expect(createdDraft.status).toBe(303)

    const campsAfterCreate = await loadF8CampaignsWorkspace(ws.owner)
    const camp = campsAfterCreate[0]
    if (!camp) throw new Error('missing created campaign')
    expect(camp.status).toBe('DRAFT')
    expect(camp.landingInLiveRelease).toBe(false)
    expect(await sql(`SELECT id FROM site_release WHERE tenant_id = $1::uuid AND status = 'LIVE'`, [ws.tenantId])).toHaveLength(0)

    // 3. Attempting to publish/activate (or autoCreateLanding=true) with unconfirmed claims is blocked with 409 unsupported_claims
    const blockedPub = await callMarketing(ws.owner, {
      action: 'publish_and_activate_campaign',
      campaignId: camp.id,
    })
    expect(blockedPub.status).toBe(409)
    expect(blockedPub.body?.code).toBe('unsupported_claims')
    expect(String((blockedPub.body?.claims as string[] | undefined)?.join(' '))).toMatch(/ISO 9001|25%|48-hour/i)
    expect(await sql(`SELECT id FROM site_release WHERE tenant_id = $1::uuid AND status = 'LIVE'`, [ws.tenantId])).toHaveLength(0)

    const blockedAuto = await callMarketing(ws.owner, {
      action: 'create_campaign',
      campaignName: 'Unbacked Auto Launch',
      channel: 'GOOGLE_ADS',
      campaignType: 'PROMOTION',
      objective: 'RFQ_LEAD_GEN',
      startDate: '2027-11-01',
      endDate: '2027-11-15',
      headline: 'UL Certified 30% Off Guaranteed 7-Day Delivery',
      utmCampaign: 'unbacked-auto',
      autoCreateLanding: 'true',
    })
    expect(blockedAuto.status).toBe(409)
    expect(blockedAuto.body?.code).toBe('unsupported_claims')

    // 4. Publish initial site HOME release (draft campaign stays off live site), revise DRAFT copy to factual wording, then Publish Landing Page & Activate succeeds!
    mocks.session = ws.owner
    const homePublish = await runPublishRelease(toPuckData(ws.home.page), 'en', {
      hasExplicitTarget: true,
      target: { siteId: ws.siteId, pageId: ws.home.pageId, expectedDraftVersion: ws.home.draftVersion },
    })
    expect(homePublish.ok).toBe(true)
    expect((await loadF8CampaignsWorkspace(ws.owner)).find((c) => c.id === camp.id)?.landingInLiveRelease).toBe(false)

    const revised = await callMarketing(ws.owner, {
      action: 'update_campaign_draft',
      campaignId: camp.id,
      headline: 'Linear Luminaire Project Inquiry Desk',
      offerCta: 'Request Specification & Quotation',
    })
    expect(revised.status).toBe(303)

    const activated = await callMarketing(ws.owner, {
      action: 'publish_and_activate_campaign',
      campaignId: camp.id,
    })
    expect(activated.status).toBe(303)

    const afterActivate = (await loadF8CampaignsWorkspace(ws.owner)).find((c) => c.id === camp.id)
    expect(afterActivate?.status).toBe('ACTIVE')
    expect(afterActivate?.landingInLiveRelease).toBe(true)
  })

  it('D-95: outreach resolves real public unsubscribe origin from headers/env and fails closed on unresolvable localhost or test hosts', async () => {
    const ws = await seedTenant('d95')
    await confirmFact(ws.owner, 'registered_address', {
      t: 'text',
      text: 'Europa-Allee 68, 60327 Frankfurt am Main',
    })

    await callOutreach(ws.owner, {
      action: 'import_declared_contacts',
      declaredSource: 'OWN_TRADE_SHOW_LIST',
      sourceStatement: '2026 LightFair Las Vegas booth business card exchange',
      explicitOptIn: 'false',
      contactsText: 'logan@pacific-controls.example, Logan Reed, Pacific Controls LLC, US',
    })

    const seqRes = await callOutreach(ws.owner, {
      action: 'create_sequence',
      sequenceName: 'LightFair Post-Show Introduction',
      audienceSource: 'TRADE_SHOW_OPTIN',
      dailySendCap: '20',
      warmupStage: '1',
      firstMessageDraft: 'Hello Logan, thank you for visiting our LightFair booth in Las Vegas. Sharing our linear luminaire catalog.',
    })
    const seqId = String(seqRes.body.sequenceId)
    await callOutreach(ws.owner, {
      action: 'approve_sequence_first_message',
      sequenceId: seqId,
      confirmFirstMessageApproved: 'true',
    })

    // 1. Without any configured origin or request headers, workspace preview NEVER fabricates admin.neutral-host.test
    const wsNoOrigin = await loadF7CompliantOutreachWorkspace(ws.owner)
    expect(wsNoOrigin.sequences[0]?.firstEmailPreviewWithFooter ?? '').not.toContain('.test')

    // 2. Unresolvable request host (http://localhost:3000, .invalid, or .test in production) fails closed with 0 emails dispatched
    vi.stubEnv('RESEND_API_KEY', 're_test_key_d95')
    const sentEmails: { to: string[]; text: string; headers: Record<string, string> }[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (urlStr === 'https://api.resend.com/emails') {
        sentEmails.push(JSON.parse(String(init?.body ?? '{}')) as { to: string[]; text: string; headers: Record<string, string> })
        return new Response(JSON.stringify({ id: `re_${sentEmails.length}` }), { status: 200 })
      }
      throw new Error(`unexpected fetch: ${urlStr}`)
    })

    const localhostDispatch = await callOutreach(
      ws.owner,
      { action: 'toggle_sequence', sequenceId: seqId, status: 'ACTIVE' },
      { url: 'http://localhost:3000/api/r3r4/d6-f7' },
    )
    expect(localhostDispatch.status).toBe(422)
    expect(localhostDispatch.body.code).toBe('unsubscribe_public_origin_unconfigured')
    expect(sentEmails).toHaveLength(0)

    vi.stubEnv('APP_PROFILE', 'production')
    const prodTestHostDispatch = await callOutreach(
      ws.owner,
      { action: 'toggle_sequence', sequenceId: seqId, status: 'ACTIVE' },
      { url: 'https://admin.example.test/api/r3r4/d6-f7' },
    )
    expect(prodTestHostDispatch.status).toBe(422)
    expect(prodTestHostDispatch.body.code).toBe('unsubscribe_public_origin_unconfigured')
    expect(sentEmails).toHaveLength(0)

    // 3. With real x-forwarded-proto + x-forwarded-host or PUBLIC_ADMIN_ORIGIN behind internal 127.0.0.1 container URL,
    // both SSR preview and Resend dispatch use https://ops.apex-lighting.com/api/public/unsubscribe/u1...
    mocks.headersMap.set('x-forwarded-proto', 'https')
    mocks.headersMap.set('x-forwarded-host', 'ops.apex-lighting.com')
    mocks.session = ws.owner
    const previewHtml = await renderHtml(CompliantOutreachPage({ searchParams: Promise.resolve({}) }))
    expect(previewHtml).toContain('https://ops.apex-lighting.com/api/public/unsubscribe/u1.')
    expect(previewHtml).not.toContain('.test/api/public/unsubscribe')

    vi.stubEnv('PUBLIC_ADMIN_ORIGIN', 'https://ops.apex-lighting.com')
    const realDispatch = await callOutreach(
      ws.owner,
      { action: 'toggle_sequence', sequenceId: seqId, status: 'ACTIVE' },
      { url: 'http://127.0.0.1:3000/api/r3r4/d6-f7' },
    )
    expect(realDispatch.status).toBe(200)
    expect(sentEmails).toHaveLength(1)
    expect(sentEmails[0]?.text).toContain('https://ops.apex-lighting.com/api/public/unsubscribe/u1.')
    expect(sentEmails[0]?.text).not.toContain('127.0.0.1')
    expect(sentEmails[0]?.text).not.toContain('.test')
  })

  it('D-96: outreach footer enforces real physical postal address (including i18n facts & rejecting placeholders) and states contact provenance honestly without false opt-in claims', async () => {
    const ws = await seedTenant('d96')

    // Import 1 US trade-show card contact WITHOUT prior opt-in, and 1 DE contact WITHOUT prior opt-in
    const imported = await callOutreach(ws.owner, {
      action: 'import_declared_contacts',
      declaredSource: 'OWN_TRADE_SHOW_LIST',
      sourceStatement: '2026 LightFair Las Vegas booth business card exchange',
      explicitOptIn: 'false',
      contactsText: [
        'logan@pacific-controls.example, Logan Reed, Pacific Controls LLC, US',
        'greta@berlin-licht.example, Greta Klein, Berlin Licht GmbH, DE',
      ].join('\n'),
    })
    expect(imported.status).toBe(200)

    // 1. DE without opt-in is blocked AND its statutory text NEVER falsely claims "Sent solely on recorded prior opt-in provenance"
    const deVerdict = evaluateCountryOutreachRule('DE', false, true)
    expect(deVerdict.canSend).toBe(false)
    expect(deVerdict.requiredDeclaration).not.toMatch(/Sent solely on recorded prior opt-in|Sent based on recorded prior opt-in/i)

    const seqRes = await callOutreach(ws.owner, {
      action: 'create_sequence',
      sequenceName: 'LightFair Follow-Up',
      audienceSource: 'TRADE_SHOW_OPTIN',
      dailySendCap: '20',
      warmupStage: '1',
      firstMessageDraft: 'Hello Logan, sharing our linear luminaire specification sheet following LightFair.',
    })
    const seqId = String(seqRes.body.sequenceId)
    await callOutreach(ws.owner, {
      action: 'approve_sequence_first_message',
      sequenceId: seqId,
      confirmFirstMessageApproved: 'true',
    })

    // 2. Placeholder or bare country code in company_profile.registered_address ('N/A' or 'DE') is rejected as missing real postal address
    await sql(
      `INSERT INTO company_profile (tenant_id, legal_names, registered_address)
       VALUES ($1::uuid, '{}'::jsonb, 'N/A')
       ON CONFLICT (tenant_id) DO UPDATE SET registered_address = EXCLUDED.registered_address`,
      [ws.tenantId],
    )
    vi.stubEnv('RESEND_API_KEY', 're_test_key_d96')
    const sentEmails: { to: string[]; text: string; headers: Record<string, string> }[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (urlStr === 'https://api.resend.com/emails') {
        sentEmails.push(JSON.parse(String(init?.body ?? '{}')) as { to: string[]; text: string; headers: Record<string, string> })
        return new Response(JSON.stringify({ id: `re_${sentEmails.length}` }), { status: 200 })
      }
      throw new Error(`unexpected fetch: ${urlStr}`)
    })

    const placeholderAddrAct = await callOutreach(ws.owner, {
      action: 'toggle_sequence',
      sequenceId: seqId,
      status: 'ACTIVE',
    })
    expect(placeholderAddrAct.status).toBe(422)
    expect(placeholderAddrAct.body.code).toBe('sender_postal_address_required')
    expect(sentEmails).toHaveLength(0)

    expect(
      buildRecipientCompliantOutreachEmail({
        recipientCountryCode: 'US',
        hasExplicitOptIn: false,
        tenantLegalName: 'Apex Architectural Lighting Co., Ltd.',
        tenantAddressOrCountry: 'DE',
        unsubscribeUrl: `${ADMIN_ORIGIN}/api/public/unsubscribe/u1.a.b`,
        draftText: 'Hello there',
      }).canSend,
    ).toBe(false)

    // 3. Save real physical street address in invoice_profile.registered_address -> resolves real postal address and states honest provenance without claiming prior opt-in
    await sql(
      `INSERT INTO invoice_profile (tenant_id, legal_name, tax_id, registered_address, billing_email)
       VALUES ($1::uuid, 'Apex Architectural Lighting Co., Ltd.', 'DE298471029', 'Europa-Allee 68, 60327 Frankfurt am Main', 'billing@exporter-cloud.com')`,
      [ws.tenantId],
    )

    mocks.headersMap.set('x-forwarded-proto', 'https')
    mocks.headersMap.set('x-forwarded-host', 'ops.apex-lighting.com')
    mocks.session = ws.owner
    const previewHtml = await renderHtml(CompliantOutreachPage({ searchParams: Promise.resolve({}) }))
    expect(previewHtml).toContain('Europa-Allee 68, 60327 Frankfurt am Main (DE)')
    expect(previewHtml).not.toMatch(/Sent solely on recorded prior opt-in|Sent based on recorded prior opt-in/i)

    // Confirmed COMPANY fact (including structured non-text FactValue such as list) also resolves and takes priority
    await confirmFact(ws.owner, 'registered_address', {
      t: 'list',
      items: ['Europa-Allee 68', '60327 Frankfurt am Main'],
    })

    const realDispatch = await callOutreach(ws.owner, {
      action: 'toggle_sequence',
      sequenceId: seqId,
      status: 'ACTIVE',
    })
    expect(realDispatch.status).toBe(200)
    expect(sentEmails).toHaveLength(1)
    const sent = sentEmails[0]
    expect(sent?.to).toEqual(['logan@pacific-controls.example'])
    expect(sent?.text).toContain('Physical Postal Address: Europa-Allee 68, 60327 Frankfurt am Main (DE)')
    expect(sent?.text).toContain('2026 LightFair Las Vegas booth business card exchange')
    expect(sent?.text).not.toMatch(/Sent solely on recorded prior opt-in|Sent based on recorded prior opt-in/i)
  })

  it('D-93: splitting an article into social posts skips heading noise & summary duplication, omits dead 404 URLs until published, syncs into /marketing/posts drafts, and supports inline edit/copy', async () => {
    const ws = await seedTenant('d93')

    // 1. Summary-only article (bodyMarkdown omitted -> defaults to summary) must NOT repeat summary twice in LinkedIn draft
    await callMarketing(ws.owner, {
      action: 'create_article',
      contentKind: 'FACTORY_NEWS',
      title: 'Powder Coating Line Commissioning Log',
      summary: 'Explains pretreatment rinse stages and cure temperature logging for extruded aluminum profiles.',
      factIds: [ws.staffFactId],
    })
    const summaryOnlyArt = (await loadF6ContentHubWorkspace(ws.owner)).articles[0]
    if (!summaryOnlyArt) throw new Error('missing summaryOnlyArt')
    expect((await callMarketing(ws.owner, { action: 'repurpose_article_to_posts', articleId: summaryOnlyArt.id })).status).toBe(303)
    const summaryOnlyLinkedin =
      (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.id === summaryOnlyArt.id)?.socialPosts.find((p) => p.platform === 'LINKEDIN')
        ?.postCopy ?? ''
    expect(summaryOnlyLinkedin.split('Explains pretreatment rinse stages').length - 1).toBe(1)

    // 2. Create DRAFT article with Markdown heading, inline code, and image
    await callMarketing(ws.owner, {
      action: 'create_article',
      contentKind: 'APPLICATION_GUIDE',
      title: 'Emergency Driver Isolation & Bus Wiring Guide',
      summary: 'Field commissioning steps for emergency lighting drivers and low-voltage dimming buses.',
      bodyMarkdown: [
        '## Installation Overview',
        '![Wiring diagram](https://cdn.exporter-cloud.com/wiring.png)',
        '- Segregate `DALI-2` control pairs from switched mains conductors in ceiling trays.',
        '- Test emergency battery changeover duration before signing handover records.',
      ].join('\n'),
      factIds: [ws.staffFactId],
    })
    const draftArt = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.id !== summaryOnlyArt.id)
    if (!draftArt) throw new Error('missing draftArt')

    expect((await callMarketing(ws.owner, { action: 'repurpose_article_to_posts', articleId: draftArt.id })).status).toBe(303)

    const hubDraft = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.id === draftArt.id)
    const linkedinDraft = hubDraft?.socialPosts.find((p) => p.platform === 'LINKEDIN')?.postCopy ?? ''
    const xDraft = hubDraft?.socialPosts.find((p) => p.platform === 'X')?.postCopy ?? ''

    // Heading "## Installation Overview" must NOT become the Key Takeaway, no raw backticks or `!Wiring diagram`, and NO dead 404 /resources/<slug> URL while DRAFT!
    expect(linkedinDraft).not.toContain('Key Takeaway: Installation Overview')
    expect(linkedinDraft).toContain('Segregate DALI-2 control pairs from switched mains conductors in ceiling trays.')
    expect(linkedinDraft).not.toContain('`')
    expect(linkedinDraft).not.toContain('!Wiring')
    expect(linkedinDraft).not.toContain(`/resources/${draftArt.slug}`)
    expect(xDraft.length).toBeLessThanOrEqual(280)
    expect(xDraft).not.toContain(`/resources/${draftArt.slug}`)

    // Synced into /marketing/posts (`social_post_draft` via GET /api/merchant/social-post-drafts)
    mocks.session = ws.owner
    const postDraftsRes1 = await (await getSocialPostDrafts()).json()
    expect(postDraftsRes1.counts.DRAFT).toBe(6)

    // ContentHubPage renders actionable edit + copy + /marketing/posts handoff link
    const hubHtml = await renderHtml(ContentHubPage())
    expect(hubHtml).toContain('href="/marketing/posts"')
    expect(hubHtml).toContain('update_article_social_post')

    // 3. When the article is published live, split social posts automatically gain the live working storefront URL (both in Content Hub and /marketing/posts)
    expect(
      (
        await callMarketing(ws.owner, {
          action: 'one_click_publish_article',
          articleId: draftArt.id,
          factIds: [ws.staffFactId],
        })
      ).status,
    ).toBe(303)

    const hubPublished = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.id === draftArt.id)
    const expectedLiveBase = `https://${ws.hostname}/resources/${draftArt.slug}`
    for (const sp of hubPublished?.socialPosts ?? []) {
      expect(sp.postCopy).toContain(`${expectedLiveBase}?utm_source=${sp.platform.toLowerCase()}`)
    }
    const postDraftsRes2 = await (await getSocialPostDrafts()).json()
    expect(postDraftsRes2.counts.DRAFT).toBe(6)
    const upgradedDrafts = (postDraftsRes2.drafts as { platform: string; body: string }[]).filter((d) => d.body.includes(draftArt.slug))
    expect(upgradedDrafts).toHaveLength(3)

    // 4. Inline edit on Content Hub updates both content_article_social_post and social_post_draft
    const customLinkedin = `Custom LinkedIn engineer note for ${expectedLiveBase}?utm_source=linkedin&utm_medium=social&utm_campaign=content-hub`
    expect(
      (
        await callMarketing(ws.owner, {
          action: 'update_article_social_post',
          articleId: draftArt.id,
          slot: 'linkedin',
          postCopy: customLinkedin,
        })
      ).status,
    ).toBe(303)
    const hubEdited = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.id === draftArt.id)
    expect(hubEdited?.socialPosts.find((p) => p.platform === 'LINKEDIN')?.postCopy).toBe(customLinkedin)
    const postDraftsRes3 = await (await getSocialPostDrafts()).json()
    expect((postDraftsRes3.drafts as { platform: string; body: string }[]).some((d) => d.platform === 'LINKEDIN' && d.body === customLinkedin)).toBe(true)
  })
})
