// B1-02 and the B1 acceptance line: the type is checked by extension AND file header; a file with macros or a disguised
// extension is refused. Same visible outcome the reader already gives a disguised PDF: FAILED with a reason, scan REJECTED.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))

import { GET, POST } from '@/app/api/onboarding/sources/route'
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

/** A zip with stored (uncompressed) entries, enough for the central directory to be readable. */
function zip(names: readonly string[], contents: Readonly<Record<string, string>> = {}): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const name of names) {
    const data = Buffer.from(contents[name] ?? '<x/>')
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

/** A real one-sheet workbook with one product. */
function workbook(model: string): Buffer {
  const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`
  const parts: Record<string, string> = {
    '[Content_Types].xml': '<Types/>',
    'xl/workbook.xml': '<workbook><sheets><sheet name="Prices" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="1">${cell('A1', 'Model')}${cell('B1', 'Power (W)')}</row><row r="2">${cell('A2', model)}<c r="B2"><v>18</v></c></row></sheetData></worksheet>`,
  }
  return zip(Object.keys(parts), parts)
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const PROGRAM = Buffer.from('MZ\u0090\u0000 neutral bytes that are no document and no picture')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8L'), Buffer.alloc(14)])
const OLE = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(504)])

const stored = async (fileName: string) =>
  (await rows<{ scan_status: string; parse_status: string }>('SELECT scan_status, parse_status FROM source_file WHERE file_name = $1', [fileName]))[0]

describe('B1-02 a disguised or macro file is refused', () => {
  it.each([
    ['profile.docx', DOCX],
    ['old-profile.doc', 'application/msword'],
    ['old-prices.xls', 'application/vnd.ms-excel'],
    ['workshop.jpg', 'image/jpeg'],
    ['workshop.jpeg', 'image/jpeg'],
    ['lamp.png', 'image/png'],
    ['lamp.webp', 'image/webp'],
    ['photos.zip', 'application/zip'],
  ])('refuses %s whose content is something else, and the list says why', async (fileName, mimeType) => {
    // one distinct file each, so de-duplication by content does not merge them
    const bytes = Buffer.concat([PROGRAM, Buffer.from(fileName)])
    expect(await upload(fileName, bytes, mimeType)).toMatchObject({ status: 'FAILED', readCode: 'WRONG_FORMAT', factsProposed: 0 })
    expect(await stored(fileName)).toEqual({ scan_status: 'REJECTED', parse_status: 'FAILED' })
    const listed = parseImportSourcesListResponse(await (await GET()).json()) ?? []
    expect(listed.find((i) => i.displayLabel === fileName)).toMatchObject({ status: 'failed', readCode: 'WRONG_FORMAT' })

    // sending it again neither lets it in nor adds a second file or attempt
    expect(await upload(fileName, bytes, mimeType)).toMatchObject({ status: 'FAILED', readCode: 'WRONG_FORMAT' })
    expect(
      await rows('SELECT j.attempt FROM source_file f JOIN parse_job j ON j.tenant_id = f.tenant_id AND j.source_file_id = f.id WHERE f.file_name = $1', [
        fileName,
      ]),
    ).toEqual([{ attempt: 1 }])
  })

  it('refuses a Word file that carries macros', async () => {
    const bytes = zip(['[Content_Types].xml', 'word/document.xml', 'word/vbaProject.bin'])
    expect(await upload('macro.docx', bytes, DOCX)).toMatchObject({ status: 'FAILED', readCode: 'MACRO' })
    expect(await stored('macro.docx')).toEqual({ scan_status: 'REJECTED', parse_status: 'FAILED' })
  })

  it('refuses an Excel workbook renamed .docx, and reads the same kind of workbook under its own extension', async () => {
    expect(await upload('prices.docx', workbook('XL-1'), DOCX)).toMatchObject({ status: 'FAILED', readCode: 'WRONG_FORMAT', factsProposed: 0 })
    expect(await stored('prices.docx')).toEqual({ scan_status: 'REJECTED', parse_status: 'FAILED' })
    // the control: these bytes are a workbook the reader understands
    expect(await upload('prices.xlsx', workbook('XL-2'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toMatchObject({
      status: 'DONE',
      factsProposed: 1,
    })
  })

  it.each([
    ['real.docx', DOCX, zip(['[Content_Types].xml', 'word/document.xml'])],
    ['real.doc', 'application/msword', OLE],
    ['real.png', 'image/png', PNG],
    ['real.jpg', 'image/jpeg', JPG],
    ['real.webp', 'image/webp', WEBP],
    ['real.zip', 'application/zip', zip(['photos/lamp.txt'])],
  ])('still accepts the genuine %s and leaves it queued', async (fileName, mimeType, bytes) => {
    expect(await upload(fileName, bytes, mimeType)).toMatchObject({ status: 'PENDING', readCode: null })
    expect(await stored(fileName)).toEqual({ scan_status: 'PENDING', parse_status: 'PENDING' })
  })

  it('judges each workspace on its own copy and shows the refusal only there', async () => {
    env.session = who.other ?? null
    const bytes = Buffer.concat([PROGRAM, Buffer.from('other workspace')])
    expect(await upload('their-photo.jpg', bytes, 'image/jpeg')).toMatchObject({ status: 'FAILED', readCode: 'WRONG_FORMAT' })
    env.session = who.owner ?? null
    const mine = parseImportSourcesListResponse(await (await GET()).json()) ?? []
    expect(mine.map((i) => i.displayLabel)).not.toContain('their-photo.jpg')
    env.session = who.sales ?? null
    expect((await post('sales.jpg', bytes, 'image/jpeg')).status).toBe(403)
    expect(await stored('sales.jpg')).toBeUndefined()
  })
})
