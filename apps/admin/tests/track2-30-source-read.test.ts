// Page items #30 / #64 / #69: an uploaded CSV, XLSX or text PDF becomes DRAFT candidate facts with their file and
// position; nothing is confirmed without a person; a broken file fails visibly and can be retried; tenant B sees nothing.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync, deflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => env.session,
  requireSession: async () => env.session,
}))

import { GET, POST } from '@/app/api/onboarding/sources/route'
import { parseImportSourcesListResponse } from '@/app/onboarding/resume-import/resume-import-model'
import { confirmMerchantDraftFact, listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'

function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(content))
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(8, 8)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(head, Buffer.from(name), data)
    central.push(entry, Buffer.from(name))
    offset += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...central, end])
}

const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`
const XLSX = zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Lamps" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="1">${cell('A1', 'Model')}${cell('B1', 'Weight (g)')}</row><row r="2">${cell('A2', 'HB-200')}<c r="B2"><v>1800</v></c></row></sheetData></worksheet>`,
})

function pdf(lines: readonly string[]): Buffer {
  const content = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td ${lines.map((l) => `(${l}) Tj 0 -16 Td`).join(' ')} ET`))
  return Buffer.concat([
    Buffer.from(
      '%PDF-1.5\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
        '3 0 obj<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj\n' +
        `4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n5 0 obj<</Length ${content.length}/Filter/FlateDecode>>stream\n`,
    ),
    content,
    Buffer.from('\nendstream endobj\n%%EOF'),
  ])
}

describe('#30 reading uploaded materials', () => {
  let tdb: TestDb
  const root = mkdtempSync(join(tmpdir(), 'intake-read-'))
  const who: Record<string, { tenantId: string; userId: string }> = {}

  const upload = async (fileName: string, bytes: Buffer, mimeType: string) => {
    const res = await POST(
      new Request(`${ORIGIN}/api/onboarding/sources`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'file', fileName, fileSizeBytes: bytes.length, mimeType, contentBase64: bytes.toString('base64') }),
      }),
    )
    expect(res.status).toBe(201)
    return ((await res.json()) as { source: { status: string; readCode: string | null; factsProposed: number; parseJobId: string } }).source
  }
  const facts = async (name: string) => (await listMerchantFactsSnapshot(createEntryDb(tdb.appDriver, 'admin'), who[name] as never)).items

  beforeAll(async () => {
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ONBOARDING') RETURNING id`,
          [slug],
        )
        const u = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.rows[0]?.id, u.rows[0]?.id])
        who[slug] = { tenantId: String(t.rows[0]?.id), userId: String(u.rows[0]?.id) }
      }
    })
    env.session = who.acme ?? null
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('never marks a read file virus-clean, so the publish compiler offers none of them to buyers', async () => {
    const asPlatform = <T>(sql: string, params: unknown[] = []) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
      })
    await upload('brochure.pdf', pdf(['Model: PL-50', 'Power: 50W']), 'application/pdf')
    const [file] = await asPlatform<{ scan_status: string; parse_status: string }>(
      "SELECT scan_status, parse_status FROM source_file WHERE file_name = 'brochure.pdf'",
    )
    expect(file).toEqual({ scan_status: 'PENDING', parse_status: 'DONE' })

    // make it public the way the merchant would, so only the scan verdict is left to keep it off the site
    await asPlatform(
      `UPDATE source_file SET data_level = 'PUBLIC', data_level_confirmed_by = $1, data_level_confirmed_at = now() WHERE file_name = 'brochure.pdf'`,
      [who.acme?.userId],
    )
    const [site] = await asPlatform<{ id: string }>('INSERT INTO site (tenant_id) VALUES ($1) RETURNING id', [who.acme?.tenantId])
    const offered = async () =>
      JSON.stringify(
        (
          await assembleMerchantSiteSpecFromDb({
            db: createEntryDb(tdb.appDriver, 'admin'),
            session: who.acme as never,
            siteId: String(site?.id),
            activeLocale: 'en',
          })
        ).buyerPages,
      ).includes('brochure')
    expect(await offered()).toBe(false)
    // control: the same file would be offered if something had called it clean
    await asPlatform("UPDATE source_file SET scan_status = 'CLEAN' WHERE file_name = 'brochure.pdf'")
    expect(await offered()).toBe(true)
  })

  it('turns CSV, XLSX and text PDF into draft facts that keep their source position', async () => {
    const csv = Buffer.from('Model,Product Name,Power (W),Slogan\nDL-18,Downlight,18,Best ever\n')
    expect(await upload('lamps.csv', csv, 'text/csv')).toMatchObject({ status: 'DONE', factsProposed: 1 })
    expect(await upload('lamps.xlsx', XLSX, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toMatchObject({ status: 'DONE' })
    expect(await upload('spec.pdf', pdf(['Model: PL-40', 'Power: 40W', 'We are the best']), 'application/pdf')).toMatchObject({ status: 'DONE' })

    const items = await facts('acme')
    expect(items.every((f) => f.status === 'DRAFT')).toBe(true)
    const found = items.map((f) => `${f.subjectLabel}|${f.attributeKey}|${f.valueDisplay}|${f.evidenceSnippet}`)
    expect(found).toContain('Downlight|wattage|18 W|row 2 · Power (W): 18')
    expect(found).toContain('HB-200|weight|1.8 kg|Lamps · row 2 · Weight (g): 1800')
    expect(found).toContain('PL-40|wattage|40 W|page 1, line 2 · Power: 40W')
    expect(items.map((f) => f.valueDisplay).join()).not.toContain('Best ever')

    const power = items.find((f) => f.subjectLabel === 'Downlight' && f.attributeKey === 'wattage')
    const confirmed = await confirmMerchantDraftFact(createEntryDb(tdb.appDriver, 'admin'), who.acme as never, String(power?.id))
    expect(confirmed.status).toBe('CONFIRMED')
  })

  it('shows a broken file as failed with its reason, accepts a corrected copy, and keeps tenant B empty', async () => {
    const broken = await upload('broken.pdf', Buffer.from('%PDF-1.7\ntruncated'), 'application/pdf')
    expect(broken).toMatchObject({ status: 'FAILED', readCode: 'UNREADABLE', factsProposed: 0 })
    const listed = parseImportSourcesListResponse(await (await GET()).json()) ?? []
    expect(listed.find((i) => i.displayLabel === 'broken.pdf')).toMatchObject({ status: 'failed', readCode: 'UNREADABLE', anomalyCode: null })
    expect(await upload('broken-fixed.pdf', pdf(['Model: PL-41', 'Power: 41W']), 'application/pdf')).toMatchObject({ status: 'DONE', factsProposed: 1 })

    env.session = who.other ?? null
    expect((parseImportSourcesListResponse(await (await GET()).json()) ?? []).length).toBe(0)
    expect(await facts('other')).toEqual([])
  })
})
