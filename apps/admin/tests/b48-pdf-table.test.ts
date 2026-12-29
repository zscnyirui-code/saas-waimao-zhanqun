// Batch 48: a catalogue with an ordinary table (the PDF a browser, an office suite or ReportLab writes) is read
// into draft facts. A value is taken only when its column is certain; any other row is left out.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => env.session,
  requireSession: async () => env.session,
}))

import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { POST } from '@/app/api/onboarding/sources/route'
import resumeEn from '@/app/onboarding/resume-import/messages.en.json'
import resumeZh from '@/app/onboarding/resume-import/messages.zh-CN.json'
import { SavedSources } from '@/app/onboarding/wizard-saved'
import { listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))

const ORIGIN = 'https://admin.neutral-host.test'

/** A one-page PDF: the page content and the objects its font /F1 needs (object 4 is the font). */
function pdf(content: string, fontObjects: string, filter: 'flate' | 'a85' = 'flate'): Buffer {
  const packed = deflateSync(Buffer.from(content, 'latin1'))
  const stream = filter === 'a85' ? Buffer.from(ascii85(packed)) : packed
  return Buffer.concat([
    Buffer.from(
      '%PDF-1.5\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
        '3 0 obj<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>>>/Contents 9 0 R>>endobj\n' +
        `${fontObjects}\n9 0 obj<</Length ${stream.length}/Filter ${filter === 'a85' ? '[/ASCII85Decode /FlateDecode]' : '/FlateDecode'}>>stream\n`,
    ),
    stream,
    Buffer.from('\nendstream endobj\n%%EOF'),
  ])
}

function ascii85(data: Buffer): string {
  let out = ''
  for (let i = 0; i < data.length; i += 4) {
    const part = data.subarray(i, i + 4)
    let n = Buffer.concat([part, Buffer.alloc(4 - part.length)]).readUInt32BE(0)
    let chars = ''
    for (let k = 0; k < 5; k += 1) {
      chars = String.fromCharCode(33 + (n % 85)) + chars
      n = Math.floor(n / 85)
    }
    out += chars.slice(0, part.length + 1)
  }
  return `${out}~>`
}

// [x, text] per cell
type Row = readonly (readonly [number, string])[]
const hex = (text: string, digits: number) => [...text].map((c) => c.charCodeAt(0).toString(16).padStart(digits, '0')).join('')

/** As Chrome writes it: a page matrix, a two-byte font with widths, a text block per cell. */
function chromeStyle(rows: readonly Row[]): Buffer {
  const cmap = '1 beginbfrange\n<0020> <007e> <0020>\nendbfrange'
  const content = `q .5 0 0 -.5 0 792 cm ${rows
    .map((row, i) => row.map(([x, t]) => `BT /F1 20 Tf 1 0 0 -1 ${x} ${100 + i * 40} Tm <${hex(t, 4)}> Tj ET`).join(' '))
    .join(' ')} Q`
  return pdf(
    content,
    '4 0 obj<</Type/Font/Subtype/Type0/DescendantFonts[5 0 R]/ToUnicode 6 0 R>>endobj\n5 0 obj<</Type/Font/Subtype/CIDFontType2/DW 1000/W[32 [250] 33 126 500]>>endobj\n' +
      `6 0 obj<</Length ${cmap.length}>>stream\n${cmap}\nendstream endobj`,
  )
}

const simpleFont = `4 0 obj<</Type/Font/Subtype/TrueType/FirstChar 32/Widths[${Array(95).fill(500).join(' ')}]>>endobj`

/** As LibreOffice writes it: absolute Td and a TJ per cell; neighbouring cells may sit half a font size apart. */
function officeStyle(rows: readonly Row[]): Buffer {
  const content = rows.map((row, i) => row.map(([x, t]) => `BT ${x} ${700 - i * 30} Td /F1 12 Tf [<${hex(t, 2)}>] TJ ET`).join(' ')).join(' ')
  return pdf(content, simpleFont)
}

/** As ReportLab writes it: ASCII85 around Flate, a standard font with no widths. */
function reportlabStyle(rows: readonly Row[]): Buffer {
  const content = rows.map((row, i) => row.map(([x, t]) => `BT /F1 10 Tf 1 0 0 1 ${x} ${700 - i * 18} Tm (${t}) Tj ET`).join(' ')).join(' ')
  return pdf(content, '4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj', 'a85')
}

