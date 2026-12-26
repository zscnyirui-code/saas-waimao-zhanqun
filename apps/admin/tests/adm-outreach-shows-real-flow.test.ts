// ADM-OUTREACH-SHOWS-REAL: outreach batches, own-list import, booth statistics, show publish webhook and Search Console query import, through the real routes and pages on PGlite.
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import SearchPerformancePage from '@/app/analytics/search-performance/page'
import { POST as postOperations } from '@/app/api/r3r4/d6-f7/route'
import { POST as postGrowth } from '@/app/api/r3r4/growth/route'
import TradeShowsPage from '@/app/customers/trade-shows/page'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import CompliantOutreachPage from '@/app/marketing/outreach/page'
import { toPuckData } from '@/editor/puck-data'
import { loadD6ShowsOperationsWorkspace } from '@/server/d6-f7-operations-pg'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'
import { loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'

type Row = Record<string, unknown>
type Session = { readonly tenantId: string; readonly userId: string }
type Fields = Record<string, string>
type Page = (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactNode>

const ORIGIN = 'https://admin.neutral-host.test'
const HOOK_A = 'https://erp-a.example.com/hook'
const HOOK_B = 'https://erp-b.example.com/hook'

let tdb: TestDb
let db: Db
let staticRoot = ''
let live: Session
let liveSiteId = ''
let show: { id: string; slug: string }

/** Addresses the mail provider accepted, in order. */
let mailed: string[] = []
/** Addresses the mail provider refuses at the moment. */
let refused: string[] = []
let hookCalls: { url: string; body: { data?: Row } }[] = []

async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, [...params])).rows
  })
}

async function seedWorkspace(slug: string): Promise<Session> {
  const [t] = await sql(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $1, $1, 'DE', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
    [slug],
  )
  const [u] = await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS id', [`owner@${slug}.example`])
  const session = { tenantId: String(t?.id), userId: String(u?.id) }
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
  return session
}

/** A site whose home page passes the publish checks. */
async function seedPublishableSite(session: Session, slug: string): Promise<string> {
  const [site] = await sql(
    "INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en'], 'DRAFT') RETURNING id::text AS id",
    [session.tenantId],
  )
  const siteId = String(site?.id)
  await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
    `${slug}.sites.neutral-host.test`,
    session.tenantId,
    siteId,
  ])
  const repos = createPgDatabaseRepositories(db)
  const draft = await repos.createDraftFactInDb({
    tenantId: session.tenantId,
    userId: session.userId,
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'employee_count',
    origin: 'OWNER_INPUT',
    value: { t: 'number', n: 210 },
  } as Parameters<typeof repos.createDraftFactInDb>[0])
  const { confirmed } = await repos.confirmFactInDb({ tenantId: session.tenantId, actor: { type: 'USER', id: session.userId }, factId: draft.id })
  const page: PageData = {
    root: { props: { title: 'Acme Industrial Export', description: 'Precision industrial valves and actuators' } },
    content: [
      { type: 'Hero', props: { id: 'hero-home', _v: 1, headline: 'Acme', subheadline: 'Valves', media: { kind: 'none' }, align: 'start' } },
      { type: 'FactoryStats', props: { id: 'stats-home', _v: 1, title: 'Capacity', items: [{ label: 'Team', value: { $fact: confirmed.id } }] } },
      {
        type: 'InquiryForm',
        props: {
          id: 'form-home',
          _v: 1,
          title: 'Request a quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send RFQ',
          consentText: 'We process your contact details solely to respond to your inquiry.',
          successMessage: 'Thank you. We will reply within 1 business day.',
        },
      },
    ],
  }
  const home = await createHomeDraft(db, session, siteId, 'en', page)
  const saved = await saveDraft(db, session, {
    pageId: home.pageId,
    locale: 'en',
    baseVersion: home.draftVersion,
    data: toPuckData(page),
    requiredBlockIds: requiredBlockIdsOf(page),
  })
  if (!saved.ok) throw new Error('fixture: home draft was not saved')
  return siteId
}

function send(route: typeof postOperations, session: Session, fields: Fields, accept: string): Promise<Response> {
  mocks.session.mockResolvedValue(session)
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  const api = route === postGrowth ? 'growth' : 'd6-f7'
  return route(new Request(`${ORIGIN}/api/r3r4/${api}`, { method: 'POST', headers: { origin: ORIGIN, accept }, body: form }))
}

async function postJson(route: typeof postOperations, session: Session, fields: Fields): Promise<{ status: number; body: Row }> {
  const res = await send(route, session, fields, 'application/json')
  return { status: res.status, body: (await res.json()) as Row }
}

