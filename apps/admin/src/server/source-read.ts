// #30 / #64 / #69, B1-08, B1-09: read an uploaded CSV, XLSX or text PDF into candidate facts. Only exact
// column names and "label: value" lines are mapped; every fact is a DRAFT that a person has to confirm.
import { createHash } from 'node:crypto'
import { AppError, assertCan, isRole } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { registryPackCode } from '@/server/industry-pack-choice'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { type PdfCell, type PdfLine, readPdf, readXlsx, type SheetRows, UnreadableSource, withinTime, zipNames } from '@/server/source-text'
import { createDefaultIndustryRegistry } from '../../../../packages/industry-packs/src/index.ts'
// ponytail: apps/parser is not a dependency of admin (adding one needs the lockfile), so it is imported by path
import { readProductCsv } from '../../../parser/src/product-csv.ts'
import { importProductTableRows, suggestTableColumnMappings } from '../../../parser/src/table-importer.ts'

const PIPELINE_VERSION = 'admin-read-1'
const MAX_FACTS = 500
const MAX_READ_MS = 5_000
const READABLE = /\.(csv|xlsx|pdf)$/i
const NAME_HEADERS = ['name', 'product name', 'product', '品名', '产品名称', '名称']
// company facts have no entry in the industry dictionaries; these are the keys the company pages read
const COMPANY_LABELS: Readonly<Record<string, string>> = {
  established: 'founded_year',
  'year established': 'founded_year',
  founded: 'founded_year',
  成立年份: 'founded_year',
  'factory area': 'factory_area_sqm',
  厂房面积: 'factory_area_sqm',
  employees: 'employee_count',
  员工人数: 'employee_count',
}
/** A number only when the text is nothing but that number (with the field's own unit); otherwise the words as written. */
const companyValue = (text: string) => {
  const n = /^(\d[\d,]*)\s*(?:m2|m²|㎡|sqm|平方米|people|人|年)?$/i.exec(text.trim())?.[1]
  return n ? { t: 'number', n: Number(n.replaceAll(',', '')) } : { t: 'text', text }
}

interface Candidate {
  readonly model: string | null
  readonly attributeKey: string
  readonly value: unknown
  readonly page: number | null
  readonly quote: string
  readonly region: Record<string, unknown>
  readonly confidence: number
}

interface ReadResult {
  readonly candidates: Candidate[]
  readonly names: Map<string, string>
  readonly mapping: Record<string, string>
  readonly skipped: string[]
  readonly pages: number
}

/** The mapper for the tenant's industry: the subcategory that recognises the most of the given labels. */
function labelMapper(pack: string | null) {
  const registry = createDefaultIndustryRegistry()
  // no industry yet reads as lighting, the sign-up default; an industry without a dictionary maps nothing
  const found = registry.list().find((p) => p.code === registryPackCode(pack ?? 'lighting'))
  const chosen = found ?? registry.list()[0]
  if (!chosen) throw new AppError('internal', 'no industry dictionary')
  return (headers: readonly string[]) => {
    const options = chosen.subcategories.map((sub) => {
      const category = { registry, packCode: chosen.code, subcategoryCode: sub.code }
      const suggested = found ? suggestTableColumnMappings({ ...category, headers }) : []
      return { category, mapped: suggested.filter((m) => m.suggestedAttributeKey && m.confidence >= 0.9) }
    })
    const best = options.reduce((a, b) => (b.mapped.length > a.mapped.length ? b : a))
    return { category: best.category, mapping: Object.fromEntries(best.mapped.map((m) => [m.headerName, m.suggestedAttributeKey as string])) }
  }
}

