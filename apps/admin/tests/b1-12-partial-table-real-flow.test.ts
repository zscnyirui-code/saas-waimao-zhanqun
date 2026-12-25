// B1-12 "partly failed, and why": a product table with more values than one file may propose must not be reported as
// complete. Real upload route, reader, migrations and server page.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => env.locale }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import { GET, POST } from '@/app/api/onboarding/sources/route'
import { IntakeParseWorkbench } from '@/app/facts/intake-parse/intake-parse-workbench'
import FactsIntakeParsePage from '@/app/facts/intake-parse/page'
import { parseImportSourcesListResponse } from '@/app/onboarding/resume-import/resume-import-model'

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
let storageRoot = ''
const who: Record<string, { tenantId: string; userId: string }> = {}

const post = (fileName: string, bytes: Buffer, mimeType: string) =>
  POST(
    new Request(`${ORIGIN}/api/onboarding/sources`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'file', fileName, fileSizeBytes: bytes.length, mimeType, contentBase64: bytes.toString('base64') }),
    }),
  )

interface Uploaded {
  readonly status: string
  readonly readCode: string | null
  readonly factsProposed: number
}

async function upload(fileName: string, bytes: Buffer, mimeType: string): Promise<Uploaded> {
  const res = await post(fileName, bytes, mimeType)
  expect(res.status).toBe(201)
  return ((await res.json()) as { source: Uploaded }).source
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(sql, params)).rows as T[]
  })
}