async function openPage(page: unknown, session: Session, searchParams: Record<string, string> = {}): Promise<string> {
  mocks.session.mockResolvedValue(session)
  return renderToStaticMarkup(createElement('div', null, await (page as Page)({ searchParams: Promise.resolve(searchParams) })))
}

/** Submits the page's own form as a browser does and returns the page the browser lands on. */
async function submit(route: typeof postOperations, page: unknown, returnTo: string, session: Session, fields: Fields): Promise<string> {
  const res = await send(route, session, { ...fields, returnTo }, 'text/html')
  expect(res.status).toBe(303)
  const target = new URL(res.headers.get('location') ?? '', ORIGIN)
  expect(target.pathname).toBe(returnTo)
  return openPage(page, session, Object.fromEntries(target.searchParams))
}

/** Text of the banners (role alert or status) on a page. */
function banners(html: string): string {
  return [...html.matchAll(/<(\w+)[^>]*\brole="(?:alert|status)"[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => (m[2] ?? '').replace(/<[^>]+>/g, ' ')).join('\n')
}

function shownCount(html: string, attribute: string): number | null {
  const text = new RegExp(`<[^>]*\\b${attribute}(?:="[^"]*")?[^>]*>([^<]*)<`).exec(html)?.[1]
  const digits = /\d+/.exec(text ?? '')?.[0]
  return digits === undefined ? null : Number(digits)
}

beforeAll(async () => {
  process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64') // webhook signing secrets are stored encrypted
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
  staticRoot = await mkdtemp(path.join(os.tmpdir(), 'adm-outreach-shows-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
  vi.stubEnv('SESSION_SECRET', 'test-outreach-shows-session-secret-32chars')
  vi.stubEnv('RESEND_API_KEY', ['test', 'resend', 'stub'].join('-'))
  resetDefaultStorefrontPublishBundle()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; data?: Row }
      if (url === 'https://api.resend.com/emails') {
        const to = String(body.to?.[0])
        if (refused.includes(to)) return new Response(JSON.stringify({ message: 'refused' }), { status: 422 })
        mailed.push(to)
        return new Response(JSON.stringify({ id: `mail-${mailed.length}` }), { status: 200 })
      }
      if (url === HOOK_A || url === HOOK_B) {
        hookCalls.push({ url, body })
        return new Response('ok', { status: 200 })
      }
      throw new Error(`unexpected outside call: ${url}`)
    }),
  )

  live = await seedWorkspace('outreach-shows-live')
  liveSiteId = await seedPublishableSite(live, 'outreach-shows-live')
  const created = await postJson(postOperations, live, {
    action: 'create_show',
    showName: 'Hannover Messe',
    cityCountry: 'Hannover, DE',
    boothNo: 'Hall 11-B42',
    startsOn: '2026-04-20',
    endsOn: '2026-04-24',
    costUsd: '9500',
  })
  if (created.body.syncedToSite !== true) throw new Error(`fixture: show was not published: ${JSON.stringify(created.body)}`)
  show = { id: String(created.body.showId), slug: String(created.body.checkinSlug) }
}, 120_000)

beforeEach(() => {
  mailed = []
  refused = []
  hookCalls = []
})

afterAll(async () => {
  resetDefaultStorefrontPublishBundle()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await tdb?.close()
  await rm(staticRoot, { recursive: true, force: true })
})

