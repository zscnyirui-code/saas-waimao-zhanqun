// Track 4 (F6-01..06 & F8-01..03) 全链路升级独立验收：真实 PGlite 全部迁移（含 1172）+ 真实 runPublishRelease 发布。
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))

import { GET, POST } from '@/app/api/r3/marketing/route'
import { configureStorefrontPublishTarget, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { loadF6ContentHubWorkspace, loadF8CampaignsWorkspace } from '@/server/r3-marketing-store'

type Row = Record<string, unknown>
type Fields = Record<string, string | readonly string[]>

const ORIGIN = 'https://admin.neutral-host.test'

interface TenantFixture {
  readonly tenantId: string
  readonly siteId: string
  readonly hostname: string
  readonly owner: AdminSession
  readonly staffFactId: string
  readonly warrantyFactId: string
}

describe('Track 4 F6 (F6-01..06) & F8 (F8-01..03) 真实数据库与站点发布升级验收', () => {
  let fixture: TestDb
  let db: Db
  let staticRoot = ''

  async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  async function confirmedFact(owner: AdminSession, attributeKey: string, value: unknown): Promise<string> {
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

  async function seedTenant(prefix: string, packCode: 'lighting' | 'small_appliance' = 'lighting'): Promise<TenantFixture> {
    const tenantId = randomUUID()
    const ownerId = randomUUID()
    const siteId = randomUUID()
    const slug = `${prefix}-${tenantId.slice(0, 8)}`
    const hostname = `${slug}.sites.neutral-host.test`

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, 'Track4 Upgrade Mfg Ltd', '内容与活动升级制造有限公司', 'MY', $3, '1.0', 'ACTIVE')`,
        [tenantId, slug, packCode],
      )
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [ownerId, `owner-${slug}@example.test`, 'Owner'])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [tenantId, ownerId])
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en', 'zh-CN']::text[])`, [
        siteId,
        tenantId,
      ])
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`,
        [hostname, tenantId, siteId],
      )
    })

    const owner: AdminSession = { tenantId, userId: ownerId }
    const staffFactId = await confirmedFact(owner, 'employee_count', { t: 'number', n: 220 })
    const warrantyFactId = await confirmedFact(owner, 'warranty_months', { t: 'number', n: 36, unit: 'months' })
    return { tenantId, siteId, hostname, owner, staffFactId, warrantyFactId }
  }

  async function post(session: AdminSession, fields: Fields): Promise<{ status: number; body: Record<string, unknown> | null }> {
    sessionRef.current = session
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) {
      if (typeof v === 'string') form.append(k, v)
      else for (const item of v) form.append(k, item)
    }
    const res = await POST(new Request(`${ORIGIN}/api/r3/marketing`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    const isJson = (res.headers.get('content-type') ?? '').includes('application/json')
    return { status: res.status, body: isJson ? ((await res.json()) as Record<string, unknown>) : null }
  }

  async function getApi(session: AdminSession): Promise<Record<string, unknown>> {
    sessionRef.current = session
    const res = await GET()
    expect(res.status).toBe(200)
    return (await res.json()) as Record<string, unknown>
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(fixture.appDriver, 'admin')
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'track4-f6f8-upgrade-'))
  }, 180_000)

  beforeEach(() => {
    getDbMock.mockReset().mockResolvedValue(db)
    sessionRef.current = null
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
  })

  afterEach(() => {
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await fixture?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  }, 60_000)

  it('F6-01: supports all 5 canonical spec article types and keeps initial save as unverified DRAFT', async () => {
    const ws = await seedTenant('f601')
    const canonicalKinds = ['APPLICATION_GUIDE', 'SELECTION_GUIDE', 'CERTIFICATION_GUIDE', 'FACTORY_NEWS', 'TRADE_SHOW_PREVIEW'] as const
    for (const kind of canonicalKinds) {
      const res = await post(ws.owner, {
        action: 'create_article',
        contentKind: kind,
        title: `Canonical ${kind} Title`,
        summary: `Detailed B2B buyer guidance covering ${kind.toLowerCase()} workflows.`,
      })
      expect(res.status).toBe(303)
    }

    const hub = await loadF6ContentHubWorkspace(ws.owner)
    expect(hub.articles.map((a) => a.contentKind).sort()).toEqual([...canonicalKinds].sort())
    for (const art of hub.articles) {
      expect(art.status).toBe('DRAFT')
      expect(art.factVerified).toBe(false)
      expect(art.publishedAt).toBeNull()
    }
  })

  it('F6-02: backs articles with merchant facts + platform Industry KB citations with exact sources, while blocking fake merchant certification ownership', async () => {
    const [ws, other] = [await seedTenant('f602-a', 'lighting'), await seedTenant('f602-b', 'small_appliance')]

    const hubA = await loadF6ContentHubWorkspace(ws.owner)
    const hubB = await loadF6ContentHubWorkspace(other.owner)
    expect(hubA.kbCatalog.map((k) => k.id)).toContain('kb-en-12464-1')
    expect(hubB.kbCatalog.map((k) => k.id)).toContain('kb-iec-60335-1')
    expect(hubB.kbCatalog.map((k) => k.id)).not.toContain('kb-en-12464-1')

    // 1. Valid certification/application guide citing Industry KB + merchant warranty fact
    expect(
      (
        await post(ws.owner, {
          action: 'create_article',
          contentKind: 'CERTIFICATION_GUIDE',
          title: 'EN 12464-1 Office Glare Planning & Luminaire Selection',
          summary: 'Explains EN 12464-1 indoor office illuminance criteria alongside 36 months warranty terms.',
          bodyMarkdown: '## Workplace Glare Planning\nFollow EN 12464-1 glare planning for office desks, paired with our 36 months warranty support.',
        })
      ).status,
    ).toBe(303)

    const artId = (await loadF6ContentHubWorkspace(ws.owner)).articles[0]?.id ?? ''
    expect(artId).not.toBe('')

    // Review with KB citation + confirmed merchant fact -> succeeds and builds page with exact source citation
    const revOk = await post(ws.owner, {
      action: 'review_article_facts',
      articleId: artId,
      factIds: [ws.warrantyFactId],
      kbEntryIds: ['kb-en-12464-1'],
    })
    expect(revOk.status).toBe(303)

    const afterHub = await loadF6ContentHubWorkspace(ws.owner)
    const verifiedArt = afterHub.articles.find((a) => a.id === artId)
    expect(verifiedArt?.factVerified).toBe(true)
    expect(verifiedArt?.citedFacts).toHaveLength(1)
    expect(verifiedArt?.citedKbEntries).toHaveLength(1)
    expect(verifiedArt?.citedKbEntries[0]?.citationLine).toContain('出处: CEN (European Committee for Standardization) · EN 12464-1')

    // Page draft_data contains exact KB source citation line
    const pageRows = await sql<{ draft_data: unknown }>('SELECT draft_data FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid', [
      ws.tenantId,
      verifiedArt?.sitePageId,
    ])
    expect(JSON.stringify(pageRows[0]?.draft_data)).toContain('出处: CEN (European Committee for Standardization) · EN 12464-1')

    // RLS: Tenant B sees zero KB citations from Tenant A
    const apiB = await getApi(other.owner)
    expect(apiB.articleKbCitations).toEqual([])

    // 2. False merchant certification ownership ("Our factory is CE certified") cannot be smuggled via platform KB entry kb-ce-lvd-2014-35-eu
    await post(ws.owner, {
      action: 'create_article',
      contentKind: 'CERTIFICATION_GUIDE',
      title: 'Fake Factory Certificate Claim',
      summary: 'Our factory is CE certified and holds ISO 9001.',
      bodyMarkdown: 'Our factory is CE certified for export markets.',
    })
    const fakeArt = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.title === 'Fake Factory Certificate Claim')
    const fakeRev = await post(ws.owner, {
      action: 'review_article_facts',
      articleId: String(fakeArt?.id),
      kbEntryIds: ['kb-ce-lvd-2014-35-eu'],
    })
    expect(fakeRev.status).toBe(409)
    expect(fakeRev.body?.code).toBe('unsupported_claims')
  })

  it('F6-03 & F6-04: defaults to ONE_CLICK_CONFIRM + monthlyCap=4, publishes live in one click, enforces monthly cap, and blocks cross-site keyword-swapped clones', async () => {
    const [tenantA, tenantB] = [await seedTenant('f603-a'), await seedTenant('f603-b')]

    const initialHub = await loadF6ContentHubWorkspace(tenantA.owner)
    expect(initialHub.policy).toMatchObject({
      publishMode: 'ONE_CLICK_CONFIRM',
      monthlyCap: 4,
      standingGrantActive: false,
    })

    // Set monthlyCap = 2 on Tenant A to verify cap enforcement
    expect((await post(tenantA.owner, { action: 'update_content_policy', publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: '2' })).status).toBe(303)

    // Tenant A creates and 1-click publishes Article #1 (with inline KB citation)
    await post(tenantA.owner, {
      action: 'create_article',
      contentKind: 'APPLICATION_GUIDE',
      title: 'Commercial Corridor Architectural Luminaire Thermal & Wiring Architecture',
      summary:
        'Comprehensive architectural luminaire installation manual covering recessed ceiling thermal dissipation clearances, DALI dimming bus polarity, and emergency driver isolation.',
      bodyMarkdown:
        'Architectural lighting contractors installing recessed corridor luminaires should maintain plenum thermal airflow clearance around aluminum heatsinks, segregate control bus twisted pairs, and verify driver earth continuity prior to commissioning.',
    })
    const artA1 = (await loadF6ContentHubWorkspace(tenantA.owner)).articles[0]
    const pub1 = await post(tenantA.owner, {
      action: 'one_click_publish_article',
      articleId: String(artA1?.id),
      kbEntryIds: ['kb-iec-60598-1'],
    })
    expect(pub1.status).toBe(303)

    const rowA1 = (
      await sql<{ status: string; published_release_id: string | null }>('SELECT status, published_release_id FROM content_hub_article WHERE id = $1::uuid', [
        artA1?.id,
      ])
    )[0]
    expect(rowA1?.status).toBe('PUBLISHED')
    expect(rowA1?.published_release_id).toBeTruthy()

    // F6-04: Tenant B attempts to review/publish a keyword-swapped batch clone (swapping model numbers & minor words) -> 409 cross_site_uniqueness_failed
    await post(tenantB.owner, {
      action: 'create_article',
      contentKind: 'APPLICATION_GUIDE',
      title: 'Commercial Corridor Architectural Luminaire Thermal & Wiring Architecture DL-900',
      summary:
        'Comprehensive architectural luminaire installation manual covering recessed ceiling thermal dissipation clearances, DALI dimming bus polarity, and emergency driver isolation for DL-900.',
      bodyMarkdown:
        'Architectural lighting contractors installing recessed corridor luminaires DL-900 should maintain plenum thermal airflow clearance around aluminum heatsinks, segregate control bus twisted pairs, and verify driver earth continuity prior to commissioning.',
    })
    const cloneB = (await loadF6ContentHubWorkspace(tenantB.owner)).articles[0]
    const cloneRev = await post(tenantB.owner, {
      action: 'one_click_publish_article',
      articleId: String(cloneB?.id),
      kbEntryIds: ['kb-iec-60598-1'],
    })
    expect(cloneRev.status).toBe(409)
    expect(cloneRev.body?.code).toBe('cross_site_uniqueness_failed')
    expect(Number(cloneRev.body?.similarity)).toBeGreaterThanOrEqual(70)

    // Tenant B writes a genuinely distinct article -> passes uniqueness & publishes in 1 click!
    await post(tenantB.owner, {
      action: 'create_article',
      contentKind: 'TRADE_SHOW_PREVIEW',
      title: 'Autumn Export Exhibition Booth Preview & Live Photometric Demo Schedule',
      summary: 'Visit our exhibition hall engineering desk to inspect modular die-cast floodlight goniophotometer reports and sample kits.',
      bodyMarkdown:
        'Our exhibition engineering team will showcase modular floodlight optics, quick-disconnect terminal blocks, and salt-spray housing finishes during live booth demonstrations.',
    })
    const uniqueB = (await loadF6ContentHubWorkspace(tenantB.owner)).articles.find((a) => a.contentKind === 'TRADE_SHOW_PREVIEW')
    expect(
      (
        await post(tenantB.owner, {
          action: 'one_click_publish_article',
          articleId: String(uniqueB?.id),
          factIds: [tenantB.staffFactId],
        })
      ).status,
    ).toBe(303)

    // Tenant A publishes Article #2 (reaches monthlyCap = 2), then Article #3 is refused with 409 monthly_article_cap_reached
    for (const idx of [2, 3]) {
      await post(tenantA.owner, {
        action: 'create_article',
        contentKind: 'FACTORY_NEWS',
        title: `Automated Aging Rack Commissioning Update Batch ${idx}`,
        summary: `Factory commissioning log ${idx} covering automated burn-in line calibration and outgoing batch traceability.`,
        bodyMarkdown: `Batch ${idx} production update details automated burn-in rack voltage monitoring and barcode lot serialization.`,
      })
    }
    const aArticles = (await loadF6ContentHubWorkspace(tenantA.owner)).articles.filter((a) => a.status === 'DRAFT')
    const [secondArt, thirdArt] = [aArticles[0], aArticles[1]]
    expect(
      (
        await post(tenantA.owner, {
          action: 'one_click_publish_article',
          articleId: String(secondArt?.id),
          factIds: [tenantA.staffFactId],
        })
      ).status,
    ).toBe(303)

    const capBlocked = await post(tenantA.owner, {
      action: 'one_click_publish_article',
      articleId: String(thirdArt?.id),
      factIds: [tenantA.staffFactId],
    })
    expect(capBlocked.status).toBe(409)
    expect(capBlocked.body?.code).toBe('monthly_article_cap_reached')
  })

  it('F6-05 & F6-06: FULL_AUTO requires 4 manually confirmed articles first, auto-publishes the 5th, holds duplicate 6th as DRAFT, and splits articles into social posts', async () => {
    const [ws, rival] = [await seedTenant('f605-main'), await seedTenant('f605-rival')]

    // Rival publishes a template article first so we can test FULL_AUTO holding duplicates later
    await post(rival.owner, {
      action: 'create_article',
      contentKind: 'SELECTION_GUIDE',
      title: 'Cold Storage Warehouse Vapor Tight Linear Luminaire Procurement Checklist',
      summary:
        'Procurement checklist for cold storage freezer warehouses evaluating polycarbonate gasket compression, low-temperature driver startup, and stainless mounting clips.',
      bodyMarkdown:
        'Freezer warehouse facility managers specifying vapor tight linear luminaires must evaluate silicone gasket elasticity at sub-zero temperatures, stainless steel latch corrosion resistance, and driver cold-start current waveforms.',
    })
    const rivalArt = (await loadF6ContentHubWorkspace(rival.owner)).articles[0]
    expect(
      (
        await post(rival.owner, {
          action: 'one_click_publish_article',
          articleId: String(rivalArt?.id),
          kbEntryIds: ['kb-iec-60529-ip'],
        })
      ).status,
    ).toBe(303)

    // Enable FULL_AUTO + standingGrantActive + monthlyCap = 8 on ws BEFORE any manual confirmations
    expect(
      (
        await post(ws.owner, {
          action: 'update_content_policy',
          publishMode: 'FULL_AUTO',
          monthlyCap: '8',
          standingGrantActive: 'true',
        })
      ).status,
    ).toBe(303)

    const topics = [
      ['Acoustic Baffle Linear Lighting Layout', 'Architectural office open-plan acoustic baffle luminaire suspension spacing and glare control.'],
      ['Cleanroom Flush Panel Gasket Maintenance', 'Pharmaceutical cleanroom teardown cleaning protocol for flush-mounted ceiling luminaires.'],
      ['Marine Pier Floodlight Bracket Corrosion Care', 'Coastal pier stainless bracket galvanic isolation and marine salt-fog rinse schedule.'],
      ['Museum Track Spotlight Framing Optics Guide', 'Gallery conservation track spotlight beam-shaping shutter adjustment and UV filtration.'],
    ] as const

    // Articles 1..4 created under FULL_AUTO MUST stay DRAFT because manuallyConfirmedCount < 4!
    for (const [title, summary] of topics) {
      expect(
        (
          await post(ws.owner, {
            action: 'create_article',
            contentKind: 'APPLICATION_GUIDE',
            title,
            summary,
            bodyMarkdown: `${summary} Detailed field engineering notes for project specifiers and electrical installers.`,
            factIds: [ws.staffFactId],
          })
        ).status,
      ).toBe(303)
    }

    const beforeConfirm = await loadF6ContentHubWorkspace(ws.owner)
    expect(beforeConfirm.policy.manuallyConfirmedCount).toBe(0)
    expect(beforeConfirm.policy.fullAutoReady).toBe(false)
    for (const art of beforeConfirm.articles) {
      expect(art.status).toBe('DRAFT')
      expect(art.autoPublishBlockedReason).toBe('warmup_confirm_required')
    }

    // Manually confirm & publish all 4 articles via 1-click confirm
    for (const art of beforeConfirm.articles) {
      expect(
        (
          await post(ws.owner, {
            action: 'one_click_publish_article',
            articleId: art.id,
            factIds: [ws.staffFactId],
          })
        ).status,
      ).toBe(303)
    }

    const afterWarmup = await loadF6ContentHubWorkspace(ws.owner)
    expect(afterWarmup.policy.manuallyConfirmedCount).toBe(4)
    expect(afterWarmup.policy.fullAutoReady).toBe(true)

    // 5th article (unique + valid evidence) -> AUTOMATICALLY PUBLISHED under FULL_AUTO!
    expect(
      (
        await post(ws.owner, {
          action: 'create_article',
          contentKind: 'CERTIFICATION_GUIDE',
          title: 'RoHS Homogeneous Material XRF Screening Protocol for Export Luminaires',
          summary: 'Explains incoming component XRF screening batches and RoHS 2011/65/EU homogeneous material documentation.',
          bodyMarkdown:
            'Incoming quality control teams screen solder paste, cable jackets, and powder-coated housings to maintain RoHS 2011/65/EU material compliance.',
          kbEntryIds: ['kb-rohs-2011-65-eu'],
        })
      ).status,
    ).toBe(303)

    const fifthArt = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.title.startsWith('RoHS Homogeneous Material'))
    expect(fifthArt?.status).toBe('PUBLISHED')
    expect(fifthArt?.publishTrigger).toBe('FULL_AUTO')
    expect(fifthArt?.factVerified).toBe(true)

    // 6th article (clone of rival's cold storage article) -> HELD AS DRAFT by uniqueness check!
    expect(
      (
        await post(ws.owner, {
          action: 'create_article',
          contentKind: 'SELECTION_GUIDE',
          title: 'Cold Storage Warehouse Vapor Tight Linear Luminaire Procurement Checklist VT-88',
          summary:
            'Procurement checklist for cold storage freezer warehouses evaluating polycarbonate gasket compression, low-temperature driver startup, and stainless mounting clips.',
          bodyMarkdown:
            'Freezer warehouse facility managers specifying vapor tight linear luminaires VT-88 must evaluate silicone gasket elasticity at sub-zero temperatures, stainless steel latch corrosion resistance, and driver cold-start current waveforms.',
          kbEntryIds: ['kb-iec-60529-ip'],
        })
      ).status,
    ).toBe(303)

    const sixthArt = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.title.includes('Cold Storage Warehouse'))
    expect(sixthArt?.status).toBe('DRAFT')
    expect(sixthArt?.autoPublishBlockedReason).toBe('cross_site_uniqueness_failed')

    // F6-06: Split 5th article into 3 B2B social posts (LINKEDIN, FACEBOOK, X)
    expect(
      (
        await post(ws.owner, {
          action: 'repurpose_article_to_posts',
          articleId: String(fifthArt?.id),
        })
      ).status,
    ).toBe(303)

    const withPosts = (await loadF6ContentHubWorkspace(ws.owner)).articles.find((a) => a.id === fifthArt?.id)
    expect(withPosts?.socialPosts.map((p) => p.platform)).toEqual(['LINKEDIN', 'FACEBOOK', 'X'])
    expect(withPosts?.socialPosts.find((p) => p.platform === 'LINKEDIN')?.postCopy).toContain('/en/resources/')
    expect(withPosts?.socialPosts.find((p) => p.platform === 'X')?.postCopy).not.toContain('http')
  })

  it('F8-01, F8-02 & F8-03: creates NEW_PRODUCT / TRADE_SHOW / PROMOTION campaigns with asset packs, 1-click publishes & activates landing page, and rolls up visits (default 0), UTM/path inquiries & won deals', async () => {
    const ws = await seedTenant('f8-all')

    for (const [campaignType, templateKey, name, utm] of [
      ['NEW_PRODUCT', 'PRODUCT_LAUNCH', 'Modular Track Gen3 Launch', 'gen3-track-launch'],
      ['TRADE_SHOW', 'TRADE_SHOW_BOOTH', 'Light+Building Hall 6 Booth', 'frankfurt-booth-2027'],
      ['PROMOTION', 'SEASONAL_PROMO', 'Q3 Container Allocation Promo', 'q3-container-promo'],
    ] as const) {
      const res = await post(ws.owner, {
        action: 'create_campaign',
        campaignName: name,
        channel: 'LINKEDIN_ADS',
        campaignType,
        templateKey,
        objective: 'RFQ_LEAD_GEN',
        targetInquiries: '25',
        budgetUsd: '1800',
        startDate: '2027-09-01',
        endDate: '2027-09-30',
        headline: `${name} Direct Engineering Desk`,
        utmSource: 'linkedin',
        utmMedium: 'cpc',
        utmCampaign: utm,
        autoCreateLanding: 'true',
      })
      expect(res.status).toBe(303)
    }

    const campaigns1 = await loadF8CampaignsWorkspace(ws.owner)
    expect(campaigns1).toHaveLength(3)

    const launch = campaigns1.find((c) => c.campaignType === 'NEW_PRODUCT')
    expect(launch).toBeDefined()
    expect(launch?.targetInquiries).toBe(25)
    expect(launch?.templateKey).toBe('PRODUCT_LAUNCH')
    expect(launch?.landingPageId).toBeTruthy()
    expect(launch?.trackingUrl).toContain(`/lp/${String(launch?.landingSlug)}?utm_source=linkedin&utm_medium=cpc&utm_campaign=gen3-track-launch`)
    expect(launch?.socialBundle.map((p) => p.platform)).toEqual(['LINKEDIN', 'FACEBOOK', 'X'])
    // F8-03: realistic 0 visits default (not null) when workspace has a site
    expect(launch?.visitsCount).toBe(0)
    expect(launch?.inquiriesCount).toBe(0)
    expect(launch?.wonDealsCount).toBe(0)

    // F8-02: 1-click Publish Landing Page & Activate
    const actRes = await post(ws.owner, {
      action: 'publish_and_activate_campaign',
      campaignId: String(launch?.id),
    })
    expect(actRes.status).toBe(303)

    const activated = (await loadF8CampaignsWorkspace(ws.owner)).find((c) => c.id === launch?.id)
    expect(activated?.status).toBe('ACTIVE')
    expect(activated?.landingInLiveRelease).toBe(true)

    // F8-03: Attribute visits + inquiries (both via /lp/<slug> path AND via ?utm_campaign=gen3-track-launch) + WON deal
    await sql(
      `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path)
       VALUES ($1::uuid, 'PAGE_VIEW', repeat('b', 64), $2),
              ($1::uuid, 'PAGE_VIEW', repeat('c', 64), $2)`,
      [ws.tenantId, `/en/lp/${String(launch?.landingSlug)}`],
    )
    const inqByPath = (
      await sql<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, message, landing_url, is_test, status)
         VALUES ($1::uuid, 'WEB_FORM', 'Path Buyer', 'RFQ from LP path', $2, false, 'NEW') RETURNING id`,
        [ws.tenantId, `https://${ws.hostname}/en/lp/${String(launch?.landingSlug)}?utm_source=linkedin`],
      )
    )[0]?.id
    const inqByUtm = (
      await sql<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, message, landing_url, is_test, status)
         VALUES ($1::uuid, 'WEB_FORM', 'UTM Buyer', 'RFQ from social UTM link', $2, false, 'QUOTED') RETURNING id`,
        [ws.tenantId, `https://${ws.hostname}/en/contact?utm_source=facebook&utm_medium=cpc&utm_campaign=gen3-track-launch`],
      )
    )[0]?.id
    await sql(`INSERT INTO deal (tenant_id, title, stage, inquiry_id) VALUES ($1::uuid, 'Gen3 Won Project', 'WON', $2::uuid)`, [ws.tenantId, inqByUtm])
    await sql(`INSERT INTO deal (tenant_id, title, stage, inquiry_id) VALUES ($1::uuid, 'Gen3 Open Project', 'NEGOTIATING', $2::uuid)`, [
      ws.tenantId,
      inqByPath,
    ])

    const finalLaunch = (await loadF8CampaignsWorkspace(ws.owner)).find((c) => c.id === launch?.id)
    expect(finalLaunch?.visitsCount).toBe(2)
    expect(finalLaunch?.inquiriesCount).toBe(2)
    expect(finalLaunch?.wonDealsCount).toBe(1)
  })
})