beforeAll(async () => {
  storageRoot = mkdtempSync(join(tmpdir(), 'src-intake-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', storageRoot)
  // the page asks only whether a database is configured; the connection itself is the test database above
  vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/none')
  tdb = await createTestDb()
  env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  for (const [name, slug, role] of [
    ['owner', 'acme', 'OWNER'],
    ['sales', 'acme', 'SALES'],
    ['other', 'other', 'OWNER'],
  ] as const) {
    await rows(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
      [slug],
    )
    await rows('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
    const [member] = await rows<{ tenantId: string; userId: string }>(
      `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
        WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
      [slug, `${name}@x.test`, role],
    )
    if (member) who[name] = member
  }
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
  rmSync(storageRoot, { recursive: true, force: true })
})

beforeEach(() => {
  env.session = who.owner ?? null
  env.locale = 'en'
})

/** The workbench element exactly as the server page builds it from the database. */
function findWorkbench(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(findWorkbench).find(Boolean) ?? null
  if (!isValidElement<{ children?: ReactNode }>(node)) return null
  return node.type === IntakeParseWorkbench ? node : findWorkbench(node.props.children)
}

interface Card {
  readonly state: string
  readonly text: string
}

/** Opens /facts/intake-parse as the current session; returns the visible file cards. */
async function openPage(): Promise<Card[]> {
  const workbench = findWorkbench(await FactsIntakeParsePage())
  if (!workbench) throw new Error('the page did not render the intake workbench')
  const locale = env.locale as 'en' | 'zh-CN'
  const props = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: workbench }
  const html = renderToStaticMarkup(h(NextIntlClientProvider, props))
  return [...html.matchAll(/<article\b[^>]*data-job-status="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)].map(([, state = '', body = '']) => ({
    state,
    text: body.replace(/<[^>]+>/g, ' '),
  }))
}

function cardOf(cards: readonly Card[], fileName: string): Card {
  const found = cards.filter((c) => c.text.includes(fileName))
  expect(found, `cards for ${fileName}`).toHaveLength(1)
  return found[0] as Card
}

const HEADER = 'Model,Power (W),Weight (kg),CCT (K),MOQ (pcs)'
const table = (prefix: string, products: number) =>
  Buffer.from([HEADER, ...Array.from({ length: products }, (_, i) => `${prefix}-${i + 1},${i + 1},2,4000,100`), ''].join('\n'))
const storedFacts = async (fileName: string) =>
  (
    await rows<{ n: number }>(
      'SELECT count(*)::int AS n FROM fact f JOIN source_file s ON s.tenant_id = f.tenant_id AND s.id = f.source_file_id WHERE s.file_name = $1',
      [fileName],
    )
  )[0]?.n

describe('B1-12 a table that is only partly read says so', () => {
  it('130 products with 4 values each: 500 are proposed, the file is PARTIAL with a reason, and a repeat adds nothing', async () => {
    const bytes = table('BIG', 130)
    expect(await upload('range-2026.csv', bytes, 'text/csv')).toEqual(
      expect.objectContaining({ status: 'PARTIAL', readCode: 'TOO_MANY_FACTS', factsProposed: 500 }),
    )
    expect(await storedFacts('range-2026.csv')).toBe(500)
    expect(await rows(`SELECT parse_status, parse_error FROM source_file WHERE file_name = 'range-2026.csv'`)).toEqual([
      { parse_status: 'PARTIAL', parse_error: 'TOO_MANY_FACTS' },
    ])

    expect(await upload('range-2026.csv', bytes, 'text/csv')).toMatchObject({ status: 'PARTIAL', factsProposed: 500 })
    expect(await storedFacts('range-2026.csv')).toBe(500)
    env.session = who.other ?? null
    expect(((await (await GET()).json()) as { sources: unknown[] }).sources).toEqual([])
  })

  it('both file lists show "partly failed" and the reason, not "completed"', async () => {
    await upload('range-two.csv', table('TWO', 130), 'text/csv')
    const card = cardOf(await openPage(), 'range-two.csv')
    expect(card.state).toBe('partial')
    expect(card.text).toMatch(/partially failed/i)
    expect(card.text).not.toContain('Completed')
    // the limit, so the merchant knows to split the table
    expect(card.text).toMatch(/500/)
    env.locale = 'zh-CN'
    expect(cardOf(await openPage(), 'range-two.csv').text).toContain('部分失败')

    const listed = parseImportSourcesListResponse(await (await GET()).json()) ?? []
    expect(listed.find((i) => i.displayLabel === 'range-two.csv')).toMatchObject({ status: 'partial', readCode: 'TOO_MANY_FACTS', anomalyCode: null })
  })

  it('a table exactly at the limit is complete', async () => {
    expect(await upload('range-fits.csv', table('FIT', 125), 'text/csv')).toMatchObject({ status: 'DONE', readCode: null, factsProposed: 500 })
  })
})

/** One value per row: products first..last of a range, each on its own row. */
const lines = (prefix: string, first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => `${prefix}-${first + i},${first + i}`)
const oneValueTable = (rowsOfTable: readonly string[]) => Buffer.from(['Model,Power (W)', ...rowsOfTable, ''].join('\n'))

describe('B1-12 repeated rows are not values that were left out', () => {
  it('400 different rows and 200 repeated ones: all 400 are stored and nothing is reported missing', async () => {
    const bytes = oneValueTable([...lines('RP', 1, 400), ...lines('RP', 1, 200)])
    expect(await upload('repeats.csv', bytes, 'text/csv')).toMatchObject({ status: 'DONE', readCode: null, factsProposed: 400 })
    expect(await storedFacts('repeats.csv')).toBe(400)
    const card = cardOf(await openPage(), 'repeats.csv')
    expect(card.state).toBe('completed')
    expect(card.text).not.toMatch(/not stored|partially failed/i)
    env.locale = 'zh-CN'
    expect(cardOf(await openPage(), 'repeats.csv').text).not.toMatch(/没有存入|部分失败/)
  })

  it('600 different rows: 500 are stored and 100 are reported as not stored', async () => {
    expect(await upload('six-hundred.csv', oneValueTable(lines('SX', 1, 600)), 'text/csv')).toMatchObject({
      status: 'PARTIAL',
      readCode: 'TOO_MANY_FACTS',
      factsProposed: 500,
    })
    expect(await storedFacts('six-hundred.csv')).toBe(500)
    const card = cardOf(await openPage(), 'six-hundred.csv')
    expect(card.state).toBe('partial')
    expect(card.text).toMatch(/\b100 values were not stored/)
    env.locale = 'zh-CN'
    expect(cardOf(await openPage(), 'six-hundred.csv').text).toMatch(/100 条没有存入/)
  })

  it('repeated rows at the top do not use up the limit of 500', async () => {
    const repeated = Array.from({ length: 300 }, () => 'TP-1,1')
    expect(await upload('top-repeats.csv', oneValueTable([...repeated, ...lines('TP', 1, 500)]), 'text/csv')).toMatchObject({
      status: 'DONE',
      readCode: null,
      factsProposed: 500,
    })
    expect(await storedFacts('top-repeats.csv')).toBe(500)

    expect(await upload('top-repeats-over.csv', oneValueTable([...repeated.map(() => 'TO-1,1'), ...lines('TO', 1, 600)]), 'text/csv')).toMatchObject({
      status: 'PARTIAL',
      factsProposed: 500,
    })
    expect(cardOf(await openPage(), 'top-repeats-over.csv').text).toMatch(/\b100 values were not stored/)
  })
})
