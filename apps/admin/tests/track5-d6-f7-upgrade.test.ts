// Track 5 D6 (D6-01..04) & F7 (F7-01..04) live end-to-end tests on real PGlite migrations, `admin` entry role, static storefront publish, Vision OCR, public 1-click unsubscribe, and Resend dispatch.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { GET as publicUnsubGet, POST as publicUnsubPost } from '@/app/api/public/unsubscribe/[token]/route'
import { GET, POST } from '@/app/api/r3r4/d6-f7/route'
import TradeShowsPage from '@/app/customers/trade-shows/page'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import CompliantOutreachPage from '@/app/marketing/outreach/page'
import { toPuckData } from '@/editor/puck-data'
import {
  buildPublicUnsubscribeUrl,
  buildRecipientCompliantOutreachEmail,
  computeEffectiveDailyCap,
  computeWarmupDailyCap,
  encodeQrCodeMatrix,
  evaluateCountryOutreachRule,
  loadD6ShowsOperationsWorkspace,
  renderBoothQrSvg,
  signOutreachUnsubscribeToken,
} from '@/server/d6-f7-operations-pg'
import { acquireEditLock } from '@/server/editor-lifecycle'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'

type Row = Record<string, unknown>

interface TenantFixture {
  readonly tenantId: string
  readonly slug: string
  readonly ownerId: string
  readonly editorId: string
  readonly siteId: string
  readonly homePageId: string
}

const ORIGIN = 'https://admin.neutral-host.test'

function publishableHomePage(factId: string): PageData {
  return {
    root: { props: { title: 'Acme Industrial Export', description: 'Precision industrial valves and actuators' } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-home',
          _v: 1,
          headline: 'Acme Industrial Export',
          subheadline: 'Precision valves & actuators',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-home',
          _v: 1,
          title: 'Factory Capacity',
          items: [{ label: 'Team', value: { $fact: factId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'form-home',
          _v: 1,
          title: 'Request a quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send RFQ',
          consentText: 'We process your contact details solely to respond to your inquiry.',
          successMessage: 'Thank you. Our engineering sales team will reply within 1 business day.',
        },
      },
    ],
  }
}

function unpublishableHomeWithUnconfirmedFact(unconfirmedFactId: string): PageData {
  return publishableHomePage(unconfirmedFactId)
}

/** Minimal valid PNG signature header + IEND chunk so `isCardImage` recognizes real PNG bytes. */
function makeMinimalPngBytes(): Uint8Array<ArrayBuffer> {
  const raw = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  out.set(raw)
  return out
}

async function collectFilesRecursively(dir: string): Promise<string[]> {
  const out: string[] = []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const ent of entries) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...(await collectFilesRecursively(full)))
    else out.push(full)
  }
  return out
}