describe('F7-03: Send Next Capped Batch', () => {
  const ANNA = 'anna@buyer-one.example'
  const BEN = 'ben@buyer-two.example'
  const CARL = 'carl@buyer-three.example'

  /** A workspace with three past customers in the US and an approved sequence with a cap of 2 a day. */
  async function readySequence(slug: string): Promise<{ session: Session; sequenceId: string }> {
    const session = await seedWorkspace(slug)
    await sql(
      `INSERT INTO company_profile (tenant_id, legal_names, registered_address) VALUES ($1::uuid, '{}'::jsonb, 'Industriestrasse 42, Hannover')
       ON CONFLICT (tenant_id) DO UPDATE SET registered_address = EXCLUDED.registered_address`,
      [session.tenantId],
    )
    const imported = await postJson(postOperations, session, {
      action: 'import_declared_contacts',
      declaredSource: 'OWN_PAST_CUSTOMERS',
      sourceStatement: 'Invoiced customers from our own ERP',
      explicitOptIn: 'true',
      contactsText: [`${ANNA}, Anna, One Inc, US`, `${BEN}, Ben, Two Inc, US`, `${CARL}, Carl, Three Inc, US`].join('\n'),
    })
    expect(imported.body.importedCount).toBe(3)
    const created = await postJson(postOperations, session, {
      action: 'create_sequence',
      sequenceName: 'Catalog update',
      audienceSource: 'EXISTING_BUYERS',
      dailySendCap: '2',
      warmupStage: '1',
      firstMessageDraft: 'Hello, our updated valve catalog is available on request.',
    })
    const sequenceId = String(created.body.sequenceId)
    const approved = await postJson(postOperations, session, {
      action: 'approve_sequence_first_message',
      sequenceId,
      confirmFirstMessageApproved: 'true',
    })
    expect(approved.status).toBe(200)
    return { session, sequenceId }
  }

  const click = (session: Session, sequenceId: string) => postJson(postOperations, session, { action: 'send_approved_outreach', sequenceId })
  const clickOnPage = (session: Session, sequenceId: string) =>
    submit(postOperations, CompliantOutreachPage, '/marketing/outreach', session, { action: 'send_approved_outreach', sequenceId })

  async function sentCount(sequenceId: string): Promise<unknown> {
    return (await sql('SELECT sent_count FROM outreach_sequence WHERE id = $1::uuid', [sequenceId]))[0]?.sent_count
  }

  /** Makes everything recorded so far older by some hours. The log is append-only, so the table owner lifts that for this one step. */
  async function passHours(session: Session, hours: number): Promise<void> {
    await tdb.admin.transaction(async (tx) => {
      for (const table of ['audit_log', 'outreach_sequence']) {
        await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
        await tx.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`)
      }
      await tx.query('UPDATE audit_log SET created_at = created_at - make_interval(hours => $2::int) WHERE tenant_id = $1::uuid', [session.tenantId, hours])
      await tx.query('UPDATE outreach_sequence SET last_dispatched_at = last_dispatched_at - make_interval(hours => $2::int) WHERE tenant_id = $1::uuid', [
        session.tenantId,
        hours,
      ])
      for (const table of ['audit_log', 'outreach_sequence']) {
        await tx.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`)
        await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
      }
    })
  }

  it('mails two people on a day with a cap of 2, however often the button is pressed', async () => {
    const { session, sequenceId } = await readySequence('outreach-cap')
    const first = await click(session, sequenceId)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ deliveredCount: 2, sentCount: 2 })
    expect(mailed).toHaveLength(2)

    for (let press = 2; press <= 3; press++) {
      const again = await click(session, sequenceId)
      expect(mailed).toHaveLength(2)
      expect(again.status).toBe(429)
      expect(again.body).toMatchObject({ code: 'daily_send_cap_reached', pendingCount: 1 })
    }
    expect(new Set(mailed).size).toBe(2)
    expect(await sentCount(sequenceId)).toBe(2)
  })

  it('says the cap is reached, mails only the third person after 24 hours, then says everyone has the mail', async () => {
    const { session, sequenceId } = await readySequence('outreach-days')
    await clickOnPage(session, sequenceId)
    const firstDay = [...mailed]
    expect(firstDay).toHaveLength(2)

    const capped = banners(await clickOnPage(session, sequenceId))
    expect(mailed).toEqual(firstDay)
    expect(capped).toMatch(/daily (send )?(cap|limit)/i)
    expect(capped).toMatch(/after 24 hours/i)
    expect(capped).not.toMatch(/compliance gate/i)

    // The cap covers any 24 hours, not a calendar day: 23 hours later nobody else may be mailed yet.
    await passHours(session, 23)
    const early = await click(session, sequenceId)
    expect(early.status).toBe(429)
    expect(early.body.code).toBe('daily_send_cap_reached')
    expect(mailed).toEqual(firstDay)
    expect(await sentCount(sequenceId)).toBe(2)

    await passHours(session, 1)
    await clickOnPage(session, sequenceId)
    expect([...mailed].sort()).toEqual([ANNA, BEN, CARL])

    const done = banners(await clickOnPage(session, sequenceId))
    expect(mailed).toHaveLength(3)
    expect(done).toMatch(/already (received|been sent|got)/i)
    expect(done).not.toMatch(/compliance gate/i)
    const refusal = await click(session, sequenceId)
    expect(refusal.status).toBe(422)
    expect(refusal.body.code).toBe('all_recipients_already_sent')
    expect(mailed).toHaveLength(3)
    expect(await sentCount(sequenceId)).toBe(3)

    const log = await sql('SELECT metadata::text AS metadata FROM audit_log WHERE tenant_id = $1::uuid', [session.tenantId])
    for (const email of [ANNA, BEN, CARL]) expect(JSON.stringify(log)).not.toContain(email)
  })

  it('mails nobody twice when the button is pressed twice at the same moment', async () => {
    const { session, sequenceId } = await readySequence('outreach-double')
    await Promise.all([click(session, sequenceId), click(session, sequenceId)])
    expect(mailed).toHaveLength(2)
    expect(new Set(mailed).size).toBe(2)
    expect(await sentCount(sequenceId)).toBe(2)
  })

  it('keeps a person due when the mail provider refused the mail', async () => {
    const { session, sequenceId } = await readySequence('outreach-refused')
    refused = [ANNA, CARL]
    expect((await click(session, sequenceId)).body.deliveredCount).toBe(1)
    expect(mailed).toEqual([BEN])

    refused = []
    const retry = await click(session, sequenceId)
    expect(retry.status).toBe(200)
    expect(mailed).toHaveLength(2)
    expect(mailed.filter((email) => email === BEN)).toHaveLength(1)
    expect(await sentCount(sequenceId)).toBe(2)
  })

  it('does not count what another workspace sent to the same people', async () => {
    const one = await readySequence('outreach-ws-one')
    const two = await readySequence('outreach-ws-two')
    await click(one.session, one.sequenceId)
    const other = await click(two.session, two.sequenceId)
    expect(other.status).toBe(200)
    expect(other.body.deliveredCount).toBe(2)
    expect((await click(two.session, one.sequenceId)).status).toBe(404)
    expect(mailed).toHaveLength(4)
  })
})