describe('batch 48: a PDF catalogue with an ordinary table', () => {
  let tdb: TestDb
  const root = mkdtempSync(join(tmpdir(), 'pdf-table-'))
  const who: Record<string, { tenantId: string; userId: string }> = {}

  const upload = async (tenant: string, fileName: string, bytes: Buffer) => {
    env.session = who[tenant] ?? null
    const res = await POST(
      new Request(`${ORIGIN}/api/onboarding/sources`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'file', fileName, fileSizeBytes: bytes.length, mimeType: 'application/pdf', contentBase64: bytes.toString('base64') }),
      }),
    )
    expect(res.status).toBe(201)
    return ((await res.json()) as { source: { status: string; readCode: string | null; factsProposed: number } }).source
  }
  /** "model key=value" of every fact from one file */
  const stored = async (fileName: string) => {
    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ model: string; key: string; value: { t: string; n?: number; text?: string; code?: string; items?: string[] }; page: number }>(
          `SELECT p.model_no AS model, f.attribute_key AS key, f.value, f.source_page AS page FROM fact f
             JOIN product p ON p.tenant_id = f.tenant_id AND p.id = f.subject_id
             JOIN source_file s ON s.tenant_id = f.tenant_id AND s.id = f.source_file_id WHERE s.file_name = $1`,
          [fileName],
        )
      ).rows
    })
    return rows.map((r) => `${r.model} ${r.key}=${r.value.n ?? r.value.text ?? r.value.code ?? r.value.items?.join('+')} p${r.page}`).sort()
  }

  beforeAll(async () => {
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [slug, pack] of [
        ['lamps', 'lighting'],
        ['kettles', 'small_appliance'],
      ]) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', $2, '1.0', 'ONBOARDING') RETURNING id`,
          [slug, pack],
        )
        const u = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.rows[0]?.id, u.rows[0]?.id])
        who[slug as string] = { tenantId: String(t.rows[0]?.id), userId: String(u.rows[0]?.id) }
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('reads a browser-made table with centred headers, and leaves a missing cell empty', async () => {
    const bytes = chromeStyle([
      [[60, 'LED panel catalogue 2026']],
      [
        [130, 'Model No.'],
        [330, 'Wattage'],
        [520, 'CCT'],
      ],
      [
        [70, 'AB-101'],
        [320, '36W'],
        [500, '4000K'],
      ],
      [
        [70, 'AB-102'],
        [500, '6500K'],
      ],
      [[60, 'All prices FOB, ask us about 2 year warranty.']],
    ])
    expect(await upload('lamps', 'chrome.pdf', bytes)).toMatchObject({ status: 'DONE', factsProposed: 3 })
    expect(await stored('chrome.pdf')).toEqual(['AB-101 color_temperature_cct=4000K p1', 'AB-101 wattage=36 p1', 'AB-102 color_temperature_cct=6500K p1'])
  })

  it('reads an office-made table whose cells are close together', async () => {
    const bytes = officeStyle([
      [
        [60, 'Item No.'],
        [113, 'Wattage'],
        [161, 'CCT'],
      ],
      [
        [60, 'LO-7'],
        [113, '18W'],
        [161, '3000K'],
      ],
    ])
    expect(await upload('lamps', 'office.pdf', bytes)).toMatchObject({ status: 'DONE', factsProposed: 2 })
    expect(await stored('office.pdf')).toEqual(['LO-7 color_temperature_cct=3000K p1', 'LO-7 wattage=18 p1'])
  })

  it('reads an ASCII85 table (ReportLab), with "label: value" lines beside it', async () => {
    const bytes = reportlabStyle([
      [[72, 'Year established: 2009']],
      [
        [72, 'Model No.'],
        [200, 'Wattage'],
        [300, 'CCT'],
      ],
      [
        [72, 'RL-1'],
        [200, '36W'],
        [300, '4000K'],
      ],
    ])
    expect(await upload('lamps', 'reportlab.pdf', bytes)).toMatchObject({ status: 'DONE', factsProposed: 3 })
    expect(await stored('reportlab.pdf')).toEqual(['RL-1 color_temperature_cct=4000K p1', 'RL-1 wattage=36 p1'])
  })

  it('leaves out a row whose column is not certain, and what follows the table', async () => {
    const bytes = officeStyle([
      [
        [60, 'Model'],
        [200, 'Wattage'],
        [300, 'CCT'],
      ],
      // one long cell reaching under two headers
      [
        [60, 'AM-1'],
        [200, 'from 20W up to 60W by order'],
      ],
      // a cell that stands under no header
      [
        [60, 'AM-2'],
        [420, '5000K'],
      ],
      [
        [60, 'OK-3'],
        [200, '9W'],
        [300, '2700K'],
      ],
      // a second table without a model column: its rows are not products
      [
        [60, 'Port of loading'],
        [200, 'Lead time'],
      ],
      [
        [60, 'Port Klang'],
        [200, '15 days'],
      ],
    ])
    expect(await upload('lamps', 'unsure.pdf', bytes)).toMatchObject({ status: 'DONE', factsProposed: 2 })
    expect(await stored('unsure.pdf')).toEqual(['OK-3 color_temperature_cct=2700K p1', 'OK-3 wattage=9 p1'])
  })

  it('reads nothing from a page of prose', async () => {
    const bytes = chromeStyle([[[60, 'We are a model factory with great power since 2009.']], [[60, 'Contact our sales team for the CCT you need.']]])
    expect(await upload('lamps', 'prose.pdf', bytes)).toMatchObject({ status: 'FAILED', readCode: 'NOTHING_RECOGNISED', factsProposed: 0 })
  })

  it('gives an example the reader can read, and ways on when it cannot read a file', async () => {
    for (const [name, header, row] of [
      ['en', ['Model', 'Material', 'Weight'], ['AB-101', 'Aluminium', '1.2 kg']],
      ['zh', ['型号', '材质', '重量'], ['AB-101', '铝', '1.2 kg']],
    ] as const) {
      const text = (name === 'en' ? resumeEn : resumeZh).sources.queue.readCodes.NOTHING_RECOGNISED
      expect(text).toContain(header.join(' | '))
      expect(text).toContain(row.join(' | '))
      for (const tenant of ['lamps', 'kettles']) {
        const csv = Buffer.from(`${header.join(',')}\n${row.join(',')}\n`)
        expect(await upload(tenant, `example-${name}.csv`, csv)).toMatchObject({ status: 'DONE', factsProposed: 2 })
      }
    }
    for (const locale of ['en', 'zh-CN'] as const) {
      const failed = { id: '1', kind: 'file' as const, fileName: 'a.pdf', url: null, fileSizeBytes: 1, status: 'FAILED' as const, parseJobId: null }
      const source = { ...failed, attempt: 1, readCode: 'NOTHING_RECOGNISED', factsProposed: 0, virusScanned: true }
      const html = renderToStaticMarkup(h(SavedSources, { locale, sources: [source], busy: false, failed: false }))
      expect(html).toContain('href="/products/new-sku"')
      expect(html).toContain(locale === 'en' ? 'press Next without a file' : '没有文件也可以直接点“下一步”')
    }
  })

  it("reads a small appliance workspace's file with the appliance names, and no other workspace sees it", async () => {
    const bytes = officeStyle([
      [
        [60, 'Model'],
        [160, 'Rated Power'],
        [280, 'Capacity'],
        [380, 'Plug Type'],
      ],
      [
        [60, 'KT-5'],
        [160, '1500W'],
        [280, '1.7L'],
        [380, 'EU'],
      ],
    ])
    expect(await upload('kettles', 'kettle.pdf', bytes)).toMatchObject({ status: 'DONE', factsProposed: 3 })
    expect((await stored('kettle.pdf')).map((r) => r.split('=')[0])).toEqual(['KT-5 capacity', 'KT-5 plug_type', 'KT-5 rated_power'])
    const seen = async (tenant: string) => (await listMerchantFactsSnapshot(createEntryDb(tdb.appDriver, 'admin'), who[tenant] as never)).items
    expect((await seen('lamps')).filter((f) => f.attributeKey === 'plug_type')).toEqual([])
    expect((await seen('kettles')).filter((f) => f.attributeKey === 'plug_type')).toHaveLength(1)
  })
})
