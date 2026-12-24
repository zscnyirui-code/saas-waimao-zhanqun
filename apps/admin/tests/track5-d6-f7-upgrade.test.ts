// Track 5 D6 (D6-01..04) & F7 (F7-01..04) end-to-end tests on real PGlite migrations, `admin` entry role, and route handlers.

import type { Db } from '@platform/db'
import type { PageData } from '@platform/sitespec'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { GET, POST } from '@/app/api/r3r4/d6-f7/route'
import TradeShowsPage from '@/app/customers/trade-shows/page'
import CompliantOutreachPage from '@/app/marketing/outreach/page'
import {
  computeEffectiveDailyCap,
  computeWarmupDailyCap,
  encodeQrCodeMatrix,
  evaluateCountryOutreachRule,
  loadD6ShowsOperationsWorkspace,
  loadF7CompliantOutreachWorkspace,
  renderBoothQrSvg,
} from '@/server/d6-f7-operations-pg'
import { acquireEditLock } from '@/server/editor-lifecycle'
import { createHomeDraft } from '@/server/pages'

type Row = Record<string, unknown>

interface TenantFixture {
  readonly tenantId: string
  readonly ownerId: string
  readonly editorId: string
  readonly siteId: string
  readonly homePageId: string
}

const ORIGIN = 'https://admin.neutral-host.test'

function starterHome(): PageData {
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

/** Builds a minimal valid PNG buffer containing a tEXt chunk with OCR business card text. */
function makePngWithTextChunk(keyword: string, text: string): Uint8Array<ArrayBuffer> {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const payload = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'utf8')])
  const len = Buffer.alloc(4)
  len.writeUInt32BE(payload.length, 0)
  const chunkType = Buffer.from('tEXt', 'ascii')
  const crc = Buffer.alloc(4, 0)
  const iend = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])
  const raw = Buffer.concat([sig, len, chunkType, payload, crc, iend])
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  out.set(raw)
  return out
}

