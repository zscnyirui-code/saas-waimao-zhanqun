// Regression suite for cap-held and unpublished Content Hub article isolation during site publishing.
// Uses real PGlite migrations, real `admin` entry role, real marketing/pages/releases route handlers,
// real `runPublishRelease` / `triggerExplicitSitePublish`, and the real storefront worker.
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const mocks = vi.hoisted(() => ({
  session: null as AdminSession | null,
  getDb: vi.fn<() => Promise<Db>>(),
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

import { GET as getMerchantPages } from '@/app/api/merchant/pages/route'
import { POST as postMarketing } from '@/app/api/r3/marketing/route'
import { POST as postReleases } from '@/app/api/releases/route'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { createSitePage } from '@/server/editor-lifecycle'
import { configureStorefrontPublishTarget, resetDefaultStorefrontPublishBundle, runPublishRelease } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'
import { loadF6ContentHubWorkspace } from '@/server/r3-marketing-store'

type Row = Record<string, unknown>
type Fields = Record<string, string | readonly string[]>

interface MerchantPagesPayload {
  readonly livePages: readonly { readonly url: string; readonly path: string }[]
  readonly pages: readonly {
    readonly id: string
    readonly route: string
    readonly status: string
  }[]
}

const ADMIN_ORIGIN = 'https://admin.exporter-cloud.com'

function makePublishableHome(headline: string, factId: string): PageData {
  return {
    root: { props: { title: headline, description: `${headline} export manufacturing site` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-retest-home',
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
          id: 'stats-retest-home',
          _v: 1,
          title: 'Factory Overview',
          items: [{ label: 'Staff', value: { $fact: factId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'form-retest-home',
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

describe('Cap-held and unpublished Content Hub articles never leak on site publish (real PGlite + storefront worker)', () => {
  let fixture: TestDb
  let db: Db
  let staticRoot = ''
  let stepMs = Date.parse('2026-12-28T01:00:00.000Z')
  let runtime: ReturnType<typeof createPlatformBackendRuntime>
  let worker: ReturnType<typeof createStorefrontWorker>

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
    const hostname = runtime.siteEngine.allocatePlatformSubdomain(tenantId, slug)

    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1::uuid, $2, 'Nordic Luminaire Works GmbH', '北欧灯具制造有限公司', 'DE', 'lighting', '1.0', 'ACTIVE')`,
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
    const staffFactId = await confirmFact(owner, 'employee_count', { t: 'number', n: 175 })
    const homePage = makePublishableHome('Nordic Luminaire Works', staffFactId)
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
    stepMs += 1_000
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

  async function readMerchantPages(session: AdminSession): Promise<MerchantPagesPayload> {
    mocks.session = session
    const res = await getMerchantPages()
    expect(res.status).toBe(200)
    return (await res.json()) as MerchantPagesPayload
  }

  async function buyerGet(hostname: string, routePath: string): Promise<{ status: number; html: string }> {
    const res = await worker.fetch(new Request(`https://${hostname}${routePath}`))
    return { status: res.status, html: await res.text() }
  }

  async function readLiveReleaseSpecRoutes(siteId: string): Promise<{ releaseId: string; routes: string[] }> {
    const rows = await sql<{ release_id: string; routes: string[] | null }>(
      `SELECT r.id::text AS release_id,
              (SELECT array_agg(p.entry ->> 'route') FROM jsonb_array_elements(v.spec -> 'pages') AS p(entry)) AS routes
         FROM site s
         JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
         JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
        WHERE s.id = $1::uuid`,
      [siteId],
    )
    const row = rows[0]
    if (!row) throw new Error('expected live site release')
    return { releaseId: row.release_id, routes: row.routes ?? [] }
  }

  async function assertArticleLiveAndHeldAbsent(params: {
    readonly tenantId: string
    readonly siteId: string
    readonly hostname: string
    readonly owner: AdminSession
    readonly liveArticle: { readonly id: string; readonly slug: string; readonly bodyMarker: string }
    readonly heldArticle: { readonly id: string; readonly slug: string; readonly bodyMarker: string }
  }): Promise<void> {
    const { tenantId, siteId, hostname, owner, liveArticle, heldArticle } = params
    const liveRoute = `/resources/${liveArticle.slug}`
    const heldRoute = `/resources/${heldArticle.slug}`

    // 1. Content Hub DB row statuses
    const articleRows = await sql<{ id: string; status: string; site_page_id: string | null }>(
      'SELECT id::text AS id, status, site_page_id::text AS site_page_id FROM content_hub_article WHERE tenant_id = $1::uuid',
      [tenantId],
    )
    expect(articleRows.find((r) => r.id === liveArticle.id)?.status).toBe('PUBLISHED')
    expect(articleRows.find((r) => r.id === heldArticle.id)?.status).toBe('DRAFT')

    // 2. GET /api/merchant/pages: liveArticle in livePages + PUBLISHED, heldArticle NOT in livePages and NOT PUBLISHED
    const pagesPayload = await readMerchantPages(owner)
    const livePaths = pagesPayload.livePages.map((p) => p.path)
    expect(livePaths).toContain(liveRoute)
    expect(livePaths).not.toContain(heldRoute)
    expect(pagesPayload.pages.find((p) => p.route === liveRoute)?.status).toBe('PUBLISHED')
    const heldPageEntry = pagesPayload.pages.find((p) => p.route === heldRoute)
    expect(heldPageEntry?.status).not.toBe('PUBLISHED')

    // 3. Live site_release spec.pages & compiled static files
    const liveSpec = await readLiveReleaseSpecRoutes(siteId)
    expect(liveSpec.routes).toContain(liveRoute)
    expect(liveSpec.routes).not.toContain(heldRoute)

    const liveStatic = await runtime.adapters.storage.getObject({
      tenantId,
      path: `releases/${tenantId}/${liveSpec.releaseId}/resources/${liveArticle.slug}/index.html`,
    })
    expect(liveStatic).not.toBeNull()
    const heldStatic = await runtime.adapters.storage.getObject({
      tenantId,
      path: `releases/${tenantId}/${liveSpec.releaseId}/resources/${heldArticle.slug}/index.html`,
    })
    expect(heldStatic).toBeNull()

    // 4. Real buyer storefront GET
    const buyerLive = await buyerGet(hostname, liveRoute)
    expect(buyerLive.status).toBe(200)
    expect(buyerLive.html).toContain(liveArticle.bodyMarker)

    const buyerHeld = await buyerGet(hostname, heldRoute)
    expect(buyerHeld.status).toBe(404)
    expect(buyerHeld.html).not.toContain(heldArticle.bodyMarker)
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(fixture.appDriver, 'admin')
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'retest-cap-article-'))
  }, 180_000)

  beforeEach(() => {
    mocks.getDb.mockReset().mockResolvedValue(db)
    mocks.session = null
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('DATABASE_URL', 'postgres://pglite-fixture')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    const now = () => new Date(stepMs)
    runtime = createPlatformBackendRuntime({ now })
    configureStorefrontPublishTarget({
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
      storage: runtime.adapters.storage,
      now,
    })
    worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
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

  it('reproduces exact two-fact-reviewed-articles sequence with cap = publishedThisMonth + 1 and blocks cap-held article across article1 publish and normal home publishes', async () => {
    const ws = await seedTenant('cap-held')

    // cap = publishedThisMonth (0) + 1 = 1
    expect((await callMarketing(ws.owner, { action: 'update_content_policy', publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: '1' })).status).toBe(303)

    const marker1 = 'Approved plenum heatsink airflow clearance marker alpha.'
    const marker2 = 'Cap-held cleanroom silicone gasket torque marker beta.'

    expect(
      (
        await callMarketing(ws.owner, {
          action: 'create_article',
          contentKind: 'APPLICATION_GUIDE',
          title: 'Plenum Heatsink Thermal Clearance Checklist',
          summary: 'Covers plenum thermal airflow clearance and driver earth continuity before commissioning.',
          bodyMarkdown: `Installers verify heatsink clearance in recessed ceilings. ${marker1}`,
          factIds: [ws.staffFactId],
        })
      ).status,
    ).toBe(303)

    expect(
      (
        await callMarketing(ws.owner, {
          action: 'create_article',
          contentKind: 'SELECTION_GUIDE',
          title: 'Cleanroom Silicone Gasket Compression Protocol',
          summary: 'Explains cleanroom luminaire gasket inspection intervals and housing washdown checks.',
          bodyMarkdown: `Facility engineers inspect gasket compression during washdown checks. ${marker2}`,
          factIds: [ws.staffFactId],
        })
      ).status,
    ).toBe(303)

    const initialArticles = (await loadF6ContentHubWorkspace(ws.owner)).articles
    const art1 = initialArticles.find((a) => a.title.includes('Plenum Heatsink'))
    const art2 = initialArticles.find((a) => a.title.includes('Cleanroom Silicone'))
    if (!art1 || !art2) throw new Error('expected both articles to exist')

    // Fact-review BOTH articles BEFORE article1 publishes (while publishedThisMonthCount = 0 < monthlyCap = 1)
    expect((await callMarketing(ws.owner, { action: 'review_article_facts', articleId: art1.id, factIds: [ws.staffFactId] })).status).toBe(303)
    expect((await callMarketing(ws.owner, { action: 'review_article_facts', articleId: art2.id, factIds: [ws.staffFactId] })).status).toBe(303)

    // Both articles now hold DRAFT site_page_id rows in public.page
    const reviewedRows = await sql<{ id: string; status: string; site_page_id: string | null }>(
      'SELECT id::text AS id, status, site_page_id::text AS site_page_id FROM content_hub_article WHERE tenant_id = $1::uuid',
      [ws.tenantId],
    )
    expect(reviewedRows.find((r) => r.id === art1.id)).toMatchObject({ status: 'DRAFT' })
    expect(reviewedRows.find((r) => r.id === art1.id)?.site_page_id).toBeTruthy()
    expect(reviewedRows.find((r) => r.id === art2.id)).toMatchObject({ status: 'DRAFT' })
    expect(reviewedRows.find((r) => r.id === art2.id)?.site_page_id).toBeTruthy()

    // Publish article1 -> PUBLISHED (reaches 1/1 monthly cap)
    const pub1 = await callMarketing(ws.owner, {
      action: 'one_click_publish_article',
      articleId: art1.id,
    })
    expect(pub1.status).toBe(303)

    // Assert immediately after article1 publish: article1 is live, article2 is NOT leaked
    await assertArticleLiveAndHeldAbsent({
      tenantId: ws.tenantId,
      siteId: ws.siteId,
      hostname: ws.hostname,
      owner: ws.owner,
      liveArticle: { id: art1.id, slug: art1.slug, bodyMarker: marker1 },
      heldArticle: { id: art2.id, slug: art2.slug, bodyMarker: marker2 },
    })

    // Attempt to publish article2 -> 409 monthly_article_cap_reached, status stays DRAFT
    const pub2 = await callMarketing(ws.owner, {
      action: 'one_click_publish_article',
      articleId: art2.id,
    })
    expect(pub2.status).toBe(409)
    expect(pub2.body?.code).toBe('monthly_article_cap_reached')

    // Normal home publish via editor-publish.ts (`runPublishRelease`)
    stepMs += 1_000
    mocks.session = ws.owner
    const homeRow = (await sql<{ draft_version: number }>('SELECT draft_version FROM page WHERE id = $1::uuid', [ws.home.pageId]))[0]
    const editorHomePub = await runPublishRelease(toPuckData(ws.home.page), 'en', {
      hasExplicitTarget: true,
      target: { siteId: ws.siteId, pageId: ws.home.pageId, expectedDraftVersion: Number(homeRow?.draft_version ?? ws.home.draftVersion) },
    })
    expect(editorHomePub.ok).toBe(true)

    await assertArticleLiveAndHeldAbsent({
      tenantId: ws.tenantId,
      siteId: ws.siteId,
      hostname: ws.hostname,
      owner: ws.owner,
      liveArticle: { id: art1.id, slug: art1.slug, bodyMarker: marker1 },
      heldArticle: { id: art2.id, slug: art2.slug, bodyMarker: marker2 },
    })

    // Normal home publish via POST /api/releases (`triggerExplicitSitePublish` -> 200)
    stepMs += 1_000
    mocks.session = ws.owner
    const releaseApiRes = await postReleases(
      new Request(`${ADMIN_ORIGIN}/api/releases`, {
        method: 'POST',
        headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'en' }),
      }),
    )
    expect(releaseApiRes.status).toBe(200)

    await assertArticleLiveAndHeldAbsent({
      tenantId: ws.tenantId,
      siteId: ws.siteId,
      hostname: ws.hostname,
      owner: ws.owner,
      liveArticle: { id: art1.id, slug: art1.slug, bodyMarker: marker1 },
      heldArticle: { id: art2.id, slug: art2.slug, bodyMarker: marker2 },
    })
  })

  it('never publishes any fact-reviewed DRAFT article page before cap is reached, refuses direct editor target publish, and evicts any leaked DRAFT article page from carried live pages', async () => {
    const ws = await seedTenant('draft-guard')

    // Monthly cap = 4 (plenty of headroom: cap NOT reached)
    expect((await callMarketing(ws.owner, { action: 'update_content_policy', publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: '4' })).status).toBe(303)

    const marker1 = 'Confirmed corridor emergency driver inspection marker gamma.'
    const marker2 = 'Unpublished warehouse aisle optics draft marker delta.'

    await callMarketing(ws.owner, {
      action: 'create_article',
      contentKind: 'APPLICATION_GUIDE',
      title: 'Corridor Emergency Driver Inspection Notes',
      summary: 'Covers emergency driver self-test wiring and battery disconnect labelling.',
      bodyMarkdown: `Technicians inspect emergency driver self-test indicators monthly. ${marker1}`,
      factIds: [ws.staffFactId],
    })
    await callMarketing(ws.owner, {
      action: 'create_article',
      contentKind: 'SELECTION_GUIDE',
      title: 'Warehouse High-Bay Aisle Optics Layout Notes',
      summary: 'Explains rack-aisle beam distribution and mounting height spacing.',
      bodyMarkdown: `Planners match aisle beam angles to racking bay geometry. ${marker2}`,
      factIds: [ws.staffFactId],
    })

    const articles = (await loadF6ContentHubWorkspace(ws.owner)).articles
    const art1 = articles.find((a) => a.title.includes('Corridor Emergency'))
    const art2 = articles.find((a) => a.title.includes('Warehouse High-Bay'))
    if (!art1 || !art2) throw new Error('expected both articles')

    // Fact-review both while 0/4 cap; publish only art1 via Content Hub (1/4 cap, so art2 keeps its site_page_id as DRAFT)
    expect((await callMarketing(ws.owner, { action: 'review_article_facts', articleId: art1.id, factIds: [ws.staffFactId] })).status).toBe(303)
    expect((await callMarketing(ws.owner, { action: 'review_article_facts', articleId: art2.id, factIds: [ws.staffFactId] })).status).toBe(303)
    expect((await callMarketing(ws.owner, { action: 'one_click_publish_article', articleId: art1.id })).status).toBe(303)

    const art2Db = (
      await sql<{ status: string; site_page_id: string | null }>(
        'SELECT status, site_page_id::text AS site_page_id FROM content_hub_article WHERE id = $1::uuid',
        [art2.id],
      )
    )[0]
    expect(art2Db?.status).toBe('DRAFT')
    expect(art2Db?.site_page_id).toBeTruthy()
    const art2PageId = String(art2Db?.site_page_id)

    // Direct editor target publish on art2's linked page MUST be refused unless invoked by Content Hub publish
    const art2PageRow = (
      await sql<{ draft_version: number; draft_data: { locales?: { en?: PageData } } }>('SELECT draft_version, draft_data FROM page WHERE id = $1::uuid', [
        art2PageId,
      ])
    )[0]
    if (!art2PageRow?.draft_data?.locales?.en) throw new Error('expected art2 page draft_data')
    mocks.session = ws.owner
    const directEditorAttempt = await runPublishRelease(toPuckData(art2PageRow.draft_data.locales.en), 'en', {
      hasExplicitTarget: true,
      target: { siteId: ws.siteId, pageId: art2PageId, expectedDraftVersion: art2PageRow.draft_version },
    })
    expect(directEditorAttempt.ok).toBe(false)
    if (!directEditorAttempt.ok) {
      expect(directEditorAttempt.code).toBe('validation_failed')
    }

    // Normal home publish (both runPublishRelease and POST /api/releases) while 1/4 < cap MUST NOT publish DRAFT art2
    stepMs += 1_000
    const homeRow = (await sql<{ draft_version: number }>('SELECT draft_version FROM page WHERE id = $1::uuid', [ws.home.pageId]))[0]
    const homePub = await runPublishRelease(toPuckData(ws.home.page), 'en', {
      hasExplicitTarget: true,
      target: { siteId: ws.siteId, pageId: ws.home.pageId, expectedDraftVersion: Number(homeRow?.draft_version ?? ws.home.draftVersion) },
    })
    expect(homePub.ok).toBe(true)

    const releaseRes = await postReleases(
      new Request(`${ADMIN_ORIGIN}/api/releases`, {
        method: 'POST',
        headers: { origin: ADMIN_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'en' }),
      }),
    )
    expect(releaseRes.status).toBe(200)

    await assertArticleLiveAndHeldAbsent({
      tenantId: ws.tenantId,
      siteId: ws.siteId,
      hostname: ws.hostname,
      owner: ws.owner,
      liveArticle: { id: art1.id, slug: art1.slug, bodyMarker: marker1 },
      heldArticle: { id: art2.id, slug: art2.slug, bodyMarker: marker2 },
    })
    // Since cap was NOT reached, art2's draft page still exists in GET /api/merchant/pages with status DRAFT (not PUBLISHED)
    const afterHomePages = await readMerchantPages(ws.owner)
    expect(afterHomePages.pages.find((p) => p.route === `/resources/${art2.slug}`)?.status).toBe('DRAFT')

    // Simulate an older release that previously leaked art2 into live site_spec_version + static files while art2.status = 'DRAFT',
    // then run a single-page publish (`onlyTargetPage: true`, exercising `buildOnLiveRelease` / `live.pages`) on an unrelated custom page:
    // the leaked DRAFT article page must be stripped from carried live pages and static files!
    const beforeLeakSpec = await readLiveReleaseSpecRoutes(ws.siteId)
    await sql(
      `UPDATE site_spec_version
          SET spec = jsonb_set(
                jsonb_set(
                  spec,
                  '{pages}',
                  (spec -> 'pages') || jsonb_build_array(
                    jsonb_build_object(
                      'id', $2::text,
                      'route', $3::text,
                      'locale', 'en',
                      'document', $4::jsonb
                    )
                  )
                ),
                ARRAY['site', 'pageTypes', $2::text],
                to_jsonb('CUSTOM'::text),
                true
              )
        WHERE id = (SELECT spec_version_id FROM site_release WHERE id = $1::uuid)`,
      [beforeLeakSpec.releaseId, art2PageId, `/resources/${art2.slug}`, JSON.stringify(art2PageRow.draft_data.locales.en)],
    )
    await runtime.adapters.storage.putObject({
      tenantId: ws.tenantId,
      path: `releases/${ws.tenantId}/${beforeLeakSpec.releaseId}/resources/${art2.slug}/index.html`,
      body: new TextEncoder().encode(`<!doctype html><html><body>${marker2}</body></html>`),
      contentType: 'text/html; charset=utf-8',
    })

    const customLandingDoc: PageData = {
      root: { props: { title: 'Project Consulting', description: 'Lighting project engineering desk' } },
      content: [
        {
          type: 'Hero',
          props: {
            id: 'hero-consulting',
            _v: 1,
            headline: 'Project Engineering Desk',
            subheadline: 'Photometric layout assistance',
            media: { kind: 'none' },
            align: 'start',
          },
        },
      ],
    }
    const customCreated = await createSitePage(db, ws.owner, {
      route: '/project-consulting',
      pageType: 'CUSTOM',
      locale: 'en',
      title: 'Project Consulting',
      templatePage: customLandingDoc,
    })
    const customRow = (await sql<{ draft_version: number }>('SELECT draft_version FROM page WHERE id = $1::uuid', [customCreated.pageId]))[0]

    stepMs += 1_000
    const singlePagePub = await runPublishRelease(toPuckData(customLandingDoc), 'en', {
      hasExplicitTarget: true,
      target: { siteId: ws.siteId, pageId: customCreated.pageId, expectedDraftVersion: Number(customRow?.draft_version ?? 1) },
      onlyTargetPage: true,
    })
    expect(singlePagePub.ok).toBe(true)

    await assertArticleLiveAndHeldAbsent({
      tenantId: ws.tenantId,
      siteId: ws.siteId,
      hostname: ws.hostname,
      owner: ws.owner,
      liveArticle: { id: art1.id, slug: art1.slug, bodyMarker: marker1 },
      heldArticle: { id: art2.id, slug: art2.slug, bodyMarker: marker2 },
    })
    expect((await buyerGet(ws.hostname, '/project-consulting')).status).toBe(200)
  })
})
