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

  it('takes the model, not the item number, from "label: value" lines too', async () => {
    await upload('lamps', 'lines.pdf', lines('Model: AB-7', 'Item No.: 1', 'Wattage: 36W', 'Model: AB-8', 'Item No.: X-2', 'Wattage: 18W'))
    expect(await stored('lines.pdf')).toEqual(['lamps: AB-7 wattage', 'lamps: AB-8 wattage'])
    await upload('lamps', 'lines-item.pdf', lines('Item No.: X-3', 'Wattage: 36W'))
    expect(await stored('lines-item.pdf')).toEqual(['lamps: X-3 wattage'])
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
