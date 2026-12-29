// Batch 48: what an uploaded file is read with. A small appliance workspace gets the appliance names, the model
// column names the product (an item number that only counts rows never does), tables inside a PDF are not read,
// and the message for that gives an example that works and two ways on.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => env.session,
  requireSession: async () => env.session,
}))
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))

import { POST } from '@/app/api/onboarding/sources/route'
import resumeEn from '@/app/onboarding/resume-import/messages.en.json'
import resumeZh from '@/app/onboarding/resume-import/messages.zh-CN.json'
import { parseCreateImportSourceResponse } from '@/app/onboarding/resume-import/resume-import-model'
import { SavedSources } from '@/app/onboarding/wizard-saved'

const ORIGIN = 'https://admin.neutral-host.test'

/** A one-page PDF with one text object per piece: [x, y, text]. */
function pdf(pieces: readonly (readonly [number, number, string])[]): Buffer {
  const content = deflateSync(Buffer.from(pieces.map(([x, y, t]) => `BT /F1 12 Tf 1 0 0 1 ${x} ${y} Tm (${t}) Tj ET`).join(' ')))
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
const lines = (...texts: string[]) => pdf(texts.map((t, i) => [72, 700 - i * 20, t] as const))

// A file ReportLab 4 wrote with compression off: four paragraphs ("Model: RL-1", "Wattage: 40W", "Model: RL-2",
// "Wattage: 60W"), each placed by its own matrix, which this reader joins into one line.
const REPORTLAB = [
  'JVBERi0xLjQKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSCj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9C',
  'YXNlRm9udCAvSGVsdmV0aWNhIC9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nIC9OYW1lIC9GMSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQKPj4KZW5kb2JqCjMgMCBvYmoKPDwK',
  'L0NvbnRlbnRzIDcgMCBSIC9NZWRpYUJveCBbIDAgMCA1OTUuMjc1NiA4NDEuODg5OCBdIC9QYXJlbnQgNiAwIFIgL1Jlc291cmNlcyA8PAovRm9udCAxIDAgUiAvUHJvY1NldCBbIC9Q',
  'REYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUkgXQo+PiAvUm90YXRlIDAgL1RyYW5zIDw8Cgo+PiAKICAvVHlwZSAvUGFnZQo+PgplbmRvYmoKNCAwIG9iago8PAovUGFnZU1v',
  'ZGUgL1VzZU5vbmUgL1BhZ2VzIDYgMCBSIC9UeXBlIC9DYXRhbG9nCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9BdXRob3IgKFwoYW5vbnltb3VzXCkpIC9DcmVhdGlvbkRhdGUgKEQ6MjAw',
  'MDAxMDEwMDAwMDArMDAnMDAnKSAvQ3JlYXRvciAoXCh1bnNwZWNpZmllZFwpKSAvS2V5d29yZHMgKCkgL01vZERhdGUgKEQ6MjAwMDAxMDEwMDAwMDArMDAnMDAnKSAvUHJvZHVjZXIg',
  'KFJlcG9ydExhYiBQREYgTGlicmFyeSAtIFwob3BlbnNvdXJjZVwpKSAKICAvU3ViamVjdCAoXCh1bnNwZWNpZmllZFwpKSAvVGl0bGUgKFwoYW5vbnltb3VzXCkpIC9UcmFwcGVkIC9G',
  'YWxzZQo+PgplbmRvYmoKNiAwIG9iago8PAovQ291bnQgMSAvS2lkcyBbIDMgMCBSIF0gL1R5cGUgL1BhZ2VzCj4+CmVuZG9iago3IDAgb2JqCjw8Ci9MZW5ndGggNDMyCj4+CnN0cmVh',
  'bQoxIDAgMCAxIDAgMCBjbSAgQlQgL0YxIDEyIFRmIDE0LjQgVEwgRVQKcQoxIDAgMCAxIDc4IDc1MS44ODk4IGNtCnEKMCAwIDAgcmcKQlQgMSAwIDAgMSAwIDIgVG0gL0YxIDEwIFRm',
  'IDEyIFRMIChNb2RlbDogUkwtMSkgVGogVCogRVQKUQpRCnEKMSAwIDAgMSA3OCA3MzkuODg5OCBjbQpxCjAgMCAwIHJnCkJUIDEgMCAwIDEgMCAyIFRtIC9GMSAxMCBUZiAxMiBUTCAo',
  'V2F0dGFnZTogNDBXKSBUaiBUKiBFVApRClEKcQoxIDAgMCAxIDc4IDcyNy44ODk4IGNtCnEKMCAwIDAgcmcKQlQgMSAwIDAgMSAwIDIgVG0gL0YxIDEwIFRmIDEyIFRMIChNb2RlbDog',
  'UkwtMikgVGogVCogRVQKUQpRCnEKMSAwIDAgMSA3OCA3MTUuODg5OCBjbQpxCjAgMCAwIHJnCkJUIDEgMCAwIDEgMCAyIFRtIC9GMSAxMCBUZiAxMiBUTCAoV2F0dGFnZTogNjBXKSBU',
  'aiBUKiBFVApRClEKIAplbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA4CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA2MSAwMDAwMCBuIAowMDAwMDAwMDkyIDAwMDAwIG4gCjAwMDAw',
  'MDAxOTkgMDAwMDAgbiAKMDAwMDAwMDQwMiAwMDAwMCBuIAowMDAwMDAwNDcwIDAwMDAwIG4gCjAwMDAwMDA3NTAgMDAwMDAgbiAKMDAwMDAwMDgwOSAwMDAwMCBuIAp0cmFpbGVyCjw8',
  'Ci9JRCAKWzw5M2Y3NzllY2QxZjI5MjRhNzViMmNkNTZlNDM4M2NmYT48OTNmNzc5ZWNkMWYyOTI0YTc1YjJjZDU2ZTQzODNjZmE+XQolIFJlcG9ydExhYiBnZW5lcmF0ZWQgUERGIGRv',
  'Y3VtZW50IC0tIGRpZ2VzdCAob3BlbnNvdXJjZSkKCi9JbmZvIDUgMCBSCi9Sb290IDQgMCBSCi9TaXplIDgKPj4Kc3RhcnR4cmVmCjEyOTEKJSVFT0YK',
].join('')

/** One line per text, in a two-byte font that can hold Chinese. */
function cjkLines(...texts: string[]): Buffer {
  const hex = (t: string) => [...t].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')
  const content = texts.map((t, i) => `BT /F1 12 Tf 1 0 0 1 72 ${700 - i * 20} Tm <${hex(t)}> Tj ET`).join(' ')
  const cmap = '2 beginbfrange\n<0020> <007e> <0020>\n<4e00> <9fff> <4e00>\n<ff1a> <ff1a> <ff1a>\nendbfrange'
  return Buffer.from(
    '%PDF-1.5\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj\n' +
      '4 0 obj<</Type/Font/Subtype/Type0/ToUnicode 6 0 R>>endobj\n' +
      `5 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n6 0 obj<</Length ${cmap.length}>>stream\n${cmap}\nendstream endobj\n%%EOF`,
    'latin1',
  )
}

describe('batch 48: reading an uploaded file', () => {
  let tdb: TestDb
  const root = mkdtempSync(join(tmpdir(), 'b48-read-'))
  const who: Record<string, { tenantId: string; userId: string }> = {}

  const upload = async (tenant: string, fileName: string, bytes: Buffer | string) => {
    env.session = who[tenant] ?? null
    const content = Buffer.from(bytes)
    const res = await POST(
      new Request(`${ORIGIN}/api/onboarding/sources`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'file',
          fileName,
          fileSizeBytes: content.length,
          mimeType: fileName.endsWith('.pdf') ? 'application/pdf' : 'text/csv',
          contentBase64: content.toString('base64'),
        }),
      }),
    )
    expect(res.status).toBe(201)
    return ((await res.json()) as { source: { status: string; readCode: string | null; factsProposed: number } }).source
  }
  /** "model key" of every fact from one file, and the tenant it was stored for */
  const stored = async (fileName: string) => {
    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ model: string; key: string; slug: string }>(
          `SELECT p.model_no AS model, f.attribute_key AS key, t.slug FROM fact f
             JOIN product p ON p.tenant_id = f.tenant_id AND p.id = f.subject_id
             JOIN tenant t ON t.id = f.tenant_id
             JOIN source_file s ON s.tenant_id = f.tenant_id AND s.id = f.source_file_id WHERE s.file_name = $1`,
          [fileName],
        )
      ).rows
    })
    return rows.map((r) => `${r.slug}: ${r.model} ${r.key}`).sort()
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

  it("reads a small appliance workspace's file with the appliance names, for that workspace only", async () => {
    const csv = 'Model,Rated Power,Capacity,Plug Type\nKT-5,1500W,1.7L,EU\n'
    expect(await upload('kettles', 'kettle.csv', csv)).toMatchObject({ status: 'DONE', factsProposed: 3 })
    expect(await stored('kettle.csv')).toEqual(['kettles: KT-5 capacity', 'kettles: KT-5 plug_type', 'kettles: KT-5 rated_power'])
  })

  it.each([
    ['item-first.csv', 'Item No.,Model,Wattage\n1,AB-101,36W\n2,AB-102,18W\n', ['AB-101', 'AB-102']],
    ['model-first.csv', 'Model,Item No.,Wattage\nAB-101,1,36W\nAB-102,2,18W\n', ['AB-101', 'AB-102']],
    ['item-codes.csv', 'Item No.,Model No.,Wattage\nX-9,AB-101,36W\n', ['AB-101']],
    ['only-item.csv', 'Item No.,Wattage\nX-9,36W\n1001,18W\n', ['1001', 'X-9']],
    ['only-model-no.csv', 'Model No.,Wattage\nAB-101,36W\n', ['AB-101']],
    ['xuhao.csv', '序号,型号,功率\n1,AB-101,36W\n', ['AB-101']],
    ['xuhao-last.csv', '型号,序号,功率\nAB-101,1,36W\n', ['AB-101']],
  ])('%s: the model column names the product', async (name, csv, models) => {
    await upload('lamps', name, csv)
    expect(await stored(name)).toEqual(models.map((model) => `lamps: ${model} wattage`))
  })

  it('makes no product out of an item number that only counts the rows', async () => {
    expect(await upload('lamps', 'counter.csv', 'Item No.,Wattage\n1,36W\n2,18W\n3,9W\n')).toMatchObject({
      status: 'FAILED',
      readCode: 'NO_MODEL_COLUMN',
      factsProposed: 0,
    })
    expect(await stored('counter.csv')).toEqual([])
  })

  it.each([
    ['not-from-one.csv', 'Item No.,Wattage\n11,9W\n'],
    ['restarting.csv', 'Item No.,Wattage\n1,36W\n2,18W\n1,9W\n2,5W\n'],
    ['gaps.csv', 'Item No.,Wattage\n1,36W\n2,18W\n4,9W\n'],
    ['heading.csv', 'Item No.,Wattage\n1,36W\nOutdoor,\n2,18W\n'],
    ['headings-restart.csv', 'Item No.,Name,Wattage\nIndoor,,\n1,Lamp,36W\n2,Spot,18W\nOutdoor,,\n1,Tube,9W\n2,Bulb,7W\n'],
    ['heading-above.csv', 'Item No.,Name,Wattage\nOutdoor,,\n11,Tube,9W\n12,Panel,40W\n'],
  ])('%s: short numbers without a model column name no product, and the message says to add one', async (name, csv) => {
    expect(await upload('lamps', name, csv)).toMatchObject({ status: 'FAILED', readCode: 'NO_MODEL_COLUMN', factsProposed: 0 })
    expect(await stored(name)).toEqual([])
    expect(resumeEn.sources.queue.readCodes.NO_MODEL_COLUMN).toContain('Add a column named Model')
    expect(resumeZh.sources.queue.readCodes.NO_MODEL_COLUMN).toContain('请添加名为“型号”')
  })

  it.each([
    ['totals.csv', 'Item No.,Name,Wattage\n1,Lamp,36W\n2,Spot,18W\nTotal,,54W\n1,Tube,9W\n2,Bulb,7W\nTotal,,16W\n', []],
    ['repeated-header.csv', 'Item No.,Name,Wattage\n1,Lamp,36W\n2,Spot,18W\nItem No.,Name,Wattage\n1,Tube,9W\n2,Bulb,7W\n', []],
    ['eleven-total.csv', 'Item No.,Wattage\n11,9W\n12,40W\nTotal,49W\n', []],
    ['model-total.csv', 'Model,Wattage\nAB-31,36W\nTotal,36W\nSubtotal:,36W\n合计,36W\nModel,Wattage\n', ['lamps: AB-31 wattage']],
  ])('%s: totals, repeated headers and short item numbers name no product', async (name, csv, facts) => {
    await upload('lamps', name, csv)
    expect(await stored(name)).toEqual(facts)
  })

  it.each([
    ['mixed-short.csv', 'Item No.,Name\n850,Lamp\n900,Spot\n1000,Tube\n1200,Bulb\n', 2, []],
    ['left-one.csv', 'Item No.,Wattage\n1001,36W\n12,9W\n', 1, ['lamps: 1001 wattage']],
    ['left-two.csv', 'Item No.,Wattage\nOutdoor,\n850,9W\n1000,36W\nTotal,45W\n900,5W\n', 2, ['lamps: 1000 wattage']],
  ])('%s: says how many rows were left out for a short item number', async (name, csv, count, facts) => {
    // the Name column alone yields no fact, so give the first file one
    const text = name === 'mixed-short.csv' ? csv.replace('Name', 'Wattage').replace(/Lamp|Spot|Tube|Bulb/g, '9W') : csv
    const source = await upload('lamps', name, text)
    expect(source).toMatchObject({ status: 'PARTIAL', readCode: 'ROWS_LEFT_OUT', rowsLeftOut: count })
    expect(await stored(name)).toEqual(name === 'mixed-short.csv' ? ['lamps: 1000 wattage', 'lamps: 1200 wattage'] : facts)
    for (const [locale, messages] of [
      ['en', resumeEn],
      ['zh-CN', resumeZh],
    ] as const) {
      const codes = messages.sources.queue.readCodes
      const expected = (count === 1 ? codes.ROWS_LEFT_OUT_ONE : codes.ROWS_LEFT_OUT).replace('{count}', String(count))
      const html = renderToStaticMarkup(h(SavedSources, { locale, sources: [source as never], busy: false, failed: false }))
      expect(html).toContain(expected)
      expect(parseCreateImportSourceResponse({ source }, 1)).toMatchObject({ readCode: 'ROWS_LEFT_OUT', rowsLeftOut: count })
    }
  })

  it('words the notice as asked', () => {
    expect(resumeEn.sources.queue.readCodes.ROWS_LEFT_OUT.replace('{count}', '2')).toBe(
      '2 rows were left out because their item number is only a row count or too short to name a product. Add a Model column to include them.',
    )
  })

  it('leaves nothing out, and says nothing, when a model column names the products', async () => {
    const source = await upload('lamps', 'with-model.csv', 'Item No.,Model,Wattage\n850,AB-850,9W\n900,AB-900,5W\n')
    expect(source).toMatchObject({ status: 'DONE', readCode: null })
    expect(source).not.toHaveProperty('rowsLeftOut')
  })

  it.each([
    ['grand-total.csv', 'Model,Wattage\nAB-51,36W\nGrand Total,36W\nGRAND TOTAL:,36W\n'],
    ['header-blank.csv', 'Model,Name,Wattage\nAB-52,Lamp,36W\nModel,,Wattage\n'],
  ])('%s: a grand total and a header repeated with a blank cell name no product', async (name, csv) => {
    await upload('lamps', name, csv)
    expect((await stored(name)).map((f) => f.split(' ')[1])).toEqual([name === 'grand-total.csv' ? 'AB-51' : 'AB-52'])
  })

  it('takes a total in a "label: value" line as no product', async () => {
    await upload('lamps', 'total-line.pdf', lines('Model: AB-32', 'Wattage: 36W', 'Model: Total', 'Wattage: 54W'))
    expect(await stored('total-line.pdf')).toEqual(['lamps: AB-32 wattage'])
  })

  it('reads real codes under headings, long and short ones mixed', async () => {
    await upload('lamps', 'heading-codes.csv', 'Item No.,Name,Wattage\nIndoor,,\n1001,Lamp,36W\nX-9,Spot,18W\n')
    expect(await stored('heading-codes.csv')).toEqual(['lamps: 1001 wattage', 'lamps: X-9 wattage'])
  })

  it('does not carry facts on to the earlier product after a short item number line', async () => {
    await upload('lamps', 'short-line.pdf', lines('Item No.: A-12', 'Wattage: 36W', 'Item No.: 11', 'Wattage: 9W'))
    expect(await stored('short-line.pdf')).toEqual(['lamps: A-12 wattage'])
  })

  it('takes the model, not the item number, from "label: value" lines too', async () => {
    await upload('lamps', 'lines.pdf', lines('Model: AB-7', 'Item No.: 1', 'Wattage: 36W', 'Model: AB-8', 'Item No.: X-2', 'Wattage: 18W'))
    expect(await stored('lines.pdf')).toEqual(['lamps: AB-7 wattage', 'lamps: AB-8 wattage'])
    await upload('lamps', 'lines-item.pdf', lines('Item No.: X-3', 'Wattage: 36W'))
    expect(await stored('lines-item.pdf')).toEqual(['lamps: X-3 wattage'])
  })

  const note = async (fileName: string) =>
    (
      await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (
          await tx.query<{ detail: string }>(
            'SELECT j.error_detail AS detail FROM parse_job j JOIN source_file s ON s.tenant_id = j.tenant_id AND s.id = j.source_file_id WHERE s.file_name = $1',
            [fileName],
          )
        ).rows
      })
    )[0]?.detail

  it('stores nothing from a ReportLab file whose paragraphs arrive as one line, and notes the line', async () => {
    expect(await upload('lamps', 'reportlab.pdf', Buffer.from(REPORTLAB, 'base64'))).toMatchObject({ status: 'FAILED', factsProposed: 0 })
    expect(await stored('reportlab.pdf')).toEqual([])
    expect(await note('reportlab.pdf')).toContain('page 1 line 1 (several values on one line)')
  })

  it('skips a joined line, and what follows a joined model, and reads the rest', async () => {
    const file = lines('Model: AB-21', 'Wattage: 36W', 'Model: AB-22 Wattage: 18W', 'Wattage: 9W', 'Model: AB-23', 'Wattage: 5W')
    expect(await upload('lamps', 'joined.pdf', file)).toMatchObject({ status: 'DONE', factsProposed: 2 })
    expect(await stored('joined.pdf')).toEqual(['lamps: AB-21 wattage', 'lamps: AB-23 wattage'])
    expect(await note('joined.pdf')).toContain('page 1 line 3 (several values on one line)')
  })

  it('keeps ordinary values that hold a colon', async () => {
    const file = lines('Model: AB-24', 'Dimensions: ratio 1:20', 'Material: see http://example.test/a at 10:30', 'Warranty: Note: two years')
    expect(await upload('lamps', 'colons.pdf', file)).toMatchObject({ status: 'DONE', factsProposed: 3 })
    expect(await stored('colons.pdf')).toEqual(['lamps: AB-24 dimensions', 'lamps: AB-24 material', 'lamps: AB-24 warranty_months'])
  })

  it('does the same with Chinese labels and colons, with or without a space before the next label', async () => {
    const file = cjkLines('型号：CN-1', '功率：36W', '型号：CN-2 功率：18W', '功率：9W', '型号：CN-3功率：7W', '型号：CN-4', '材质：铝 比例 1：2')
    expect(await upload('lamps', 'joined-zh.pdf', file)).toMatchObject({ status: 'DONE', factsProposed: 2 })
    expect(await stored('joined-zh.pdf')).toEqual(['lamps: CN-1 wattage', 'lamps: CN-4 material'])
  })

  it('does not read a table inside a PDF', async () => {
    const table = pdf([
      [72, 700, 'Model'],
      [200, 700, 'Wattage'],
      [72, 680, 'AB-101'],
      [200, 680, '36W'],
    ])
    expect(await upload('lamps', 'table.pdf', table)).toMatchObject({ status: 'FAILED', readCode: 'NOTHING_RECOGNISED', factsProposed: 0 })
  })

  it('says so, with an example the reader can read and two ways on', async () => {
    for (const [name, text, header, row] of [
      ['en', resumeEn.sources.queue.readCodes.NOTHING_RECOGNISED, ['Model', 'Material', 'Weight'], ['AB-101', 'Aluminium', '1.2 kg']],
      ['zh', resumeZh.sources.queue.readCodes.NOTHING_RECOGNISED, ['型号', '材质', '重量'], ['AB-101', '铝', '1.2 kg']],
    ] as const) {
      expect(text).toContain(name === 'en' ? 'Tables inside a PDF are not read' : 'PDF 里的表格不会读取')
      expect(text).toContain(header.join(' | '))
      expect(text).toContain(row.join(' | '))
      for (const tenant of ['lamps', 'kettles']) {
        const csv = `${header.join(',')}\n${row.join(',')}\n`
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
})