function readSheets(
  sheets: readonly (SheetRows & { readonly page?: number })[],
  map: ReturnType<typeof labelMapper>,
  fileId: string,
  tenantId: string,
): ReadResult {
  const result: ReadResult = { candidates: [], names: new Map(), mapping: {}, skipped: [], pages: sheets.length }
  for (const { sheet, headers, rows, page } of sheets) {
    const { category, mapping } = map(headers)
    const modelColumn = Object.keys(mapping).find((h) => mapping[h] === 'model_number')
    const nameColumn = headers.find((h) => NAME_HEADERS.includes(h.trim().toLowerCase()))
    result.skipped.push(...headers.filter((h) => !mapping[h] && h !== nameColumn))
    Object.assign(result.mapping, mapping)
    if (!modelColumn) continue
    for (const { line, row } of rows) {
      const model = (row[modelColumn] ?? '').trim()
      if (!model) continue
      if (nameColumn && row[nameColumn]) result.names.set(model, row[nameColumn] as string)
      const imported = importProductTableRows({ ...category, tenantId, fileId, confirmedMapping: mapping, modelColumn, rows: [row] })
      for (const fact of imported.modelGroups.flatMap((g) => g.facts)) {
        const column = fact.provenance.rowOrRegion?.split(':').slice(2).join(':') ?? ''
        result.candidates.push({
          model,
          attributeKey: fact.attributeKey,
          value: fact.value,
          page: page ?? null,
          quote: `${sheet ? `${sheet} · ` : ''}${page ? `page ${page}, line` : 'row'} ${line} · ${column}: ${row[column] ?? ''}`,
          region: { ...(sheet ? { sheet } : {}), ...(page ? { page, line } : { row: line }), col: column },
          confidence: fact.confidence,
        })
      }
    }
  }
  return result
}

/** Which header columns each cell of a line stands under. */
const under = (cells: readonly PdfCell[], columns: readonly { x: number; end: number }[]) =>
  cells.map((c) => columns.flatMap((h, i) => (c.x < h.end && c.end > h.x ? [i] : [])))

/**
 * Tables in a PDF: a line naming the model column and at least one other is a header, and the lines under it
 * are rows. A value is taken only when its column is certain; any other row is left out, not guessed.
 */
function pdfTables(pages: readonly (readonly PdfLine[])[], map: ReturnType<typeof labelMapper>) {
  const headerOf = (line: PdfLine) => {
    const headers = line.cells.map((c) => c.text)
    if (headers.length < 2 || new Set(headers).size !== headers.length) return null
    const { mapping } = map(headers)
    const model = headers.findIndex((h) => mapping[h] === 'model_number')
    return model < 0 || Object.keys(mapping).length < 2 ? null : { headers, model }
  }
  const sheets: (SheetRows & { page: number })[] = []
  const used = new Set<PdfLine>()
  const unsure: string[] = []
  pages.forEach((lines, pageIndex) => {
    for (let at = 0; at < lines.length; at += 1) {
      const head = lines[at] as PdfLine
      const header = headerOf(head)
      if (!header) continue
      const { headers, model } = header
      used.add(head)

      // the table ends at the first jump far wider than the rows before it (a footer, the next block)
      const body: { line: number; row: PdfLine }[] = []
      let pitch = 0
      let y = head.y
      for (let next = at + 1; next < lines.length; next += 1) {
        const row = lines[next] as PdfLine
        const step = Math.abs(y - row.y)
        if (pitch > 0 && step > Math.max(pitch * 2.5, head.em * 4)) break
        if (headerOf(row)) break
        pitch = Math.max(pitch, step)
        y = row.y
        body.push({ line: next + 1, row })
        at = next
      }

      // a full row has one cell per column, and no cell standing under another column
      const columns = head.cells.map((c) => ({ x: c.x, end: c.end }))
      const full = body.filter(
        ({ row }) => row.cells.length === headers.length && under(row.cells, columns).every((u, i) => u.length === 0 || (u.length === 1 && u[0] === i)),
      )
      // full rows show how wide each column really is (a header may be centred over left-aligned values)
      for (const { row } of full)
        row.cells.forEach((c, i) => {
          const column = columns[i] as { x: number; end: number }
          column.x = Math.min(column.x, c.x)
          column.end = Math.max(column.end, c.end)
        })
      const rows = body.flatMap(({ line, row }) => {
        let places = row.cells.map((_, i) => i)
        if (!full.some((f) => f.row === row)) {
          const found = under(row.cells, columns)
          const certain = row.cells.length < headers.length && found.every((u) => u.length === 1) && new Set(found.map((u) => u[0])).size === found.length
          places = certain ? found.map((u) => u[0] as number) : []
        }
        const values = Object.fromEntries(places.map((column, i) => [headers[column] as string, row.cells[i]?.text ?? '']))
        // a model number has a digit: notes, footers and wrapped words under the table do not become products
        if (!/\d/.test(values[headers[model] as string] ?? '') || places.length < 2) {
          if (row.cells.length > 1) unsure.push(`page ${pageIndex + 1} line ${line}`)
          return []
        }
        used.add(row)
        return [{ line, row: values }]
      })
      sheets.push({ sheet: '', page: pageIndex + 1, headers, rows })
    }
  })
  return { sheets, used, unsure }
}

