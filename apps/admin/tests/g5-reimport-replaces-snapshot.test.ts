// G5-01 / G5-03: a newer Search Console export replaces what was known about the same query and page. A page that is indexed again
// must stop being reported as an anomaly, and importing one file twice must not double the figures.
import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import SearchPerformancePage from '@/app/analytics/search-performance/page'
import { POST } from '@/app/api/r3r4/growth/route'
import { loadG5SearchWorkspace } from '@/server/r3r4-growth-store'

const ORIGIN = 'http://admin.test'
const PAGE = '/analytics/search-performance'
type Session = { tenantId: string; userId: string }
let tdb: TestDb
let a: Session
let b: Session
let viewer: Session
/** Two workspaces with a published site, so that /contact is a page of theirs. */
let c: Session
let d: Session

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}

async function member(tenantId: string, name: string, role: string): Promise<Session> {
  const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`${name}@example.test`])
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,$3,'ACTIVE')", [tenantId, String(u?.id), role])
  return { tenantId, userId: String(u?.id) }
}

async function seed(slug: string): Promise<Session> {
  const [t] = await sql(
    "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$1,$1,'SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
    [slug],
  )
  return member(String(t?.id), `${slug}-owner`, 'OWNER')
}

/** One live release of an empty site: enough for the pages every published site has, such as /contact. */
async function publishSite({ tenantId, userId }: Session) {
  const [site] = await sql('INSERT INTO site (tenant_id) VALUES ($1::uuid) RETURNING id::text AS id', [tenantId])
  const [release] = await sql(
    `INSERT INTO site_release (tenant_id,site_id,settings_snapshot,change_summary,published_by) VALUES ($1,$2,'{"schemaVersion":1}','[]',$3) RETURNING id::text AS id`,
    [tenantId, site?.id, userId],
  )
  await tdb.admin.transaction(async (tx) => {
    // The publish pipeline is not under test: only the stored "this release is live" state.
    for (const table of ['site_release', 'site']) await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    await tx.query('SET LOCAL ROLE app_platform')
    const report = await tx.query<{ id: string }>(
      "INSERT INTO qa_report (tenant_id,release_id,checker_version) VALUES ($1,$2,'test') RETURNING id::text AS id",
      [tenantId, release?.id],
    )
    await tx.query("UPDATE site_release SET status='LIVE',published_at=now(),qa_report_id=$2,storage_prefix=$3,content_hash=repeat('a',64) WHERE id=$1", [
      release?.id,
      report.rows[0]?.id,
      `releases/${tenantId}/${String(release?.id)}/`,
    ])
    await tx.query('UPDATE site SET current_release_id=$1 WHERE id=$2', [release?.id, site?.id])
    await tx.query('RESET ROLE')
    for (const table of ['site_release', 'site']) await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
  })
}

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  a = await seed('g5-again-a')
  b = await seed('g5-again-b')
  viewer = await member(a.tenantId, 'g5-again-viewer', 'VIEWER')
  c = await seed('g5-again-c')
  d = await seed('g5-again-d')
  await publishSite(c)
  await publishSite(d)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})
beforeEach(async () => {
  await sql('DELETE FROM search_query_metric')
})

async function send(session: Session, fields: Record<string, string>) {
  mocks.session.mockResolvedValue(session)
  const form = new FormData()
  for (const [k, v] of Object.entries({ returnTo: PAGE, ...fields })) form.set(k, v)
  const res = await POST(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { accept: 'text/html', origin: ORIGIN }, body: form }))
  return res.headers.get('location')
}
const importCsv = (session: Session, lines: readonly string[], searchEngine = 'GOOGLE') =>
  send(session, { action: 'import_search_csv', searchEngine, csvText: lines.join('\n') })
const OK = `${ORIGIN}${PAGE}`
const known = async (session: Session) =>
  (await loadG5SearchWorkspace(session as never))
    .map((r) => `${r.searchEngine} ${r.queryText} ${r.pagePath} ${r.indexingStatus} ${r.clicks}/${r.impressions}`)
    .sort()

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return isValidElement(node) ? textOf((node.props as { children?: unknown }).children) : ''
}
async function pageText(session: Session) {
  mocks.session.mockResolvedValue(session)
  return textOf(await SearchPerformancePage({ searchParams: Promise.resolve({}) }))
}