describe('Track 5 D6 (Trade Shows & Offline) + F7 (Compliant Outbound Outreach) real flows', () => {
  let tdb: TestDb
  let db: Db
  let tenantA: TenantFixture
  let tenantB: TenantFixture

  async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  async function seedTenant(slug: string): Promise<TenantFixture> {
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

    const home = await createHomeDraft(db, { tenantId, userId: ownerId }, siteId, 'en', starterHome())
    return { tenantId, ownerId, editorId, siteId, homePageId: home.pageId }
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

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    vi.stubEnv('APP_PROFILE', 'local')
    tenantA = await seedTenant('t5-d6f7-a')
    tenantB = await seedTenant('t5-d6f7-b')
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  describe('D6-01 & D6-02: Show dates, site exhibition block sync, dedicated booth QR landing page, and isolated analytics', () => {
    it('validates real startsOn/endsOn dates, auto-syncs booth landing page + home exhibition block, falls back to /exhibitions when home is locked, and serves scannable SVG QR', async () => {
      // 1. Reject inverted date range and invalid calendar date
      const inverted = await postJson({ tenantId: tenantA.tenantId, userId: tenantA.ownerId }, (f) => {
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

      const badLeap = await postJson({ tenantId: tenantA.tenantId, userId: tenantA.ownerId }, (f) => {
        f.set('action', 'create_show')
        f.set('showName', 'Hannover Messe 2027')
        f.set('cityCountry', 'Hannover, DE')
        f.set('boothNo', 'Hall 11 · B42')
        f.set('startsOn', '2027-02-29')
        f.set('endsOn', '2027-03-03')
        f.set('costUsd', '12000')
      })
      expect(badLeap.status).toBe(400)
      expect(badLeap.body.code).toBe('invalid_show_date_range')

      // 2. Create Show 1 (past show so follow-up overdue reminder can also be tested) -> auto-syncs to /checkin/<slug> and HOME page draft
      const created1 = await postJson({ tenantId: tenantA.tenantId, userId: tenantA.ownerId }, (f) => {
        f.set('action', 'create_show')
        f.set('showName', 'Hannover Messe Industrial')
        f.set('cityCountry', 'Hannover, Germany')
        f.set('boothNo', 'Hall 11-B42')
        f.set('startsOn', '2026-04-20')
        f.set('endsOn', '2026-04-24')
        f.set('costUsd', '9500')
      })
      expect(created1.status).toBe(200)
      const show1Id = String(created1.body.showId)
      expect(show1Id).toMatch(/^[0-9a-f-]{36}$/i)
      expect(created1.body.syncedToSite).toBe(true)

      const ws1 = await loadD6ShowsOperationsWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const show1 = ws1.shows.find((s) => s.id === show1Id)
      if (!show1) throw new Error('missing show1')
      expect(show1.startsOn).toBe('2026-04-20')
      expect(show1.endsOn).toBe('2026-04-24')
      expect(show1.boothPageId).toBeTruthy()
      expect(show1.syncedToSiteAt).toBeTruthy()
      expect(show1.boothLandingUrl).toBe(
        `https://t5-d6f7-a.sites.neutral-host.test/checkin/${show1.checkinSlug}?utm_source=booth_qr&utm_campaign=${show1.checkinSlug}`,
      )

      // Verify booth landing page draft contains Hero (with show name, dates, booth) and InquiryForm
      const boothPageRows = await sql<{ route: string; page_type: string; draft_data: { locales: { en: PageData } } }>(
        'SELECT route, page_type, draft_data FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid',
        [tenantA.tenantId, show1.boothPageId],
      )
      expect(boothPageRows[0]?.route).toBe(`/checkin/${show1.checkinSlug}`)
      expect(boothPageRows[0]?.page_type).toBe('CUSTOM')
      const boothBlocks = boothPageRows[0]?.draft_data.locales.en.content ?? []
      expect(boothBlocks.some((b) => b.type === 'Hero' && String(b.props.headline).includes('Hannover Messe Industrial'))).toBe(true)
      expect(boothBlocks.some((b) => b.type === 'InquiryForm')).toBe(true)

      // Verify HOME page draft received the d6-exhibitions-showcase RichText block
      const homeRows = await sql<{ draft_data: { locales: { en: PageData } } }>('SELECT draft_data FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid', [
        tenantA.tenantId,
        tenantA.homePageId,
      ])
      const homeShowcase = homeRows[0]?.draft_data.locales.en.content.find((b) => b.props.id === 'd6-exhibitions-showcase')
      expect(homeShowcase?.type).toBe('RichText')
      expect(JSON.stringify(homeShowcase)).toContain('Hannover Messe Industrial')
      expect(JSON.stringify(homeShowcase)).toContain('Hall 11-B42')
      expect(JSON.stringify(homeShowcase)).toContain('2026-04-20')

      // 3. Lock HOME page as editorId, then create Show 2 as ownerId -> falls back to /exhibitions page cleanly!
      const lockRes = await acquireEditLock(db, { tenantId: tenantA.tenantId, userId: tenantA.editorId }, tenantA.homePageId, 180)
      expect(lockRes.acquired).toBe(true)

      const created2 = await postJson({ tenantId: tenantA.tenantId, userId: tenantA.ownerId }, (f) => {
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
      const show2Id = String(created2.body.showId)

      const exhRows = await sql<{ route: string; draft_data: { locales: { en: PageData } } }>(
        "SELECT route, draft_data FROM page WHERE tenant_id = $1::uuid AND route = '/exhibitions'",
        [tenantA.tenantId],
      )
      expect(exhRows).toHaveLength(1)
      expect(JSON.stringify(exhRows[0]?.draft_data)).toContain('Canton Fair Phase 1')
      expect(JSON.stringify(exhRows[0]?.draft_data)).toContain('Hannover Messe Industrial')

      // 4. Scannable ISO/IEC 18004 QR matrix & GET /api/r3r4/d6-f7?qr=<showId> SVG download endpoint
      const matrix = encodeQrCodeMatrix(show1.boothLandingUrl)
      expect(matrix.size).toBe(17 + 4 * matrix.version)
      expect(matrix.version).toBeGreaterThanOrEqual(4)
      // Top-left, top-right, bottom-left 7x7 finder corners & centers are dark
      expect(matrix.modules[0]?.[0]).toBe(true)
      expect(matrix.modules[3]?.[3]).toBe(true)
      expect(matrix.modules[0]?.[matrix.size - 1]).toBe(true)
      expect(matrix.modules[matrix.size - 1]?.[0]).toBe(true)
      // ISO dark module at (size - 8, 8)
      expect(matrix.modules[matrix.size - 8]?.[8]).toBe(true)

      const standaloneSvg = renderBoothQrSvg(show1.boothLandingUrl, show1.showName)
      expect(standaloneSvg).toContain('<svg xmlns="http://www.w3.org/2000/svg"')
      expect(standaloneSvg).toContain('<path d="M')

      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const qrRes = await GET(new Request(`${ORIGIN}/api/r3r4/d6-f7?qr=${show1Id}`))
      expect(qrRes.status).toBe(200)
      expect(qrRes.headers.get('content-type')).toContain('image/svg+xml')
      expect(await qrRes.text()).toContain('<svg xmlns="http://www.w3.org/2000/svg"')

      // Cross-tenant QR download must return 404
      mocks.session.mockResolvedValue({ tenantId: tenantB.tenantId, userId: tenantB.ownerId })
      const crossQr = await GET(new Request(`${ORIGIN}/api/r3r4/d6-f7?qr=${show1Id}`))
      expect(crossQr.status).toBe(404)

      // 5. Separate Booth Landing Page Visits & Booth Inquiries per show
      const visitorHash1 = 'a'.repeat(64)
      const visitorHash2 = 'b'.repeat(64)
      const visitorHashHome = 'c'.repeat(64)
      await sql('SELECT analytics_event_ensure_partitions()')
      await sql(
        `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, channel, page_path, locale, utm)
         VALUES
           ($1::uuid, 'PAGE_VIEW', $2, 'OTHER', $5, 'en', $8::jsonb),
           ($1::uuid, 'PAGE_VIEW', $3, 'OTHER', $6, 'en', $8::jsonb),
           ($1::uuid, 'PAGE_VIEW', $4, 'DIRECT', '/en', 'en', '{}'::jsonb),
           ($1::uuid, 'PAGE_VIEW', $2, 'OTHER', $7, 'en', '{}'::jsonb)`,
        [
          tenantA.tenantId,
          visitorHash1,
          visitorHash2,
          visitorHashHome,
          `/checkin/${show1.checkinSlug}`,
          `/en/checkin/${show1.checkinSlug}`,
          `/checkin/${String(created2.body.checkinSlug)}`,
          JSON.stringify({ source: 'booth_qr', campaign: show1.checkinSlug }),
        ],
      )

      // Insert 1 direct WEB_FORM inquiry submitted on show1's booth landing page + 1 general homepage inquiry
      await sql(
        `INSERT INTO inquiry (tenant_id, site_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, subject, message, landing_url, utm)
         VALUES
           ($1::uuid, $2::uuid, 'WEB_FORM', 'Qr Scanner Buyer', 'scanner@ industrial.example', 'Scanner Co', 'DE', 'Booth RFQ', 'Scanned QR at booth', $3, $4::jsonb),
           ($1::uuid, $2::uuid, 'WEB_FORM', 'Home Visitor', 'home@visitor.example', 'Home Co', 'DE', 'General RFQ', 'Visited home page', 'https://t5-d6f7-a.sites.neutral-host.test/en', '{}'::jsonb)`.replace(
          'scanner@ industrial.example',
          'scanner@industrial.example',
        ),
        [
          tenantA.tenantId,
          tenantA.siteId,
          `https://t5-d6f7-a.sites.neutral-host.test/checkin/${show1.checkinSlug}?utm_source=booth_qr`,
          JSON.stringify({ source: 'booth_qr', campaign: show1.checkinSlug }),
        ],
      )

      const wsStats = await loadD6ShowsOperationsWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const s1Stats = wsStats.shows.find((s) => s.id === show1Id)
      const s2Stats = wsStats.shows.find((s) => s.id === show2Id)
      expect(s1Stats?.boothVisitsCount).toBe(2)
      expect(s1Stats?.boothInquiriesCount).toBe(1)
      expect(s2Stats?.boothVisitsCount).toBe(1)
      expect(s2Stats?.boothInquiriesCount).toBe(0)

      // 6. Deleting show2's booth page sets booth_page_id = NULL without touching tenant_id (1175 composite FK check)
      const show2BoothPageId = s2Stats?.boothPageId
      expect(show2BoothPageId).toBeTruthy()
      await sql('DELETE FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid', [tenantA.tenantId, show2BoothPageId])
      const afterPageDelete = await sql<{ tenant_id: string; booth_page_id: string | null }>(
        'SELECT tenant_id::text AS tenant_id, booth_page_id::text AS booth_page_id FROM trade_show_event WHERE id = $1::uuid',
        [show2Id],
      )
      expect(afterPageDelete[0]).toEqual({ tenant_id: tenantA.tenantId, booth_page_id: null })
    })
  })

  describe('D6-03 & D6-04: Multi-card batch OCR recognition tagged by show + post-show follow-up checklist & reminders', () => {
    it('parses multi-file vCard / CSV / PNG OCR text & batch text into CARD_OCR leads + tagged TRADE_SHOW inquiries, rejects no-email cards, and manages post-show follow-up checklist', async () => {
      const wsBefore = await loadD6ShowsOperationsWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const show1 = wsBefore.shows.find((s) => s.showName === 'Hannover Messe Industrial')
      if (!show1) throw new Error('missing Hannover Messe Industrial show')

      const vcfContent = [
        'BEGIN:VCARD',
        'VERSION:3.0',
        'FN:Klara Hoffmann',
        'ORG:Hoffmann Antriebstechnik GmbH',
        'TITLE:Head of Procurement',
        'EMAIL;TYPE=WORK:klara.hoffmann@hoffmann-antrieb.example',
        'TEL;TYPE=CELL:+49 511 908877',
        'X-COUNTRY:DE',
        'NOTE:Interested in IP67 stainless actuators (MOQ 300)',
        'END:VCARD',
        'BEGIN:VCARD',
        'VERSION:3.0',
        'FN:Missing Email Visitor',
        'ORG:No Email Card Co',
        'TEL:+49 511 000000',
        'END:VCARD',
      ].join('\n')

      const csvContent = [
        'name,company,email,country,phone,note',
        'Kenji Takahashi,Tokyo Precision Flow KK,k.takahashi@tpflow.example,JP,+81-3-5555-0199,Requested JIS flange catalog',
      ].join('\n')

      const pngBytes = makePngWithTextChunk(
        'Description',
        'Name: Sofia Lindqvist\nCompany: Nordic Valve Systems AB\nEmail: sofia@nordicvalve.example\nCountry: SE\nNote: Sample quote requested',
      )
      const blankPngBytes = makePngWithTextChunk('Software', 'Camera RAW 1.0')

      const batchScan = await postJson({ tenantId: tenantA.tenantId, userId: tenantA.ownerId }, (f) => {
        f.set('action', 'batch_scan_cards')
        f.set('showId', show1.id)
        f.set('countryVerified', 'true')
        f.set('outreachConsent', 'true')
        f.append('cardFiles', new File([vcfContent], 'hannover-day1.vcf', { type: 'text/vcard' }))
        f.append('cardFiles', new File([csvContent], 'hannover-day2.csv', { type: 'text/csv' }))
        f.append('cardFiles', new File([pngBytes], 'card-sofia.png', { type: 'image/png' }))
        f.append('cardFiles', new File([blankPngBytes], 'blurry-blank.png', { type: 'image/png' }))
        f.set('cardBatchText', 'Liam OConnor | Emerald Process Controls Ltd | liam@emeraldcontrols.example | Country: IE | Note: Custom OEMmanifold')
      })

      expect(batchScan.status).toBe(200)
      expect(batchScan.body.importedCount).toBe(4)
      expect(batchScan.body.rejectedCount).toBe(2) // 1 vCard without email + 1 blank PNG without email
      expect(batchScan.body.duplicateSkippedCount).toBe(0)

      // Retry exact same batch -> idempotent via capture_key (0 new leads, 4 duplicateSkippedCount)
      const retryScan = await postJson({ tenantId: tenantA.tenantId, userId: tenantA.ownerId }, (f) => {
        f.set('action', 'batch_scan_cards')
        f.set('showId', show1.id)
        f.set('countryVerified', 'true')
        f.set('outreachConsent', 'true')
        f.append('cardFiles', new File([csvContent], 'hannover-day2.csv', { type: 'text/csv' }))
      })
      expect(retryScan.status).toBe(200)
      expect(retryScan.body.importedCount).toBe(0)
      expect(retryScan.body.duplicateSkippedCount).toBe(1)

      // Verify all 4 leads are tagged with show_id, source_method = 'CARD_OCR', verified country, and created TRADE_SHOW inquiries tagged with show name + booth
      const wsAfterCards = await loadD6ShowsOperationsWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const show1Leads = wsAfterCards.leads.filter((l) => l.showId === show1.id)
      expect(show1Leads).toHaveLength(4)
      expect(show1Leads.every((l) => l.sourceMethod === 'CARD_OCR' && l.showName === 'Hannover Messe Industrial')).toBe(true)
      expect(show1Leads.map((l) => l.buyerCountry).sort()).toEqual(['DE', 'IE', 'JP', 'SE'])

      // Booth inquiries for show1 now equals 1 (earlier WEB_FORM on /checkin/<slug>) + 4 (CARD_OCR leads, not double-counted!) = 5
      const show1Updated = wsAfterCards.shows.find((s) => s.id === show1.id)
      expect(show1Updated?.boothInquiriesCount).toBe(5)

      const showInquiries = await sql<{ subject: string; channel: string }>(
        "SELECT subject, channel FROM inquiry WHERE tenant_id = $1::uuid AND channel = 'TRADE_SHOW'",
        [tenantA.tenantId],
      )
      expect(showInquiries).toHaveLength(4)
      expect(showInquiries.every((inq) => inq.subject.includes('[Trade Show: Hannover Messe Industrial · Hall 11-B42]'))).toBe(true)

      // D6-04: Generate post-show follow-up checklist & due-date reminders for show1 (ended 2026-04-24 -> overdue!)
      const genFollowups = await postJson({ tenantId: tenantA.tenantId, userId: tenantA.ownerId }, (f) => {
        f.set('action', 'generate_show_followups')
        f.set('showId', show1.id)
        f.set('daysAfterShow', '2')
      })
      expect(genFollowups.status).toBe(200)
      expect(genFollowups.body.generatedCount).toBe(4)

      const wsWithTasks = await loadD6ShowsOperationsWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const show1Tasks = wsWithTasks.followupTasks.filter((t) => t.showId === show1.id)
      expect(show1Tasks).toHaveLength(4)
      expect(show1Tasks.every((t) => t.dueOn === '2026-04-26' && t.urgency === 'OVERDUE' && t.priority === 'HIGH')).toBe(true)

      // Complete 1 follow-up task
      const firstTask = show1Tasks[0]
      if (!firstTask) throw new Error('missing follow-up task')
      const completed = await postJson({ tenantId: tenantA.tenantId, userId: tenantA.ownerId }, (f) => {
        f.set('action', 'complete_followup_task')
        f.set('taskId', firstTask.id)
      })
      expect(completed.status).toBe(200)

      const wsAfterComplete = await loadD6ShowsOperationsWorkspace({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const updatedTask = wsAfterComplete.followupTasks.find((t) => t.id === firstTask.id)
      expect(updatedTask?.status).toBe('COMPLETED')
      expect(updatedTask?.completedAt).toBeTruthy()
      expect(updatedTask?.urgency).toBe('COMPLETED')
    })
  })

  describe('F7-01..04: Declared own-list import, per-country rules, warmup & bounce/complaint sender protection, and first-email re-approval', () => {
    it('enforces own-list source declaration, per-country GDPR vs CAN-SPAM rules, warmup daily cap, unsubscribe suppression, bounce/complaint auto-pause, and re-approval on draft edit', async () => {
      // 1. F7-01: Reject scraped / purchased / third-party lists with 400 prohibited_unconsented_list_source
      for (const badSource of ['SCRAPED', 'PURCHASED', 'THIRD_PARTY']) {
        const res = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
          f.set('action', 'import_declared_contacts')
          f.set('declaredSource', badSource)
          f.set('sourceStatement', 'Bought 5000 lighting emails online')
          f.set('explicitOptIn', 'true')
          f.set('contactsText', 'spam@target.example, Target Buyer, Target Co, DE')
        })
        expect(res.status).toBe(400)
        expect(res.body.code).toBe('prohibited_unconsented_list_source')
      }

      // Reject missing/short sourceStatement
      const shortStmt = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'import_declared_contacts')
        f.set('declaredSource', 'OWN_PAST_CUSTOMERS')
        f.set('sourceStatement', 'own')
        f.set('explicitOptIn', 'true')
        f.set('contactsText', 'buyer@past.example, Past Buyer, Past Co, DE')
      })
      expect(shortStmt.status).toBe(400)
      expect(shortStmt.body.code).toBe('source_statement_required')

      // 2. F7-02: Verify deterministic evaluateCountryOutreachRule across strict prior-opt-in countries vs US CAN-SPAM
      const deNoOptIn = evaluateCountryOutreachRule('DE', false)
      expect(deNoOptIn.canSend).toBe(false)
      expect(deNoOptIn.regime).toBe('STRICT_PRIOR_OPT_IN')

      const deOptIn = evaluateCountryOutreachRule('DE', true)
      expect(deOptIn.canSend).toBe(true)
      expect(deOptIn.requiredDeclaration).toMatch(/GDPR|prior opt-in/i)
      expect(deOptIn.requiredDeclaration).toMatch(/unsubscribe/i)

      const vnNoOptIn = evaluateCountryOutreachRule('VN', false)
      expect(vnNoOptIn.canSend).toBe(false)

      const usRule = evaluateCountryOutreachRule('US', false)
      expect(usRule.canSend).toBe(true)
      expect(usRule.regime).toBe('B2B_OPT_OUT_CAN_SPAM')
      expect(usRule.requiredDeclaration).toMatch(/CAN-SPAM/i)
      expect(usRule.requiredDeclaration).toMatch(/postal address/i)

      // Import 2 non-opt-in contacts (1 DE -> blocked by GDPR rule, 1 US -> allowed under CAN-SPAM) + 1 opt-in FR contact -> 2 eligible total!
      const impNoOpt = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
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
      expect(impNoOpt.status).toBe(200)
      expect(impNoOpt.body.importedCount).toBe(2)

      const impOptIn = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'import_declared_contacts')
        f.set('declaredSource', 'OWN_PAST_CUSTOMERS')
        f.set('sourceStatement', 'Signed customer renewal opt-in form Q4 2025')
        f.set('explicitOptIn', 'true')
        f.set('contactsText', 'claire.optin@lyon-fluid.example, Claire Dubois, Lyon Fluid SAS, FR')
      })
      expect(impOptIn.status).toBe(200)
      expect(impOptIn.body.importedCount).toBe(1)

      // 3. F7-03 & F7-04: Warmup daily cap & human confirmation of first email
      expect(computeWarmupDailyCap(1)).toBe(20)
      expect(computeWarmupDailyCap(2)).toBe(50)
      expect(computeWarmupDailyCap(3)).toBe(100)
      expect(computeWarmupDailyCap(4)).toBe(200)
      expect(computeEffectiveDailyCap(80, 1)).toBe(20)
      expect(computeEffectiveDailyCap(35, 2)).toBe(35)

      const seqRes = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'create_sequence')
        f.set('sequenceName', 'Past Buyers 2026 Catalog Update')
        f.set('audienceSource', 'EXISTING_BUYERS')
        f.set('dailySendCap', '80')
        f.set('warmupStage', '1')
        f.set('firstMessageDraft', 'Hello, sharing our updated 2026 stainless valve specification sheet for your engineering team.')
      })
      expect(seqRes.status).toBe(200)
      const seqId = String(seqRes.body.sequenceId)

      const f7BeforeApprove = await loadF7CompliantOutreachWorkspace({ tenantId: tenantB.tenantId, userId: tenantB.ownerId })
      expect(f7BeforeApprove.countryBreakdown.some((c) => c.country === 'DE' && c.blockedCount === 1 && c.eligibleCount === 0)).toBe(true)
      expect(f7BeforeApprove.countryBreakdown.some((c) => c.country === 'US' && c.eligibleCount === 1)).toBe(true)
      expect(f7BeforeApprove.countryBreakdown.some((c) => c.country === 'FR' && c.eligibleCount === 1)).toBe(true)

      const createdSeq = f7BeforeApprove.sequences.find((s) => s.id === seqId)
      expect(createdSeq?.status).toBe('DRAFT')
      expect(createdSeq?.warmupStage).toBe(1)
      expect(createdSeq?.effectiveDailyCap).toBe(20) // capped by stage 1 warmup (min(80, 20) = 20)
      expect(createdSeq?.eligibleContactsCount).toBe(2) // US + FR (DE non-opt-in excluded!)
      expect(createdSeq?.firstEmailPreviewWithFooter).toContain('1-Click Unsubscribe')

      // Cannot activate before human first-message confirmation -> 409
      const preApproveAct = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'toggle_sequence')
        f.set('sequenceId', seqId)
        f.set('status', 'ACTIVE')
      })
      expect(preApproveAct.status).toBe(409)
      expect(preApproveAct.body.code).toBe('first_message_approval_required')

      // Human approves first message -> activation succeeds with 2 eligible enrolled (US + FR)
      const approved = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'approve_sequence_first_message')
        f.set('sequenceId', seqId)
        f.set('confirmFirstMessageApproved', 'true')
      })
      expect(approved.status).toBe(200)

      const act1 = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'toggle_sequence')
        f.set('sequenceId', seqId)
        f.set('status', 'ACTIVE')
      })
      expect(act1.status).toBe(200)

      // F7-04: Editing first_message_draft after approval clears first_message_approved_at, pauses sequence, and requires re-approval!
      const edited = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'update_first_message_draft')
        f.set('sequenceId', seqId)
        f.set('firstMessageDraft', 'Updated copy: 2026 DIN & ANSI valve catalog now available upon request.')
      })
      expect(edited.status).toBe(200)

      const afterEditWs = await loadF7CompliantOutreachWorkspace({ tenantId: tenantB.tenantId, userId: tenantB.ownerId })
      const editedSeq = afterEditWs.sequences.find((s) => s.id === seqId)
      expect(editedSeq?.firstMessageApprovedAt).toBeNull()
      expect(editedSeq?.status).toBe('PAUSED')

      const actWithoutReapprove = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'toggle_sequence')
        f.set('sequenceId', seqId)
        f.set('status', 'ACTIVE')
      })
      expect(actWithoutReapprove.status).toBe(409)
      expect(actWithoutReapprove.body.code).toBe('first_message_approval_required')

      // Re-approve and re-activate
      await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'approve_sequence_first_message')
        f.set('sequenceId', seqId)
        f.set('confirmFirstMessageApproved', 'true')
      })
      expect(
        (
          await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
            f.set('action', 'toggle_sequence')
            f.set('sequenceId', seqId)
            f.set('status', 'ACTIVE')
          })
        ).status,
      ).toBe(200)

      // 4. F7-03: record_unsubscribe adds email to suppression_list and immediately reduces eligible/enrolled from 2 -> 1!
      const unsubRes = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'record_unsubscribe')
        f.set('sequenceId', seqId)
        f.set('email', 'sarah.b2b@texas-controls.example')
      })
      expect(unsubRes.status).toBe(200)

      const afterUnsubWs = await loadF7CompliantOutreachWorkspace({ tenantId: tenantB.tenantId, userId: tenantB.ownerId })
      const afterUnsubSeq = afterUnsubWs.sequences.find((s) => s.id === seqId)
      expect(afterUnsubSeq?.eligibleContactsCount).toBe(1)
      expect(afterUnsubSeq?.enrolledCount).toBe(1)
      expect(afterUnsubSeq?.unsubscribedCount).toBe(1)

      // 5. F7-03: record_bounce_or_complaint (>= 5% bounce rate -> auto-pauses sequence & blocks reactivation!)
      const bounceRes = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'record_bounce_or_complaint')
        f.set('sequenceId', seqId)
        f.set('signalType', 'BOUNCE')
        f.set('bounceDelta', '2')
        f.set('sentSampleCount', '30') // 2 / 30 = 6.67% >= 5%
      })
      expect(bounceRes.status).toBe(200)
      expect(bounceRes.body.autoPaused).toBe(true)

      const pausedByBounceWs = await loadF7CompliantOutreachWorkspace({ tenantId: tenantB.tenantId, userId: tenantB.ownerId })
      const pausedSeq = pausedByBounceWs.sequences.find((s) => s.id === seqId)
      expect(pausedSeq?.status).toBe('PAUSED')
      expect(pausedSeq?.protectionPausedReason).toMatch(/BOUNCE/i)

      // Reactivation blocked while protection_paused_reason is active -> 409 sender_protection_paused
      const blockedReactivate = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'toggle_sequence')
        f.set('sequenceId', seqId)
        f.set('status', 'ACTIVE')
      })
      expect(blockedReactivate.status).toBe(409)
      expect(blockedReactivate.body.code).toBe('sender_protection_paused')

      // Resolve protection hold, then test complaint threshold (>= 1 complaint -> auto-pauses immediately!)
      const resolved = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'resolve_sender_protection')
        f.set('sequenceId', seqId)
        f.set('confirmProtectionResolved', 'true')
        f.set('resolutionNote', 'Removed bounced addresses and verified SPF/DKIM alignment')
      })
      expect(resolved.status).toBe(200)

      expect(
        (
          await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
            f.set('action', 'toggle_sequence')
            f.set('sequenceId', seqId)
            f.set('status', 'ACTIVE')
          })
        ).status,
      ).toBe(200)

      const complaintRes = await postJson({ tenantId: tenantB.tenantId, userId: tenantB.ownerId }, (f) => {
        f.set('action', 'record_bounce_or_complaint')
        f.set('sequenceId', seqId)
        f.set('signalType', 'COMPLAINT')
        f.set('sentSampleCount', '500')
      })
      expect(complaintRes.status).toBe(200)
      expect(complaintRes.body.autoPaused).toBe(true)

      const pausedByComplaint = (await loadF7CompliantOutreachWorkspace({ tenantId: tenantB.tenantId, userId: tenantB.ownerId })).sequences.find(
        (s) => s.id === seqId,
      )
      expect(pausedByComplaint?.status).toBe('PAUSED')
      expect(pausedByComplaint?.protectionPausedReason).toMatch(/COMPLAINT/i)

      // 6. SSR Page markup verification for /customers/trade-shows and /marketing/outreach
      mocks.session.mockResolvedValue({ tenantId: tenantA.tenantId, userId: tenantA.ownerId })
      const d6Html = renderToStaticMarkup(createElement('div', null, await TradeShowsPage()))
      expect(d6Html).toContain('action="/api/r3r4/d6-f7"')
      expect(d6Html).toContain('name="startsOn"')
      expect(d6Html).toContain('name="endsOn"')
      expect(d6Html).toContain('name="cardFiles"')
      expect(d6Html).toContain('Booth Visits')
      expect(d6Html).toContain('Booth Inquiries')
      expect(d6Html).toContain('OVERDUE REMINDER')
      expect(d6Html).not.toContain('min-h-9')

      mocks.session.mockResolvedValue({ tenantId: tenantB.tenantId, userId: tenantB.ownerId })
      const f7Html = renderToStaticMarkup(createElement('div', null, await CompliantOutreachPage()))
      expect(f7Html).toContain('action="/api/r3r4/d6-f7"')
      expect(f7Html).toContain('value="import_declared_contacts"')
      expect(f7Html).toContain('CAN-SPAM')
      expect(f7Html).toContain('GDPR/CASL/PDPA')
      expect(f7Html).toContain('Auto-Paused by Sender Protection')
      expect(f7Html).not.toContain('min-h-9')
    })
  })
})