function readLines(pages: readonly (readonly PdfLine[])[], map: ReturnType<typeof labelMapper>, fileId: string, tenantId: string): ReadResult {
  const result: ReadResult = { candidates: [], names: new Map(), mapping: {}, skipped: [], pages: pages.length }
  let model: string | null = null
  pages.forEach((lines, pageIndex) => {
    lines.forEach(({ text: line }, lineIndex) => {
      const match = /^\s*([^:：]{1,60}?)\s*[:：]\s*(.{1,300})$/.exec(line)
      if (!match) return
      const [, label = '', value = ''] = match
      const where = {
        page: pageIndex + 1,
        quote: `page ${pageIndex + 1}, line ${lineIndex + 1} · ${line}`,
        region: { page: pageIndex + 1, line: lineIndex + 1 },
      }
      const companyKey = COMPANY_LABELS[label.toLowerCase()]
      if (companyKey) {
        result.candidates.push({ model: null, attributeKey: companyKey, value: companyValue(value), confidence: 0.93, ...where })
        return
      }
      const { category, mapping } = map([label])
      const key = mapping[label]
      if (key === 'model_number') {
        model = value.trim()
      } else if (!key || !model) {
        result.skipped.push(label)
      } else {
        const imported = importProductTableRows({
          ...category,
          tenantId,
          fileId,
          confirmedMapping: mapping,
          modelColumn: ' model',
          rows: [{ ' model': model, [label]: value }],
        }).modelGroups[0]?.facts[0]
        if (imported) result.candidates.push({ model, attributeKey: key, value: imported.value, confidence: 0.93, ...where })
      }
    })
  })
  return result
}

function readPdfFacts(pages: readonly (readonly PdfLine[])[], map: ReturnType<typeof labelMapper>, fileId: string, tenantId: string): ReadResult {
  const { sheets, used, unsure } = pdfTables(pages, map)
  const table = readSheets(sheets, map, fileId, tenantId)
  const rest = readLines(
    pages.map((lines) => lines.map((line) => (used.has(line) ? { ...line, text: '' } : line))),
    map,
    fileId,
    tenantId,
  )
  return {
    candidates: [...table.candidates, ...rest.candidates],
    names: table.names,
    mapping: { ...rest.mapping, ...table.mapping },
    skipped: [...table.skipped, ...unsure, ...rest.skipped],
    pages: pages.length,
  }
}

function readBytes(bytes: Buffer, fileName: string, pack: string | null, fileId: string, tenantId: string): ReadResult {
  const map = labelMapper(pack)
  const ext = READABLE.exec(fileName)?.[1]?.toLowerCase()
  if (ext === 'pdf') return readPdfFacts(readPdf(bytes), map, fileId, tenantId)
  if (ext === 'xlsx') return readSheets(readXlsx(bytes), map, fileId, tenantId)
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  if (text.includes('\uFFFD') || text.includes('\0')) throw new UnreadableSource('NOT_UTF8', 'save the CSV as UTF-8 and upload it again')
  const csv = readProductCsv(text)
  return readSheets([{ sheet: '', headers: csv.headers, rows: [...csv.rows()] }], map, fileId, tenantId)
}

/** The first bytes (hex) each binary type must start with; anything else is text and must not contain a NUL. */
const FILE_HEADS: Readonly<Record<string, string>> = {
  pdf: '255044462d',
  xlsx: '504b0304',
  docx: '504b0304',
  zip: '504b0304',
  xls: 'd0cf11e0a1b11ae1',
  doc: 'd0cf11e0a1b11ae1',
  jpg: 'ffd8ff',
  jpeg: 'ffd8ff',
  png: '89504e470d0a1a0a',
  webp: '52494646',
}

const signatureOk = (bytes: Buffer, fileName: string) => {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  const head = FILE_HEADS[ext]
  if (!head) return !bytes.includes(0)
  return bytes.toString('hex', 0, head.length / 2) === head && (ext !== 'webp' || bytes.toString('latin1', 8, 12) === 'WEBP')
}