// Paths reported as 404 can be recorded without a published site, which keeps the fixture small.
const HEADER = 'Top queries,Page,Clicks,Impressions,CTR,Position,Reason'
const row = (query: string, page: string, clicks: number, impressions: number, reason = 'Not found (404)') =>
  `${query},https://shop.test${page},${clicks},${impressions},,5,${reason}`

it('importing the same export twice leaves one row per query and page', async () => {
  const file = [HEADER, row('led panel', '/old-a', 1, 100), row('led tube', '/old-b', 2, 80)]
  expect(await importCsv(a, file)).toBe(OK)
  expect(await importCsv(a, file)).toBe(OK)
  expect(await known(a)).toEqual(['GOOGLE led panel /old-a NOT_FOUND_404 1/100', 'GOOGLE led tube /old-b NOT_FOUND_404 2/80'])
  const page = await pageText(a)
  expect(page).toContain('Recorded Queries: 2')
  expect(page).toContain('Indexing Anomalies: 2')
  expect(page).toContain('Low CTR (≥10 impr, <4%): 2')
})

it('next week’s export replaces the figures of the same query and page and keeps every other row', async () => {
  await importCsv(a, [HEADER, row('led panel', '/old-a', 1, 100), row('led tube', '/old-b', 2, 80)])
  await importCsv(a, [HEADER, row('led panel', '/old-a', 1, 100), row('led panel', '/old-c', 0, 9)], 'BING')
  await importCsv(b, [HEADER, row('led panel', '/old-a', 7, 70)])

  expect(await importCsv(a, [HEADER, row('led panel', '/old-a', 30, 300)])).toBe(OK)

  expect(await known(a)).toEqual([
    'BING led panel /old-a NOT_FOUND_404 1/100',
    'BING led panel /old-c NOT_FOUND_404 0/9',
    'GOOGLE led panel /old-a NOT_FOUND_404 30/300',
    'GOOGLE led tube /old-b NOT_FOUND_404 2/80',
  ])
  // The other workspace holds the same query and page, and nothing of it moves.
  expect(await known(b)).toEqual(['GOOGLE led panel /old-a NOT_FOUND_404 7/70'])
})

it('a page that is indexed again is no longer reported as an indexing anomaly', async () => {
  // /contact is part of every published site; the fixture publishes one for this case only.
  await publishSite(a)
  await importCsv(a, ['URL,Reason', 'https://shop.test/contact,Excluded by noindex tag'])
  expect(await pageText(a)).toContain('Indexing Anomalies: 1')

  expect(await importCsv(a, ['URL,Reason', 'https://shop.test/contact,Submitted and indexed'])).toBe(OK)
  expect(await known(a)).toEqual(['GOOGLE (page indexing) /contact INDEXED 0/0'])
  const page = await pageText(a)
  expect(page).toContain('Indexing Anomalies: 0')
  expect(page).not.toContain('Indexing anomaly (BLOCKED_NOINDEX)')
})

it('a figure corrected by hand replaces the earlier one', async () => {
  const entry = { action: 'seed_search_queries', queryText: 'led panel', pagePath: '/old-a', indexingStatus: 'NOT_FOUND_404' }
  expect(await send(a, { ...entry, impressions: '1000', clicks: '1' })).toBe(OK)
  expect(await send(a, { ...entry, impressions: '100', clicks: '10' })).toBe(OK)
  expect(await known(a)).toEqual(['GOOGLE led panel /old-a NOT_FOUND_404 10/100'])
})

it('a refused import changes nothing that was known before', async () => {
  await importCsv(a, [HEADER, row('led panel', '/old-a', 1, 100)])
  const before = await known(a)
  expect(await importCsv(viewer, [HEADER, row('led panel', '/old-a', 9, 900)])).toBe(`${OK}?error=forbidden_viewer_mutation`)
  expect(await importCsv(a, [HEADER, row('led panel', '/old-a', 9, 900), row('led tube', '/never-published', 1, 10, 'Indexed')])).toBe(
    `${OK}?error=unverified_page_path&line=3`,
  )
  expect(await known(a)).toEqual(before)
})

// Search Console exports the figures of a page ("Pages") and its indexing problem in two separate files. Neither file says anything
// about what the other one holds.
const pagesExport = (clicks: number, impressions: number) => [
  'Top pages,Clicks,Impressions,CTR,Position',
  `https://shop.test/contact,${clicks},${impressions},,8.2`,
]
const indexingExport = (reason: string) => ['URL,Reason', `https://shop.test/contact,${reason}`]
const PROBLEM = 'Crawled - currently not indexed'