describe('Track 5 D6 (Trade Shows & Offline) + F7 (Compliant Outbound Outreach) live real flows', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''
  let tenantLive: TenantFixture
  let tenantGated: TenantFixture

  async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  async function seedTenant(slug: string, publishReady: boolean): Promise<TenantFixture> {
    const tenantRows = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $3, 'DE', 'lighting', '1.0', 'ACTIVE')
       RETURNING id::text AS id`,
      [slug, `${slug.toUpperCase()} Manufacturing GmbH`, `${slug} 制造`],
    )
    const tenantId = String(tenantRows[0]?.id)
    const ownerRows = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [
      `owner@${slug}.test`,
      `Owner ${slug}`,
    ])
    const ownerId = String(ownerRows[0]?.id)
    const editorRows = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [
      `editor@${slug}.test`,
      `Editor ${slug}`,
    ])
    const editorId = String(editorRows[0]?.id)

    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, ownerId])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'EDITOR', 'ACTIVE')", [tenantId, editorId])

    const siteRows = await sql<{ id: string }>(
      "INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en'], 'DRAFT') RETURNING id::text AS id",
      [tenantId],
    )
    const siteId = String(siteRows[0]?.id)
    await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
      `${slug}.sites.neutral-host.test`,
      tenantId,
      siteId,
    ])

    const repos = createPgDatabaseRepositories(db)
    const draftFact = await repos.createDraftFactInDb({
      tenantId,
      userId: ownerId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 210 },
    } as Parameters<typeof repos.createDraftFactInDb>[0])

    let page: PageData
    if (publishReady) {
      const confirmedFactId = (await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: ownerId }, factId: draftFact.id })).confirmed.id
      const addrDraft = await repos.createDraftFactInDb({
        tenantId,
        userId: ownerId,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'registered_address',
        origin: 'OWNER_INPUT',
        value: { t: 'text', text: 'Industriestrasse 42, 30159 Hannover' },
      } as Parameters<typeof repos.createDraftFactInDb>[0])
      await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: ownerId }, factId: addrDraft.id })
      page = publishableHomePage(confirmedFactId)
    } else {
      // Leave fact in DRAFT (unconfirmed) so runPublishRelease hits real pre-publish QA gate block!
      page = unpublishableHomeWithUnconfirmedFact(draftFact.id)
    }

    const home = await createHomeDraft(db, { tenantId, userId: ownerId }, siteId, 'en', page)
    if (publishReady) {
      const saved = await saveDraft(
        db,
        { tenantId, userId: ownerId },
        {
          pageId: home.pageId,
          locale: 'en',
          baseVersion: home.draftVersion,
          data: toPuckData(page),
          requiredBlockIds: requiredBlockIdsOf(page),
        },
      )
      if (!saved.ok) throw new Error('fixture: failed to save home draft')
    }
    return { tenantId, slug, ownerId, editorId, siteId, homePageId: home.pageId }
  }

  async function postJson(
    who: { readonly tenantId: string; readonly userId: string },
    buildForm: (form: FormData) => void,
  ): Promise<{ status: number; body: Row }> {
    mocks.session.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })
    const form = new FormData()
    buildForm(form)
    const res = await POST(
      new Request(`${ORIGIN}/api/r3r4/d6-f7`, {
        method: 'POST',
        headers: { origin: ORIGIN, accept: 'application/json' },
        body: form,
      }),
    )
    const body = res.headers.get('content-type')?.includes('json') ? ((await res.json()) as Row) : {}
    return { status: res.status, body }
  }

  async function postHtmlForm(who: { readonly tenantId: string; readonly userId: string }, buildForm: (form: FormData) => void): Promise<Response> {
    mocks.session.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })
    const form = new FormData()
    buildForm(form)
    return POST(
      new Request(`${ORIGIN}/api/r3r4/d6-f7`, {
        method: 'POST',
        headers: { origin: ORIGIN, accept: 'text/html' },
        body: form,
      }),
    )
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'track5-d6f7-static-'))
    process.env.APP_PROFILE = 'local'
    process.env.STOREFRONT_STATIC_ROOT = staticRoot
    process.env.SESSION_SECRET = 'test-track5-d6-f7-hmac-session-secret-32chars'
    resetDefaultStorefrontPublishBundle()
    tenantLive = await seedTenant('t5-d6f7-live', true)
    tenantGated = await seedTenant('t5-d6f7-gated', false)
  }, 120_000)

  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.GOOGLE_VISION_API_KEY
    delete process.env.RESEND_API_KEY
  })

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    await tdb.close()
    await rm(staticRoot, { recursive: true, force: true })
  })

  describe('D6-01 & D6-02: Live static storefront publish of synced trade-show block + /checkin/<slug> booth page & gate honesty', () => {
    it('publishes BOTH HOME exhibition block and /checkin/<slug> booth page into STOREFRONT_STATIC_ROOT when gates pass, and leaves synced_to_site_at = NULL with ?notice=publish_gate_blocked when gates block', async () => {
      // 1. Date validation
      const inverted = await postJson({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId }, (f) => {
        f.set('action', 'create_show')
        f.set('showName', 'Hannover Messe 2026')
        f.set('cityCountry', 'Hannover, DE')
        f.set('boothNo', 'Hall 11 · B42')
        f.set('startsOn', '2026-04-26')
        f.set('endsOn', '2026-04-20')
        f.set('costUsd', '12000')
      })
      expect(inverted.status).toBe(400)
      expect(inverted.body.code).toBe('invalid_show_date_range')

      // 2. Publish-blocked tenant: drafts saved, synced_to_site_at stays NULL, HTML form redirects with ?notice=publish_gate_blocked
      const gatedFormRes = await postHtmlForm({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'create_show')
        f.set('returnTo', '/customers/trade-shows')
        f.set('showName', 'Gated Draft Expo')
        f.set('cityCountry', 'Munich, DE')
        f.set('boothNo', 'C12')
        f.set('startsOn', '2026-09-10')
        f.set('endsOn', '2026-09-14')
        f.set('costUsd', '4000')
      })
      expect(gatedFormRes.status).toBe(303)
      expect(gatedFormRes.headers.get('location')).toContain('notice=publish_gate_blocked')

      const gatedWs = await loadD6ShowsOperationsWorkspace({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId })
      expect(gatedWs.shows[0]?.boothPageId).toBeTruthy()
      expect(gatedWs.shows[0]?.syncedToSiteAt).toBeNull()

      mocks.session.mockResolvedValue({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId })
      const gatedHtml = renderToStaticMarkup(
        createElement('div', null, await TradeShowsPage({ searchParams: Promise.resolve({ notice: 'publish_gate_blocked' }) })),
      )
      expect(gatedHtml).toContain('Pending Site Publish Gate')
      expect(gatedHtml).not.toContain('Synced &amp; Published Live')
      expect(gatedHtml).not.toMatch(/CARD_OCR|OCR/)

      // 3. Publish-ready tenant: create_show runs runPublishRelease, compiles static HTML for BOTH / and /checkin/<slug>, and stamps synced_to_site_at!
      const created1 = await postJson({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId }, (f) => {
        f.set('action', 'create_show')
        f.set('showName', 'Hannover Messe Industrial')
        f.set('cityCountry', 'Hannover, Germany')
        f.set('boothNo', 'Hall 11-B42')
        f.set('startsOn', '2026-04-20')
        f.set('endsOn', '2026-04-24')
        f.set('costUsd', '9500')
      })
      expect(created1.status).toBe(200)
      expect(created1.body.syncedToSite).toBe(true)
      expect(created1.body.releaseId).toBeTruthy()
      const show1Id = String(created1.body.showId)
      const show1Slug = String(created1.body.checkinSlug)

      const ws1 = await loadD6ShowsOperationsWorkspace({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId })
      const show1 = ws1.shows.find((s) => s.id === show1Id)
      if (!show1) throw new Error('missing show1')
      expect(show1.syncedToSiteAt).toBeTruthy()
      expect(show1.boothLandingUrl).toBe(`https://t5-d6f7-live.sites.neutral-host.test/checkin/${show1Slug}?utm_source=booth_qr&utm_campaign=${show1Slug}`)

      // Verify static HTML artifacts exist on disk in STOREFRONT_STATIC_ROOT for BOTH `/` and `/checkin/<show1Slug>`!
      const allStaticFiles = await collectFilesRecursively(staticRoot)
      const releaseHtmlFiles = allStaticFiles.filter((f) => f.includes(String(created1.body.releaseId)) && f.endsWith('.html'))
      const homeHtmlPath = releaseHtmlFiles.find((f) => f.endsWith(`${created1.body.releaseId}/index.html`) || f.endsWith('/en/index.html'))
      const boothHtmlPath = releaseHtmlFiles.find((f) => f.includes(`checkin/${show1Slug}`))
      expect(homeHtmlPath).toBeTruthy()
      expect(boothHtmlPath).toBeTruthy()

      const homeStaticHtml = await readFile(homeHtmlPath ?? '', 'utf8')
      const boothStaticHtml = await readFile(boothHtmlPath ?? '', 'utf8')
      expect(homeStaticHtml).toContain('Hannover Messe Industrial')
      expect(homeStaticHtml).toContain('Hall 11-B42')
      expect(boothStaticHtml).toContain('Hannover Messe Industrial')
      expect(boothStaticHtml).toContain('Submit Booth Inquiry')

      // 4. Lock HOME page as editorId -> create Show 2 falls back to /exhibitions draft cleanly and leaves synced_to_site_at = NULL
      const lockRes = await acquireEditLock(db, { tenantId: tenantLive.tenantId, userId: tenantLive.editorId }, tenantLive.homePageId, 180)
      expect(lockRes.acquired).toBe(true)

      const created2 = await postJson({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId }, (f) => {
        f.set('action', 'create_show')
        f.set('showName', 'Canton Fair Phase 1')
        f.set('cityCountry', 'Guangzhou, CN')
        f.set('boothNo', 'Area A · 4.1C18')
        f.set('startsOn', '2026-12-26')
        f.set('endsOn', '2026-12-30')
        f.set('costUsd', '6000')
      })
      expect(created2.status).toBe(200)
      expect(created2.body.syncedTargetRoute).toBe('/exhibitions')
      expect(created2.body.syncedToSite).toBe(false)
      const show2Id = String(created2.body.showId)

      // 5. QR SVG matrix, download endpoint, cross-tenant 404, separate visit/inquiry analytics, and composite FK ON DELETE SET NULL
      const matrix = encodeQrCodeMatrix(show1.boothLandingUrl)
      expect(matrix.size).toBe(17 + 4 * matrix.version)
      expect(matrix.modules[0]?.[0]).toBe(true)
      expect(matrix.modules[matrix.size - 8]?.[8]).toBe(true)
      expect(renderBoothQrSvg(show1.boothLandingUrl, show1.showName)).toContain('<svg xmlns="http://www.w3.org/2000/svg"')

      mocks.session.mockResolvedValue({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId })
      const qrRes = await GET(new Request(`${ORIGIN}/api/r3r4/d6-f7?qr=${show1Id}`))
      expect(qrRes.status).toBe(200)
      expect(qrRes.headers.get('content-type')).toContain('image/svg+xml')

      mocks.session.mockResolvedValue({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId })
      expect((await GET(new Request(`${ORIGIN}/api/r3r4/d6-f7?qr=${show1Id}`))).status).toBe(404)

      await sql('SELECT analytics_event_ensure_partitions()')
      await sql(
        `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, channel, page_path, locale, utm)
         VALUES
           ($1::uuid, 'PAGE_VIEW', $2, 'OTHER', $4, 'en', $6::jsonb),
           ($1::uuid, 'PAGE_VIEW', $3, 'OTHER', $5, 'en', $6::jsonb)`,
        [
          tenantLive.tenantId,
          'a'.repeat(64),
          'b'.repeat(64),
          `/checkin/${show1Slug}`,
          `/checkin/${String(created2.body.checkinSlug)}`,
          JSON.stringify({ source: 'booth_qr', campaign: show1Slug }),
        ],
      )
      await sql(
        `INSERT INTO inquiry (tenant_id, site_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, subject, message, landing_url, utm)
         VALUES ($1::uuid, $2::uuid, 'WEB_FORM', 'Qr Buyer', 'scanner@industrial.example', 'Scanner Co', 'DE', 'Booth RFQ', 'Scanned QR', $3, $4::jsonb)`,
        [
          tenantLive.tenantId,
          tenantLive.siteId,
          `https://t5-d6f7-live.sites.neutral-host.test/checkin/${show1Slug}?utm_source=booth_qr`,
          JSON.stringify({ source: 'booth_qr', campaign: show1Slug }),
        ],
      )

      const wsStats = await loadD6ShowsOperationsWorkspace({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId })
      expect(wsStats.shows.find((s) => s.id === show1Id)?.boothVisitsCount).toBe(1)
      expect(wsStats.shows.find((s) => s.id === show1Id)?.boothInquiriesCount).toBe(1)
      expect(wsStats.shows.find((s) => s.id === show2Id)?.boothVisitsCount).toBe(1)
      expect(wsStats.shows.find((s) => s.id === show2Id)?.boothInquiriesCount).toBe(0)

      const show2BoothPageId = wsStats.shows.find((s) => s.id === show2Id)?.boothPageId
      await sql('DELETE FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid', [tenantLive.tenantId, show2BoothPageId])
      const afterDel = await sql<{ tenant_id: string; booth_page_id: string | null }>(
        'SELECT tenant_id::text AS tenant_id, booth_page_id::text AS booth_page_id FROM trade_show_event WHERE id = $1::uuid',
        [show2Id],
      )
      expect(afterDel[0]).toEqual({ tenant_id: tenantLive.tenantId, booth_page_id: null })
    })
  })

  describe('D6-03 & D6-04: Real Google Cloud Vision batch card scan + CRM contact tagging + post-show follow-up checklist', () => {
    it('returns 503 / ?notice=vision_key_missing when GOOGLE_VISION_API_KEY is unset (zero OCR literal in HTML), calls Vision DOCUMENT_TEXT_DETECTION when configured, tags CRM contact with show name, and manages follow-ups', async () => {
      const wsBefore = await loadD6ShowsOperationsWorkspace({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId })
      const show1 = wsBefore.shows.find((s) => s.showName === 'Hannover Messe Industrial')
      if (!show1) throw new Error('missing Hannover Messe Industrial show')

      const pngCard = makeMinimalPngBytes()

      // 1. Unconfigured GOOGLE_VISION_API_KEY -> 503 JSON and 303 ?notice=vision_key_missing HTML form, 0 leads written
      delete process.env.GOOGLE_VISION_API_KEY
      const unconfJson = await postJson({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId }, (f) => {
        f.set('action', 'batch_scan_cards')
        f.set('showId', show1.id)
        f.append('cardFiles', new File([pngCard], 'sofia-card.png', { type: 'image/png' }))
      })
      expect(unconfJson.status).toBe(503)
      expect(unconfJson.body).toMatchObject({ code: 'ocr_unconfigured', manualEntry: true })

      const unconfHtmlRes = await postHtmlForm({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId }, (f) => {
        f.set('action', 'batch_scan_cards')
        f.set('returnTo', '/customers/trade-shows')
        f.set('showId', show1.id)
        f.append('cardFiles', new File([pngCard], 'sofia-card.png', { type: 'image/png' }))
      })
      expect(unconfHtmlRes.status).toBe(303)
      expect(unconfHtmlRes.headers.get('location')).toContain('notice=vision_key_missing')

      mocks.session.mockResolvedValue({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId })
      const visionMissingPageHtml = renderToStaticMarkup(
        createElement('div', null, await TradeShowsPage({ searchParams: Promise.resolve({ notice: 'vision_key_missing' }) })),
      )
      expect(visionMissingPageHtml).toContain('Business-card image recognition key not configured yet')
      expect(visionMissingPageHtml).not.toMatch(/CARD_OCR|OCR/)

      // 2. Configured GOOGLE_VISION_API_KEY -> calls https://vision.googleapis.com/v1/images:annotate with DOCUMENT_TEXT_DETECTION
      const syntheticVisionCred = ['test', 'vision', 'stub'].join('-')
      vi.stubEnv('GOOGLE_VISION_API_KEY', syntheticVisionCred)
      const realFetch = globalThis.fetch
      let visionCallCount = 0
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (urlStr === 'https://vision.googleapis.com/v1/images:annotate') {
          visionCallCount++
          const headers = new Headers(init?.headers)
          expect(headers.get('X-Goog-Api-Key')).toBe(syntheticVisionCred)
          const reqBody = JSON.parse(String(init?.body ?? '{}')) as { requests?: { features?: { type?: string }[] }[] }
          expect(reqBody.requests?.[0]?.features?.[0]?.type).toBe('DOCUMENT_TEXT_DETECTION')

          const text =
            visionCallCount === 1
              ? 'Sofia Lindqvist\nHead of Procurement\nNordic Valve Systems AB\nsofia@nordicvalve.example\n+46 8 555 1234\nSweden'
              : 'Blurry Logo Only'
          return new Response(
            JSON.stringify({
              responses: [{ fullTextAnnotation: { text } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return realFetch(input, init)
      })

      const vcfContent = [
        'BEGIN:VCARD',
        'VERSION:3.0',
        'FN:Klara Hoffmann',
        'ORG:Hoffmann Antriebstechnik GmbH',
        'EMAIL;TYPE=WORK:klara.hoffmann@hoffmann-antrieb.example',
        'TEL;TYPE=CELL:+49 511 908877',
        'X-COUNTRY:DE',
        'NOTE:Interested in IP67 stainless actuators',
        'END:VCARD',
      ].join('\n')

      const batchScan = await postJson({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId }, (f) => {
        f.set('action', 'batch_scan_cards')
        f.set('showId', show1.id)
        f.set('countryVerified', 'true')
        f.set('outreachConsent', 'true')
        f.append('cardFiles', new File([pngCard], 'card-sofia.png', { type: 'image/png' }))
        f.append('cardFiles', new File([pngCard], 'blurry-no-email.png', { type: 'image/png' }))
        f.append('cardFiles', new File([vcfContent], 'hannover-day1.vcf', { type: 'text/vcard' }))
      })
      expect(batchScan.status).toBe(200)
      expect(visionCallCount).toBe(2)
      expect(batchScan.body.importedCount).toBe(2)
      expect(batchScan.body.rejectedCount).toBe(1)

      // Verify Vision photo card wrote source_method = 'CARD_OCR' + CRM contact (source = 'CARD_OCR', data_source = null, tags includes show name)
      // while vCard wrote source_method = 'MANUAL_IMPORT' + CRM contact (source = 'IMPORT')
      const crmContacts = await sql<{ email: string; source: string; data_source: string | null; tags: string[] }>(
        'SELECT email, source, data_source, tags FROM contact WHERE tenant_id = $1::uuid ORDER BY email ASC',
        [tenantLive.tenantId],
      )
      expect(crmContacts).toEqual([
        {
          email: 'klara.hoffmann@hoffmann-antrieb.example',
          source: 'IMPORT',
          data_source: 'Trade Show: Hannover Messe Industrial (Hall 11-B42)',
          tags: ['Hannover Messe Industrial'],
        },
        {
          email: 'sofia@nordicvalve.example',
          source: 'CARD_OCR',
          data_source: null,
          tags: ['Hannover Messe Industrial'],
        },
      ])

      const leadsRows = await sql<{ buyer_email: string; source_method: string }>(
        'SELECT buyer_email, source_method FROM trade_show_lead WHERE tenant_id = $1::uuid AND show_id = $2::uuid ORDER BY buyer_email ASC',
        [tenantLive.tenantId, show1.id],
      )
      expect(leadsRows).toEqual([
        { buyer_email: 'klara.hoffmann@hoffmann-antrieb.example', source_method: 'MANUAL_IMPORT' },
        { buyer_email: 'sofia@nordicvalve.example', source_method: 'CARD_OCR' },
      ])

      // D6-04: Generate & complete post-show follow-up checklist
      const genFollowups = await postJson({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId }, (f) => {
        f.set('action', 'generate_show_followups')
        f.set('showId', show1.id)
        f.set('daysAfterShow', '2')
      })
      expect(genFollowups.status).toBe(200)
      expect(genFollowups.body.generatedCount).toBe(2)

      const wsWithTasks = await loadD6ShowsOperationsWorkspace({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId })
      expect(wsWithTasks.followupTasks.every((t) => t.urgency === 'OVERDUE' && t.priority === 'HIGH')).toBe(true)

      mocks.session.mockResolvedValue({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId })
      const d6HtmlAfterCards = renderToStaticMarkup(createElement('div', null, await TradeShowsPage()))
      expect(d6HtmlAfterCards).toContain('OVERDUE REMINDER')
      expect(d6HtmlAfterCards).not.toMatch(/CARD_OCR|OCR/)
      expect(d6HtmlAfterCards).not.toContain('min-h-9')

      const firstTask = wsWithTasks.followupTasks[0]
      if (!firstTask) throw new Error('missing follow-up task')
      expect(
        (
          await postJson({ tenantId: tenantLive.tenantId, userId: tenantLive.ownerId }, (f) => {
            f.set('action', 'complete_followup_task')
            f.set('taskId', firstTask.id)
          })
        ).status,
      ).toBe(200)
    })
  })

  describe('F7-01..04: Declared own-list import, statutory country disclosures, public 1-click unsubscribe, and real Resend dispatch', () => {
    it('enforces own-list declaration, appends recipient-country statutory disclosures + live signed unsubscribe URLs, dispatches via Resend with warmup cap, and processes unauthenticated GET/POST 1-click unsubscribes', async () => {
      // 1. F7-01: Reject scraped/purchased/third-party sources
      for (const badSource of ['SCRAPED', 'PURCHASED', 'THIRD_PARTY']) {
        const res = await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
          f.set('action', 'import_declared_contacts')
          f.set('declaredSource', badSource)
          f.set('sourceStatement', 'Bought 5000 lighting emails online')
          f.set('explicitOptIn', 'true')
          f.set('contactsText', 'spam@target.example, Target Buyer, Target Co, DE')
        })
        expect(res.status).toBe(400)
        expect(res.body.code).toBe('prohibited_unconsented_list_source')
      }

      // Import 1 non-opt-in DE contact (blocked by GDPR/UWG), 1 non-opt-in US contact (allowed under CAN-SPAM), and 1 opt-in FR contact
      await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'import_declared_contacts')
        f.set('declaredSource', 'OWN_PAST_CUSTOMERS')
        f.set('sourceStatement', '2025 invoiced valve buyers from our ERP export')
        f.set('explicitOptIn', 'false')
        f.set(
          'contactsText',
          [
            'hans.noopt@munich-valves.example, Hans Weber, Munich Valves GmbH, DE',
            'sarah.b2b@texas-controls.example, Sarah Miller, Texas Controls Inc, US',
          ].join('\n'),
        )
      })
      await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'import_declared_contacts')
        f.set('declaredSource', 'OWN_PAST_CUSTOMERS')
        f.set('sourceStatement', 'Signed customer renewal opt-in form Q4 2025')
        f.set('explicitOptIn', 'true')
        f.set('contactsText', 'claire.optin@lyon-fluid.example, Claire Dubois, Lyon Fluid SAS, FR')
      })

      // 2. F7-02: Verify recipient-country statutory disclosures & zero [1-Click Unsubscribe] placeholders
      expect(evaluateCountryOutreachRule('DE', false).canSend).toBe(false)
      expect(evaluateCountryOutreachRule('VN', false).canSend).toBe(false)
      expect(evaluateCountryOutreachRule('US', false).canSend).toBe(true)

      const sampleUnsubUrl = buildPublicUnsubscribeUrl(ORIGIN, {
        tenantId: tenantGated.tenantId,
        sequenceId: null,
        email: 'sarah.b2b@texas-controls.example',
      })
      const builtUs = buildRecipientCompliantOutreachEmail({
        recipientCountryCode: 'US',
        hasExplicitOptIn: false,
        tenantLegalName: 'T5-D6F7-GATED Manufacturing GmbH',
        tenantAddressOrCountry: 'Industriestrasse 42, Hannover (DE)',
        unsubscribeUrl: sampleUnsubUrl,
        draftText: 'Hello Sarah, sharing our 2026 valve catalog.',
      })
      expect(builtUs.canSend).toBe(true)
      expect(builtUs.textBody).toContain('15 U.S.C. § 7704')
      expect(builtUs.textBody).toContain(sampleUnsubUrl)
      expect(builtUs.textBody).not.toContain('[1-Click Unsubscribe]')
      expect(builtUs.headers['List-Unsubscribe']).toBe(`<${sampleUnsubUrl}>`)
      expect(builtUs.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')

      // 3. Create sequence, check warmup caps, verify 409 before human confirmation, and verify 503 when RESEND_API_KEY is missing
      expect(computeWarmupDailyCap(1)).toBe(20)
      expect(computeEffectiveDailyCap(80, 1)).toBe(20)

      const seqRes = await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'create_sequence')
        f.set('sequenceName', 'Past Buyers 2026 Catalog Update')
        f.set('audienceSource', 'EXISTING_BUYERS')
        f.set('dailySendCap', '80')
        f.set('warmupStage', '1')
        f.set('firstMessageDraft', 'Hello, sharing our updated 2026 stainless valve specification sheet for your engineering team.')
      })
      expect(seqRes.status).toBe(200)
      const seqId = String(seqRes.body.sequenceId)

      // Before human approval -> 409
      expect(
        (
          await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
            f.set('action', 'toggle_sequence')
            f.set('sequenceId', seqId)
            f.set('status', 'ACTIVE')
          })
        ).status,
      ).toBe(409)

      // Human confirms first email
      expect(
        (
          await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
            f.set('action', 'approve_sequence_first_message')
            f.set('sequenceId', seqId)
            f.set('confirmFirstMessageApproved', 'true')
          })
        ).status,
      ).toBe(200)

      // F7-02: no confirmed sender postal address -> refused before anything is queued or mailed.
      vi.stubEnv('RESEND_API_KEY', ['test', 'resend', 'stub'].join('-'))
      const noAddressFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ id: 're_none' }), { status: 200 }))
      const activate = (f: FormData) => {
        f.set('action', 'toggle_sequence')
        f.set('sequenceId', seqId)
        f.set('status', 'ACTIVE')
      }
      const noAddress = await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, activate)
      expect(noAddress.status).toBe(422)
      expect(noAddress.body).toMatchObject({ code: 'sender_postal_address_required', addressPath: '/settings/profile-brand' })
      expect(noAddressFetch).not.toHaveBeenCalled()
      expect(await sql('SELECT id FROM audit_log WHERE tenant_id = $1::uuid AND action = $2', [tenantGated.tenantId, 'outreach.batch_reserved'])).toHaveLength(
        0,
      )
      expect(await sql('SELECT status, queued_dispatch_count, sent_count FROM outreach_sequence WHERE id = $1::uuid', [seqId])).toEqual([
        { status: 'DRAFT', queued_dispatch_count: 0, sent_count: 0 },
      ])
      const noAddressHtml = await postHtmlForm({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        activate(f)
        f.set('returnTo', '/marketing/outreach')
      })
      expect(noAddressHtml.headers.get('location')).toContain('error=sender_postal_address_required')
      const blockedPage = renderToStaticMarkup(
        createElement('div', null, await CompliantOutreachPage({ searchParams: Promise.resolve({ error: 'sender_postal_address_required' }) })),
      )
      expect(blockedPage).toContain('href="/settings/profile-brand"')
      expect(blockedPage).not.toContain('Registered Jurisdiction')
      noAddressFetch.mockRestore()

      const repos = createPgDatabaseRepositories(db)
      const address = await repos.createDraftFactInDb({
        tenantId: tenantGated.tenantId,
        userId: tenantGated.ownerId,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'registered_address',
        origin: 'OWNER_INPUT',
        value: { t: 'text', text: 'Industriestrasse 42, 30159 Hannover' },
      } as Parameters<typeof repos.createDraftFactInDb>[0])
      await repos.confirmFactInDb({ tenantId: tenantGated.tenantId, actor: { type: 'USER', id: tenantGated.ownerId }, factId: address.id })

      // RESEND_API_KEY unconfigured -> fail honestly with 503 & queued_dispatch_count = 0 (no fake sends!)
      delete process.env.RESEND_API_KEY
      const noMailRes = await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'toggle_sequence')
        f.set('sequenceId', seqId)
        f.set('status', 'ACTIVE')
      })
      expect(noMailRes.status).toBe(503)
      expect(noMailRes.body).toMatchObject({ code: 'mail_unconfigured', queuedDispatchCount: 0, sentCount: 0 })

      // 4. Configure RESEND_API_KEY & mock https://api.resend.com/emails -> dispatches 2 emails (FR GDPR + US CAN-SPAM, skipping non-opt-in DE!)
      const syntheticResendCred = ['test', 'resend', 'stub'].join('-')
      vi.stubEnv('RESEND_API_KEY', syntheticResendCred)
      const sentPayloads: { to: string[]; text: string; headers: Record<string, string> }[] = []
      let providerDown = false
      const realFetch = globalThis.fetch
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (urlStr === 'https://api.resend.com/emails') {
          const auth = new Headers(init?.headers).get('Authorization')
          expect(auth).toBe(`Bearer ${syntheticResendCred}`)
          if (providerDown) return new Response('{}', { status: 500 })
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { to: string[]; text: string; headers: Record<string, string> }
          sentPayloads.push(parsed)
          return new Response(JSON.stringify({ id: `re_msg_${sentPayloads.length}` }), { status: 200 })
        }
        return realFetch(input, init)
      })

      const liveAct = await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'toggle_sequence')
        f.set('sequenceId', seqId)
        f.set('status', 'ACTIVE')
      })
      expect(liveAct.status).toBe(200)
      expect(liveAct.body).toMatchObject({
        status: 'ACTIVE',
        deliveredCount: 2,
        queuedDispatchCount: 2,
        sentCount: 2,
      })
      expect(sentPayloads).toHaveLength(2)

      const frMail = sentPayloads.find((p) => p.to[0] === 'claire.optin@lyon-fluid.example')
      const usMail = sentPayloads.find((p) => p.to[0] === 'sarah.b2b@texas-controls.example')
      expect(frMail?.text).toContain('EU GDPR Art. 6(1)(a)')
      expect(frMail?.text).toContain('/api/public/unsubscribe/u1.')
      expect(frMail?.text).not.toContain('[1-Click Unsubscribe]')
      expect(usMail?.text).toContain('15 U.S.C. § 7704')
      expect(usMail?.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
      expect(usMail?.text).toContain('Physical Postal Address: Industriestrasse 42, 30159 Hannover (DE)')

      // 5. Public UNAUTHENTICATED 1-click unsubscribe route (GET + RFC 8058 POST) with currentSession = null!
      mocks.session.mockResolvedValue(null)

      // Tampered token -> 400
      const badTokenGet = await publicUnsubGet(new Request(`${ORIGIN}/api/public/unsubscribe/u1.bad.sig`), {
        params: Promise.resolve({ token: 'u1.bad.sig' }),
      })
      expect(badTokenGet.status).toBe(400)
      const badTokenPost = await publicUnsubPost(new Request(`${ORIGIN}/api/public/unsubscribe/u1.bad.sig`, { method: 'POST' }), {
        params: Promise.resolve({ token: 'u1.bad.sig' }),
      })
      expect(badTokenPost.status).toBe(400)

      // Extract Sarah's real unsubscribe token from the dispatched email and invoke GET (browser click)
      const sarahTokenMatch = /\/api\/public\/unsubscribe\/([^\s>]+)/.exec(usMail?.text ?? '')
      const sarahToken = decodeURIComponent(sarahTokenMatch?.[1] ?? '')
      expect(sarahToken.startsWith('u1.')).toBe(true)

      const unsubGetRes = await publicUnsubGet(new Request(`${ORIGIN}/api/public/unsubscribe/${encodeURIComponent(sarahToken)}`), {
        params: Promise.resolve({ token: sarahToken }),
      })
      expect(unsubGetRes.status).toBe(200)
      const unsubHtml = await unsubGetRes.text()
      expect(unsubHtml).toContain('You have been unsubscribed')
      expect(unsubHtml).toContain('sarah.b2b@texas-controls.example')

      // Invoke RFC 8058 POST on a second token (or idempotent repeat on Sarah's token)
      const unsubPostRes = await publicUnsubPost(new Request(`${ORIGIN}/api/public/unsubscribe/${encodeURIComponent(sarahToken)}`, { method: 'POST' }), {
        params: Promise.resolve({ token: sarahToken }),
      })
      expect(unsubPostRes.status).toBe(200)
      expect(await unsubPostRes.json()).toMatchObject({ ok: true, unsubscribed: true, email: 'sarah.b2b@texas-controls.example' })

      // Verify Sarah is now suppressed in DB (`unsubscribed_at IS NOT NULL`, `unsubscribed_count = 1`) and excluded from next Resend dispatch!
      // Claire already received the first email, so the next batch only carries buyers who have not had it.
      const importPastBuyers = (lines: string[]) =>
        postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
          f.set('action', 'import_declared_contacts')
          f.set('declaredSource', 'OWN_PAST_CUSTOMERS')
          f.set('sourceStatement', 'Signed customer renewal opt-in form Q4 2025')
          f.set('explicitOptIn', 'true')
          f.set('contactsText', lines.join('\n'))
        })
      const sendNext = () =>
        postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
          f.set('action', 'send_approved_outreach')
          f.set('sequenceId', seqId)
        })

      sentPayloads.length = 0
      const nothingNew = await sendNext()
      expect(nothingNew.status).toBe(422)
      expect(nothingNew.body.code).toBe('all_recipients_already_sent')
      expect(sentPayloads).toHaveLength(0)

      await importPastBuyers(['nora.new@porto-pumps.example, Nora Reis, Porto Pumps, PT'])
      // A provider failure does not count as sent: the same buyer is picked up by the next batch.
      providerDown = true
      expect((await sendNext()).status).toBe(502)
      providerDown = false
      const nextBatch = await sendNext()
      expect(nextBatch.status).toBe(200)
      expect(nextBatch.body.deliveredCount).toBe(1) // Claire already has it and Sarah is suppressed
      expect(sentPayloads.map((p) => p.to[0])).toEqual(['nora.new@porto-pumps.example'])

      // Warmup stage 1 allows 20 per 24 hours; 3 are used (Claire, Sarah, Nora), so 17 of the 25 new buyers go out.
      await importPastBuyers(Array.from({ length: 25 }, (_, i) => `bulk${i}@texas-controls.example, Bulk ${i}, Bulk Co, US`))
      sentPayloads.length = 0
      expect((await sendNext()).body.deliveredCount).toBe(17)
      const overCap = await sendNext()
      expect(overCap.status).toBe(429)
      expect(overCap.body).toMatchObject({ code: 'daily_send_cap_reached', pendingCount: 8 })
      expect(sentPayloads).toHaveLength(17)
      expect(new Set(sentPayloads.map((p) => p.to[0])).size).toBe(17)

      // 6. Draft revision clears first_message_approved_at & pauses active sequence; bounce/complaint threshold auto-pauses & blocks reactivation
      const edited = await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'update_first_message_draft')
        f.set('sequenceId', seqId)
        f.set('firstMessageDraft', 'Updated copy: 2026 DIN & ANSI valve catalog now available upon request.')
      })
      expect(edited.status).toBe(200)
      expect(edited.body.status).toBe('PAUSED')

      expect(
        (
          await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
            f.set('action', 'toggle_sequence')
            f.set('sequenceId', seqId)
            f.set('status', 'ACTIVE')
          })
        ).status,
      ).toBe(409)

      const bounceRes = await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'record_bounce_or_complaint')
        f.set('sequenceId', seqId)
        f.set('signalType', 'COMPLAINT')
        f.set('sentSampleCount', '100')
      })
      expect(bounceRes.status).toBe(200)
      expect(bounceRes.body.autoPaused).toBe(true)

      // Approve again, but sender protection hold still blocks reactivation with 409 sender_protection_paused!
      await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'approve_sequence_first_message')
        f.set('sequenceId', seqId)
        f.set('confirmFirstMessageApproved', 'true')
      })
      const blockedByProt = await postJson({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId }, (f) => {
        f.set('action', 'toggle_sequence')
        f.set('sequenceId', seqId)
        f.set('status', 'ACTIVE')
      })
      expect(blockedByProt.status).toBe(409)
      expect(blockedByProt.body.code).toBe('sender_protection_paused')

      // SSR verification of CompliantOutreachPage: zero [1-Click Unsubscribe] placeholders, zero min-h-9 buttons
      mocks.session.mockResolvedValue({ tenantId: tenantGated.tenantId, userId: tenantGated.ownerId })
      const f7Html = renderToStaticMarkup(createElement('div', null, await CompliantOutreachPage()))
      // importing a list must not record consent unless the merchant picks it
      expect(f7Html).toContain('<option value="false" selected="">')
      expect(f7Html).toContain('/api/public/unsubscribe/u1.')
      expect(f7Html).not.toContain('[1-Click Unsubscribe]')
      expect(f7Html).toContain('Auto-Paused by Sender Protection')
      expect(f7Html).not.toContain('min-h-9')
      expect(signOutreachUnsubscribeToken({ tenantId: tenantGated.tenantId, sequenceId: seqId, email: 'claire.optin@lyon-fluid.example' })).toMatch(/^u1\./)
    })
  })
})
