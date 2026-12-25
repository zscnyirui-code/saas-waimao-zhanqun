import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import SearchPerformancePage from '@/app/analytics/search-performance/page'
import { POST as postGrowth } from '@/app/api/r3r4/growth/route'
import { loadG5SearchWorkspace } from '@/server/r3r4-growth-store'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

const ORIGIN = 'http://admin.test'
let tdb: TestDb
let session: { tenantId: string; userId: string }

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  const [t] = await sql(
    "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('g5-real','G5','G5','SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
  )
  const [u] = await sql("INSERT INTO user_account (email,display_name) VALUES ('g5-real@example.test','g5') RETURNING id::text AS id")
  session = { tenantId: String(t?.id), userId: String(u?.id) }
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [session.tenantId, session.userId])
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

async function importCsv(fields: Record<string, string>) {
  mocks.session.mockResolvedValue(session)
  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'import_search_csv', returnTo: '/analytics/search-performance', ...fields })) form.set(k, v)
  return postGrowth(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { accept: 'text/html', origin: ORIGIN }, body: form }))
}

// A 404 path is recordable without a published site, which keeps the fixture small.
const notFoundRows = (n: number) => Array.from({ length: n }, (_, i) => `https://shop.test/old-${i},Not found (404)`)

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return isValidElement(node) ? textOf((node.props as { children?: unknown }).children) : ''
}

it('takes a full-size indexing export (URL, Last crawled) with the reason chosen on the form', async () => {
  const csv = ['URL,Last crawled', ...Array.from({ length: 300 }, (_, i) => `https://shop.test/gone-${i},2026-12-01`)].join('\n')
  const res = await importCsv({ csvText: csv, defaultIndexingStatus: 'NOT_FOUND_404' })
  expect(res.headers.get('location')).toBe(`${ORIGIN}/analytics/search-performance`)
  const [row] = await sql("SELECT count(*)::int AS n FROM search_query_metric WHERE tenant_id=$1::uuid AND indexing_status='NOT_FOUND_404'", [session.tenantId])
  expect(row?.n).toBe(300)
}, 60_000)

it('names the line that stopped an import', async () => {
  const res = await importCsv({ csvText: ['URL,Reason', ...notFoundRows(1), 'https://shop.test/never-published,Indexed'].join('\n') })
  expect(res.headers.get('location')).toBe(`${ORIGIN}/analytics/search-performance?error=unverified_page_path&line=3`)
})

it('keeps indexing problems visible and counted once healthy rows outnumber the list', async () => {
  await sql(
    `INSERT INTO search_query_metric (tenant_id, search_engine, query_text, page_path, indexing_status, telemetry_provenance, impressions, clicks)
     SELECT $1::uuid, 'GOOGLE', 'healthy ' || g, '/x', 'INDEXED', 'MANUAL_IMPORT_CSV', 100 + g, 1 FROM generate_series(1,60) g`,
    [session.tenantId],
  )
  const rows = await loadG5SearchWorkspace(session as never)
  expect(rows[0]?.indexingStatus).toBe('NOT_FOUND_404')
  mocks.session.mockResolvedValue(session)
  const page = textOf(await SearchPerformancePage({ searchParams: Promise.resolve({}) }))
  expect(page).toContain('Recorded Queries: 360')
  expect(page).toContain('Indexing Anomalies: 300')
  expect(page).toContain('Low CTR (≥10 impr, <4%): 60')
})