/** What the page tells about /contact, whatever the rows are called: every figure shown, the two counters and the two kinds of advice. */
async function contactOnPage(session: Session) {
  const text = await pageText(session)
  return {
    figures: [...text.matchAll(/(\d+) impr · (\d+) clicks/g)].map((m) => `${m[2]}/${m[1]}`).filter((f) => f !== '0/0'),
    anomalies: /Indexing Anomalies: (\d+)/.exec(text)?.[1],
    lowCtr: /Low CTR \(≥10 impr, <4%\): (\d+)/.exec(text)?.[1],
    lowCtrAdvice: text.split('Low CTR (<4.0%): refine page meta title').length - 1,
    problemAdvice: text.split('Indexing anomaly (CRAWLED_NOT_INDEXED)').length - 1,
  }
}
const seen = (figure: string, problem: boolean) => ({
  figures: [figure],
  anomalies: problem ? '1' : '0',
  lowCtr: '1',
  lowCtrAdvice: 1,
  problemAdvice: problem ? 1 : 0,
})

/** A row as it was stored before the two kinds were told apart: both carried the label "(page indexing)". */
const storedEarlier = (session: Session, status: string, clicks: number, impressions: number) =>
  sql(
    `INSERT INTO search_query_metric (tenant_id,search_engine,query_text,page_path,indexing_status,telemetry_provenance,impressions,clicks)
     VALUES ($1::uuid,'GOOGLE','(page indexing)','/contact',$2,'MANUAL_IMPORT_CSV',$3,$4)`,
    [session.tenantId, status, impressions, clicks],
  )

it.each([
  ['Pages first, indexing second', [pagesExport(5, 900), indexingExport(PROBLEM)]],
  ['indexing first, Pages second', [indexingExport(PROBLEM), pagesExport(5, 900)]],
])('the figures of a page and its indexing problem both stay: %s', async (_order, files) => {
  await importCsv(d, pagesExport(1, 50))
  const other = await known(d)
  for (const file of files) expect(await importCsv(c, file)).toBe(OK)
  expect(await contactOnPage(c)).toEqual(seen('5/900', true))
  expect(await known(d)).toEqual(other)
})

it('each kind of export replaces only its own earlier rows', async () => {
  for (const file of [pagesExport(5, 900), indexingExport(PROBLEM), pagesExport(5, 900), indexingExport(PROBLEM)]) {
    expect(await importCsv(c, file)).toBe(OK)
  }
  expect(await contactOnPage(c)).toEqual(seen('5/900', true))
  expect(await importCsv(c, pagesExport(12, 1000))).toBe(OK)
  expect(await contactOnPage(c)).toEqual(seen('12/1000', true))
  expect(await importCsv(c, indexingExport('Submitted and indexed'))).toBe(OK)
  expect(await contactOnPage(c)).toEqual(seen('12/1000', false))
})

it('page figures stored under the old label survive an indexing import and are replaced by the next Pages import', async () => {
  await storedEarlier(c, 'INDEXED', 5, 900)
  await storedEarlier(d, 'INDEXED', 5, 900)
  expect(await importCsv(c, indexingExport(PROBLEM))).toBe(OK)
  expect(await contactOnPage(c)).toEqual(seen('5/900', true))
  expect(await importCsv(c, pagesExport(12, 1000))).toBe(OK)
  expect(await contactOnPage(c)).toEqual(seen('12/1000', true))
  expect(await contactOnPage(d)).toEqual(seen('5/900', false))
})

it('an indexing problem stored under the old label survives a Pages import and is cleared by the next indexing import', async () => {
  await storedEarlier(c, 'CRAWLED_NOT_INDEXED', 0, 0)
  expect(await importCsv(c, pagesExport(5, 900))).toBe(OK)
  expect(await contactOnPage(c)).toEqual(seen('5/900', true))
  expect(await importCsv(c, indexingExport('Submitted and indexed'))).toBe(OK)
  expect(await contactOnPage(c)).toEqual(seen('5/900', false))
})

it('figures that had piled up under the old label are shown once after the next Pages import', async () => {
  for (const clicks of [4, 5]) await storedEarlier(c, 'INDEXED', clicks, 900)
  await storedEarlier(c, 'CRAWLED_NOT_INDEXED', 0, 0)
  expect(await importCsv(c, pagesExport(12, 1000))).toBe(OK)
  expect(await contactOnPage(c)).toEqual(seen('12/1000', true))
})