describe('F7-01: importing an own list', () => {
  async function importList(slug: string, rows: readonly string[]) {
    const session = await seedWorkspace(slug)
    const html = await submit(postOperations, CompliantOutreachPage, '/marketing/outreach', session, {
      action: 'import_declared_contacts',
      declaredSource: 'OWN_PAST_CUSTOMERS',
      sourceStatement: 'Invoiced customers from our own ERP',
      explicitOptIn: 'true',
      contactsText: ['email,name,company,country', ...rows].join('\n'),
    })
    const [stored] = await sql('SELECT count(*)::int AS n FROM outreach_declared_contact WHERE tenant_id = $1::uuid', [session.tenantId])
    return { html, stored: Number(stored?.n) }
  }

  it('shows how many rows were imported and how many were rejected', async () => {
    const { html, stored } = await importList('import-mixed', [
      'klara@werk.example,Klara,Werk GmbH,DE',
      'jonas@pumpen.example,Jonas,Pumpen GmbH,Germany',
      'no address here,Mia,Mia GmbH,DE',
    ])
    expect(stored).toBeGreaterThanOrEqual(1)
    expect(shownCount(html, 'data-outreach-imported')).toBe(stored)
    expect(shownCount(html, 'data-outreach-rejected')).toBe(3 - stored)
  })

  it('shows the rejected rows when none could be imported', async () => {
    const { html, stored } = await importList('import-none', ['no address here,Mia,Mia GmbH,DE', 'nor here,Tom,Tom GmbH,DE'])
    expect(stored).toBe(0)
    expect(shownCount(html, 'data-outreach-imported')).toBe(0)
    expect(shownCount(html, 'data-outreach-rejected')).toBe(2)
  })
})

describe('D6-02: booth page statistics', () => {
  it('counts web inquiries and card leads separately', async () => {
    for (const name of ['Lena', 'Otto']) {
      const lead = await postJson(postOperations, live, {
        action: 'create_show_lead',
        showId: show.id,
        buyerName: name,
        buyerCompany: `${name} GmbH`,
        buyerEmail: `${name.toLowerCase()}@card-lead.example`,
      })
      expect(lead.status).toBe(200)
    }
    await sql(
      `INSERT INTO inquiry (tenant_id, site_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, subject, message, landing_url)
       VALUES ($1::uuid, $2::uuid, 'WEB_FORM', 'Web Buyer', 'web@buyer.example', 'Web Co', 'DE', 'RFQ', 'From the booth page', $3)`,
      [live.tenantId, liveSiteId, `/checkin/${show.slug}`],
    )

    mocks.session.mockResolvedValue(live)
    const stats = (await loadD6ShowsOperationsWorkspace(live)).shows.find((s) => s.id === show.id)
    expect(stats).toMatchObject({ boothInquiriesCount: 1, leadsCount: 2 })
    const html = await openPage(TradeShowsPage, live)
    expect(html).toMatch(/Booth Inquiries: 1</)
    expect(html).toContain('2 card leads')
  })
})