/** Why a file is refused before it is read, or null. */
export function contentRefusal(bytes: Buffer, fileName: string): UnreadableSource | null {
  const wrong = new UnreadableSource('WRONG_FORMAT', 'the content does not match the file extension')
  if (!signatureOk(bytes, fileName)) return wrong
  if (!/\.docx$/i.test(fileName)) return null
  try {
    const names = zipNames(bytes)
    if (names.some((name) => name.toLowerCase().endsWith('vbaproject.bin'))) return new UnreadableSource('MACRO', 'the file contains macros')
    // an Excel package has [Content_Types].xml too; only a Word one has word/ parts
    return names.includes('[Content_Types].xml') && names.some((name) => name.startsWith('word/')) ? null : wrong
  } catch (error) {
    if (error instanceof UnreadableSource) return error
    throw error
  }
}

async function assertWriter(tx: Queryable, { tenantId, userId }: AdminSession): Promise<void> {
  const res = await tx.query<{ role: string }>(`SELECT role FROM membership WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`, [tenantId, userId])
  const role = res.rows[0]?.role
  if (!isRole(role)) throw new AppError('forbidden', 'active membership required')
  assertCan({ role }, 'fact.manage', 'write')
}

async function productFor(tx: Queryable, model: string, name: string | undefined): Promise<string> {
  const found = await tx.query<{ id: string }>(
    'SELECT id FROM product WHERE tenant_id = app_tenant_id() AND (model_no = $1 OR sku = $1) ORDER BY created_at LIMIT 1',
    [model],
  )
  if (found.rows[0]) return found.rows[0].id
  const prefix = model
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
  const slug = `${prefix || 'product'}-${createHash('sha256').update(model).digest('hex').slice(0, 8)}`
  const title = (name ?? model).slice(0, 200)
  const created = await tx.query<{ id: string }>(
    `INSERT INTO product (tenant_id, model_no, name_zh, slug, status) VALUES (app_tenant_id(), $1, $2, $3, 'DRAFT') RETURNING id`,
    [model.slice(0, 120), title, slug],
  )
  const id = String(created.rows[0]?.id)
  await tx.query(
    `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id)
     VALUES (app_tenant_id(), $1, 1, jsonb_build_object('nameZh', $2::text, 'slug', $3::text, 'status', 'DRAFT'), 'USER', app_user_id())`,
    [id, title, slug],
  )
  return id
}

/** Adds the candidates the ledger does not already hold from this file; returns how many were added. */
async function proposeFacts(tx: Queryable, fileId: string, result: ReadResult): Promise<number> {
  const products = new Map<string, string>()
  let added = 0
  for (const c of result.candidates.slice(0, MAX_FACTS)) {
    let subjectId: string | null = null
    if (c.model !== null) {
      subjectId = products.get(c.model) ?? (await productFor(tx, c.model, result.names.get(c.model)))
      products.set(c.model, subjectId)
    }
    const value = c.value as { unit?: string }
    const res = await tx.query(
      `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, source_file_id, source_page, source_quote,
                         source_region, confidence, status)
       SELECT app_tenant_id(), $1::text, $2::uuid, $3::text, $4::jsonb, $5::text, 'EXTRACTED', $6::uuid, $7::int, $8::text, $9::jsonb, $10::numeric, 'DRAFT'
        WHERE NOT EXISTS (SELECT 1 FROM fact WHERE tenant_id = app_tenant_id() AND source_file_id = $6::uuid AND attribute_key = $3::text
                             AND subject_id IS NOT DISTINCT FROM $2::uuid AND value = $4::jsonb)`,
      [
        c.model === null ? 'COMPANY' : 'PRODUCT',
        subjectId,
        c.attributeKey,
        JSON.stringify(c.value),
        value.unit ?? null,
        fileId,
        c.page,
        c.quote,
        JSON.stringify(c.region),
        c.confidence,
      ],
    )
    added += res.rowCount ?? 0
  }
  return added
}

/**
 * Runs one PENDING parse job in this process (no parse worker is deployed). Files this reader does not
 * handle stay queued. Creates the first job for the file when given a source_file id that has none.
 */
