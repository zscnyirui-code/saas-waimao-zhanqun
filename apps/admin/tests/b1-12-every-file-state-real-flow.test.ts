// B1-12: /facts/intake-parse shows EVERY uploaded file with its state, and a failed file with its own reason.
// Real upload route, reader, migrations and server page; only the session, connection, locale and app shell are replaced.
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
import resumeEn from '@/app/onboarding/resume-import/messages.en.json'
import resumeZh from '@/app/onboarding/resume-import/messages.zh-CN.json'
import { parseImportSourcesListResponse } from '@/app/onboarding/resume-import/resume-import-model'
import { storeUpload } from '@/server/asset-upload'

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
    ['library', 'library', 'OWNER'],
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

/** A zip with stored (uncompressed) entries, enough for the central directory to be readable. */
function zip(names: readonly string[]): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const name of names) {
    const data = Buffer.from('<x/>')
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(head, Buffer.from(name), data)
    central.push(entry, Buffer.from(name))
    offset += head.length + name.length + data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(names.length, 8)
  end.writeUInt16LE(names.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const CSV = 'text/csv'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

describe('B1-12 every uploaded file shows its state and reason', () => {
  it('lists a file no reader has picked up yet as queued, next to one that was read', async () => {
    expect(await upload('company-profile.docx', zip(['[Content_Types].xml', 'word/document.xml']), DOCX)).toMatchObject({ status: 'PENDING' })
    expect(await upload('lamps.csv', Buffer.from('Model,Power (W)\nDL-18,18\n'), CSV)).toMatchObject({ status: 'DONE', factsProposed: 1 })

    const cards = await openPage()
    expect(cardOf(cards, 'lamps.csv').state).toBe('completed')
    const waiting = cardOf(cards, 'company-profile.docx')
    expect(waiting.state).toBe('queued')
    expect(waiting.text).toContain('Queued')
    // a Word file is not a spreadsheet
    expect(waiting.text).not.toContain('Spreadsheet')
  })

  it.each([
    ['no-model.csv', 'Power (W)\n18\n', 'NO_MODEL_COLUMN', /model or SKU/i, /型号/],
    ['slogans.csv', 'Slogan\nBest ever\n', 'NOTHING_RECOGNISED', /column name/i, /列名|表头/],
    ['renamed.pdf', 'this is plain text', 'WRONG_FORMAT', /file extension/i, /扩展名/],
    ['cut-off.pdf', '%PDF-1.7\ntruncated', 'UNREADABLE', /damaged/i, /损坏/],
  ])('%s fails with its own reason in both languages', async (fileName, content, code, english, chinese) => {
    const mime = fileName.endsWith('.pdf') ? 'application/pdf' : CSV
    expect(await upload(fileName, Buffer.from(content), mime)).toMatchObject({ status: 'FAILED', readCode: code })

    const card = cardOf(await openPage(), fileName)
    expect(card.state).toBe('failed')
    expect(card.text).toMatch(english)
    env.locale = 'zh-CN'
    expect(cardOf(await openPage(), fileName).text).toMatch(chinese)
  })

  it('shows the files uploaded last, however many came before them', async () => {
    for (let n = 1; n <= 36; n += 1) await upload(`batch-${String(n).padStart(2, '0')}.csv`, Buffer.from(`Model,Power (W)\nBX-${n},${n}\n`), CSV)
    // uploads in one test run can share a millisecond; make the order explicit
    await rows(`UPDATE source_file SET created_at = now() + (substring(file_name from 7 for 2)::int * interval '1 minute') WHERE file_name LIKE 'batch-%'`)
    const cards = await openPage()
    const newest = Array.from({ length: 25 }, (_, i) => `batch-${36 - i}.csv`)
    expect(newest.filter((name) => !cards.some((c) => c.text.includes(name)))).toEqual([])
  })

  it('shows nothing of this workspace to another workspace or to a member without material access', async () => {
    await upload('ours-only.docx', zip(['[Content_Types].xml', 'word/document.xml', 'word/ours.xml']), DOCX)
    env.session = who.other ?? null
    await upload('theirs.csv', Buffer.from('Model,Power (W)\nTH-1,5\n'), CSV)
    const theirs = await openPage()
    expect(theirs).toHaveLength(1)
    expect(theirs[0]?.text).toContain('theirs.csv')
    env.session = who.sales ?? null
    expect((await GET()).status).toBe(403)
    expect(await openPage()).toHaveLength(0)
  })
})

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
/** The same picture with its own trailing bytes, so each one is a distinct file. */
const photo = (tag: string) => Buffer.concat([PNG, Buffer.from(tag)])
const wordFile = (tag: string) => zip(['[Content_Types].xml', 'word/document.xml', `word/${tag}.xml`])
const macroFile = (tag: string) => zip(['[Content_Types].xml', 'word/document.xml', 'word/vbaProject.bin', `word/${tag}.xml`])
const REFUSED = { status: 'FAILED', readCode: 'WRONG_FORMAT', factsProposed: 0 }

const filesNamed = (names: readonly string[]) =>
  rows<{ file_name: string; mime_type: string; scan_status: string; parse_status: string; parse_error: string | null }>(
    `SELECT f.file_name, f.mime_type, f.scan_status, f.parse_status, f.parse_error FROM source_file f JOIN tenant t ON t.id = f.tenant_id
      WHERE t.slug = 'acme' AND f.file_name = ANY ($1::text[])`,
    [names],
  )

describe('B1-02 a refused file sent again', () => {
  it.each([
    ['a picture', 'lamp.jpg', 'image/jpeg', 'lamp.png', 'image/png', photo('again')],
    ['a Word file', 'about-us.doc', 'application/msword', 'about-us.docx', DOCX, wordFile('again')],
  ])('%s refused as %s is accepted under its right name', async (_what, wrong, wrongMime, right, rightMime, bytes) => {
    expect(await upload(wrong, bytes, wrongMime)).toMatchObject(REFUSED)
    expect(cardOf(await openPage(), wrong).state).toBe('failed')

    // the second round is a replay: still one file, still accepted
    for (let round = 1; round <= 2; round += 1) {
      expect(await upload(right, bytes, rightMime)).toMatchObject({ status: 'PENDING', readCode: null, fileName: right })
      expect(await filesNamed([wrong, right])).toEqual([
        { file_name: right, mime_type: rightMime, scan_status: 'PENDING', parse_status: 'PENDING', parse_error: null },
      ])
    }
    const cards = await openPage()
    const card = cardOf(cards, right)
    expect(card.state).toBe('queued')
    expect(card.text).not.toMatch(/file extension|Security verification/i)
    expect(cards.filter((c) => c.text.split(/\s+/).includes(wrong))).toEqual([])
  })

  it('a table refused as .pdf is read when it comes back as .csv, and its values are stored once', async () => {
    const bytes = Buffer.from('Model,Power (W)\nRN-1,18\nRN-2,24\n')
    expect(await upload('renamed-table.pdf', bytes, 'application/pdf')).toMatchObject(REFUSED)
    for (let round = 1; round <= 2; round += 1) {
      expect(await upload('renamed-table.csv', bytes, CSV)).toMatchObject({ status: 'DONE', readCode: null, factsProposed: 2 })
    }
    expect(
      await rows(`SELECT count(*)::int AS n FROM fact f JOIN source_file s ON s.tenant_id = f.tenant_id AND s.id = f.source_file_id
                   WHERE s.file_name = 'renamed-table.csv'`),
    ).toEqual([{ n: 2 }])
    const card = cardOf(await openPage(), 'renamed-table.csv')
    expect(card.state).toBe('completed')
    expect(card.text).toContain('Spreadsheet')
    expect(await filesNamed(['renamed-table.pdf'])).toEqual([])
  })

  it('stays refused under the same wrong name, and under another wrong one', async () => {
    const bytes = photo('still wrong')
    for (const [name, mime] of [
      ['still-wrong.jpg', 'image/jpeg'],
      ['still-wrong.jpg', 'image/jpeg'],
      ['still-wrong.webp', 'image/webp'],
    ] as const) {
      expect(await upload(name, bytes, mime)).toMatchObject(REFUSED)
    }
    const kept = await filesNamed(['still-wrong.jpg', 'still-wrong.webp'])
    expect(kept).toEqual([expect.objectContaining({ scan_status: 'REJECTED', parse_status: 'FAILED', parse_error: 'WRONG_FORMAT' })])
  })

  it('a file with macros stays refused under every name', async () => {
    const bytes = macroFile('direct')
    for (const [name, mime] of [
      ['macros.docx', DOCX],
      ['macros-2.docx', DOCX],
      ['macros.zip', 'application/zip'],
      ['macros.doc', 'application/msword'],
    ] as const) {
      expect(await upload(name, bytes, mime), name).toMatchObject({ status: 'FAILED', readCode: 'MACRO' })
    }
    // first refused for its name only: the right name must not let the macros in
    const hidden = macroFile('hidden')
    expect(await upload('hidden.doc', hidden, 'application/msword')).toMatchObject({ status: 'FAILED' })
    expect(await upload('hidden.docx', hidden, DOCX)).toMatchObject({ status: 'FAILED', readCode: 'MACRO' })
    const kept = await filesNamed(['macros.docx', 'macros-2.docx', 'macros.zip', 'macros.doc', 'hidden.doc', 'hidden.docx'])
    expect(kept).toHaveLength(2)
    expect(kept.map((f) => f.scan_status)).toEqual(['REJECTED', 'REJECTED'])
  })

  it('leaves another workspace with the same bytes as it was', async () => {
    const bytes = photo('shared')
    env.session = who.other ?? null
    expect(await upload('their-lamp.jpg', bytes, 'image/jpeg')).toMatchObject(REFUSED)
    env.session = who.owner ?? null
    expect(await upload('our-lamp.jpg', bytes, 'image/jpeg')).toMatchObject(REFUSED)
    expect(await upload('our-lamp.png', bytes, 'image/png')).toMatchObject({ status: 'PENDING', readCode: null })

    env.session = who.other ?? null
    const theirs = await openPage()
    expect(cardOf(theirs, 'their-lamp.jpg').state).toBe('failed')
    expect(theirs.filter((c) => c.text.includes('our-lamp'))).toEqual([])
    // and a member without material access cannot bring a refused file back
    env.session = who.owner ?? null
    const blocked = photo('sales')
    expect(await upload('blocked.jpg', blocked, 'image/jpeg')).toMatchObject(REFUSED)
    env.session = who.sales ?? null
    expect((await post('blocked.png', blocked, 'image/png')).status).toBe(403)
    expect(await filesNamed(['blocked.jpg', 'blocked.png'])).toEqual([expect.objectContaining({ file_name: 'blocked.jpg', scan_status: 'REJECTED' })])
  })
})

describe('B1-12 the list holds materials to read, not the photo library', () => {
  it('one failed table and 101 library photos: the table with its reason, and no photo', async () => {
    const session = who.library
    if (!session) throw new Error('no session')
    env.session = session
    expect(await upload('broken-table.csv', Buffer.from('Power (W)\n18\n'), CSV)).toMatchObject({ status: 'FAILED', readCode: 'NO_MODEL_COLUMN' })
    for (let n = 1; n <= 101; n += 1) {
      const bytes = photo(`library ${n}`)
      const meta = { fileName: `library-${n}.png`, mimeType: 'image/png', sizeBytes: bytes.length, group: 'product', originKind: 'uploaded' } as const
      expect(await storeUpload(createEntryDb(tdb.appDriver, 'admin'), session as never, storageRoot, meta as never, bytes)).toEqual({ duplicate: false })
    }
    const cards = await openPage()
    expect(cards.filter((c) => c.text.includes('library-')).length).toBe(0)
    expect(cards.length).toBe(1)
    expect(cardOf(cards, 'broken-table.csv').text).toMatch(/model or SKU/i)
  }, 60_000)
})

describe('B1-12 a Chinese table that is not UTF-8', () => {
  it('says "save as UTF-8" in both languages, not "damaged" or "password"', async () => {
    // "型号,功率" in GBK
    const gbk = Buffer.concat([Buffer.from('d0cdbac52cb9a6c2ca', 'hex'), Buffer.from('\nGB-18,18\n')])
    expect(await upload('gbk-table.csv', gbk, CSV)).toMatchObject({ status: 'FAILED', factsProposed: 0 })
    const english = cardOf(await openPage(), 'gbk-table.csv').text
    expect(english).toMatch(/UTF-8/)
    expect(english).not.toMatch(/damaged|password/i)
    env.locale = 'zh-CN'
    const chinese = cardOf(await openPage(), 'gbk-table.csv').text
    expect(chinese).toMatch(/UTF-8/)
    expect(chinese).not.toMatch(/损坏|密码/)

    // the onboarding list gives the same advice for the same file
    const listed = (parseImportSourcesListResponse(await (await GET()).json()) ?? []).find((i) => i.displayLabel === 'gbk-table.csv')
    for (const messages of [resumeEn, resumeZh]) {
      const text = Object.entries(messages.sources.queue.readCodes).find(([code]) => code === listed?.readCode)?.[1]
      expect(text).toMatch(/UTF-8/)
      expect(text).not.toMatch(/damaged|password|损坏|密码/i)
    }
  })
})