describe('G6-03: Sync Show Block & Booth Page', () => {
  it('tells the workspace webhook about the published release once, and no other workspace', async () => {
    const other = await seedWorkspace('outreach-shows-other')
    for (const [session, targetUrl] of [
      [live, HOOK_A],
      [other, HOOK_B],
    ] as const) {
      expect((await postJson(postGrowth, session, { action: 'create_webhook', targetUrl, subscribedEvents: 'site.published' })).status).toBe(201)
    }

    const synced = await postJson(postOperations, live, { action: 'sync_show_to_site', showId: show.id })
    expect(synced.body.syncedToSite).toBe(true)
    expect(synced.body.releaseId).toBeTruthy()

    const published = async () => (await loadG6OpenApiWorkspace(live as never)).deliveries.filter((d) => d.eventType === 'site.published')
    await vi.waitFor(async () => expect((await published()).map((d) => d.deliveryStatus)).toEqual(['DELIVERED']), { timeout: 5_000, interval: 100 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await published()).toHaveLength(1)
    expect(hookCalls.map((c) => c.url)).toEqual([HOOK_A])
    expect(hookCalls[0]?.body.data?.releaseId).toBe(synced.body.releaseId)
  }, 30_000)
})

describe('G5-01: Search Console Queries export', () => {
  const PATH = '/analytics/search-performance'
  const HEADER = 'Top queries,Clicks,Impressions,CTR,Position'
  const importCsv = (lines: readonly string[], fields: Fields = {}) =>
    submit(postGrowth, SearchPerformancePage, PATH, live, { action: 'import_search_csv', csvText: lines.join('\n'), ...fields })
  const stored = (query: string) =>
    sql(
      'SELECT page_path, clicks, impressions, avg_position_tenths FROM search_query_metric WHERE tenant_id = $1::uuid AND query_text LIKE $2 ORDER BY query_text',
      [live.tenantId, `${query}%`],
    )

  it('offers the live pages under "Page these queries belong to"', async () => {
    const html = await openPage(SearchPerformancePage, live)
    const id = /<label[^>]*for="([^"]+)"[^>]*>[^<]*Page these queries belong to/.exec(html)?.[1]
    expect(id).toBeTruthy()
    const select = [...html.matchAll(/<select[^>]*>[\s\S]*?<\/select>/g)].map((m) => m[0]).find((s) => s.includes(`id="${id}"`)) ?? ''
    expect(select).toContain('name="defaultPagePath"')
    expect(select).toMatch(/<option[^>]*value="\/"/)
    expect(select).toContain(`value="/checkin/${show.slug}"`)
  })

  it('stores the queries for the chosen page', async () => {
    const html = await importCsv([HEADER, 'steel ball valve,8,420,1.9%,7.4', 'steel gate valve,3,90,3.33%,12.1'], { defaultPagePath: `/checkin/${show.slug}` })
    expect(banners(html)).toBe('')
    expect(await stored('steel')).toEqual([
      { page_path: `/checkin/${show.slug}`, clicks: 8, impressions: 420, avg_position_tenths: 74 },
      { page_path: `/checkin/${show.slug}`, clicks: 3, impressions: 90, avg_position_tenths: 121 },
    ])
  })

  it('uses the chosen page only for rows without a page of their own', async () => {
    await importCsv(['Top queries,Page,Clicks,Impressions,CTR,Position', 'brass own page,/,2,50,4%,5', 'brass without page,,1,40,2.5%,9'], {
      defaultPagePath: `/checkin/${show.slug}`,
    })
    expect((await stored('brass')).map((r) => r.page_path)).toEqual(['/', `/checkin/${show.slug}`])
  })

  it('asks for the page when none was chosen and stores nothing', async () => {
    const res = await postJson(postGrowth, live, { action: 'import_search_csv', csvText: [HEADER, 'copper valve,1,10,10%,4'].join('\n') })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('missing_query_page')
    expect(banners(await importCsv([HEADER, 'copper valve,1,10,10%,4']))).toContain('Page these queries belong to')
    expect(await stored('copper')).toEqual([])
  })

  it('still stops at a bad row and names its line', async () => {
    const html = await importCsv([HEADER, 'zinc valve,1,10,10%,4', 'zinc pump,20,10,200%,4'], { defaultPagePath: '/' })
    expect(banners(html)).toContain('Line 3:')
    expect(banners(html)).toContain('clicks cannot exceed impressions')
    expect(await stored('zinc')).toEqual([])
  })
})