export async function readSourceFile(db: Db, session: AdminSession, fileId: string): Promise<void> {
  const storage = getDefaultStorefrontPublishBundle()?.storage
  if (!storage) return
  const ctx = { tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' as const }
  const file = await db.asTenant(ctx, async (tx) => {
    await assertWriter(tx, session)
    const res = await tx.query<{ name: string; key: string; pack: string | null }>(
      `SELECT f.file_name AS name, f.storage_key AS key, t.industry_pack AS pack FROM source_file f JOIN tenant t ON t.id = f.tenant_id
        WHERE f.tenant_id = $1 AND f.id = $2 AND f.scan_status <> 'REJECTED'`,
      [session.tenantId, fileId],
    )
    return res.rows[0]
  })
  if (!file) return
  const stored = await storage.getObject({ tenantId: session.tenantId, path: file.key })
  if (!stored) return
  const bytes = Buffer.from(stored.body)

  // Virus scanning and CLEAN are decided at upload (virus-scan.ts); reading can only refuse
  const refusal = contentRefusal(bytes, file.name)
  // a genuine file this reader does not handle stays queued, with nothing written
  if (!refusal && !READABLE.test(file.name)) return
  let rejected = refusal !== null && refusal.readCode !== 'UNREADABLE'
  let result: ReadResult | null = null
  let failure: { code: string; detail: string } | null = null
  if (refusal) failure = { code: refusal.readCode, detail: refusal.message }
  else {
    try {
      result = withinTime(MAX_READ_MS, () => readBytes(bytes, file.name, file.pack, fileId, session.tenantId))
      // repeated rows are one value, so they must not count against MAX_FACTS
      const seen = new Set<string>()
      result = {
        ...result,
        candidates: result.candidates.filter((c) => {
          const key = JSON.stringify([c.model, c.attributeKey, c.value])
          return !seen.has(key) && seen.add(key)
        }),
      }
    } catch (error) {
      rejected = error instanceof UnreadableSource && error.readCode === 'MACRO'
      failure = {
        code: error instanceof UnreadableSource ? error.readCode : 'UNREADABLE',
        detail: error instanceof AppError ? error.message : 'the file is damaged or uses an unsupported layout',
      }
    }
  }

  await db.asTenant(ctx, async (tx) => {
    // one reader at a time per file
    await tx.query('SELECT id FROM source_file WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [session.tenantId, fileId])
    let job = (
      await tx.query<{ id: string; status: string }>(
        'SELECT id, status FROM parse_job WHERE tenant_id = $1 AND source_file_id = $2 ORDER BY attempt DESC LIMIT 1',
        [session.tenantId, fileId],
      )
    ).rows[0]
    job ??= (
      await tx.query<{ id: string; status: string }>(
        'INSERT INTO parse_job (tenant_id, source_file_id, pipeline_version) VALUES ($1, $2, $3) RETURNING id, status',
        [session.tenantId, fileId, PIPELINE_VERSION],
      )
    ).rows[0]
    if (job?.status !== 'PENDING') return

    const proposed = result ? await proposeFacts(tx, fileId, result) : 0
    if (result && result.candidates.length === 0) {
      const hasModel = Object.values(result.mapping).includes('model_number')
      failure = {
        code: !hasModel && Object.keys(result.mapping).length > 0 ? 'NO_MODEL_COLUMN' : 'NOTHING_RECOGNISED',
        detail: `nothing could be mapped with certainty: ${result.skipped.slice(0, 20).join(', ')}`,
      }
    }
    let status = failure ? 'FAILED' : 'DONE'
    const overLimit = (result?.candidates.length ?? 0) - MAX_FACTS
    if (!failure && overLimit > 0) {
      status = 'PARTIAL'
      // the number first: the file list reads it back
      failure = { code: 'TOO_MANY_FACTS', detail: `${overLimit} values not stored: one file can store at most ${MAX_FACTS}` }
    }
    await tx.query(
      `UPDATE parse_job SET status = $3, error_code = $4, error_detail = $5, facts_proposed = $6, pages_total = $7::int, pages_done = coalesce($7::int, 0),
              column_mapping = $8::jsonb, started_at = statement_timestamp(), finished_at = statement_timestamp()
        WHERE tenant_id = $1 AND id = $2`,
      [
        session.tenantId,
        job.id,
        status,
        failure?.code ?? null,
        failure?.detail ?? (result?.skipped.length ? `needs review: ${result.skipped.slice(0, 20).join(', ')}` : null),
        proposed,
        result?.pages ?? null,
        result && Object.keys(result.mapping).length ? JSON.stringify(result.mapping) : null,
      ],
    )
    await tx.query(
      `UPDATE source_file SET scan_status = CASE WHEN $3::boolean THEN 'REJECTED' ELSE scan_status END, scan_reason = coalesce($4, scan_reason),
              parse_status = $5, parse_error = $6 WHERE tenant_id = $1 AND id = $2`,
      [session.tenantId, fileId, rejected, rejected ? (failure?.detail ?? null) : null, status, failure?.code ?? null],
    )
  })
}
