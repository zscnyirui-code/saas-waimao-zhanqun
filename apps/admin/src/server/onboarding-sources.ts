// #69 / B1-15, A3-16: materials a merchant hands over in the wizard. Files go to object storage and
// source_file; links and social archives are declared in import_source. CSV, XLSX and PDF files are read
// into candidate facts on upload (source-read); everything else stays queued.
import { createHash } from 'node:crypto'
import { AppError, assertCan, isRole } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { z } from 'zod'
import { recordScan } from '@/server/asset-upload'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { contentRefusal, readSourceFile } from '@/server/source-read'
import { stripLocation } from '@/server/strip-location'
import { screenUpload } from '@/server/virus-scan'

// base64 of this stays under the 10 MB request limit of the smallest deployed nginx server block
export const MAX_SOURCE_BYTES = 7 * 1024 * 1024
export const MAX_SOURCE_REQUEST_BYTES = 10 * 1024 * 1024

const FILE_KINDS: Readonly<Record<string, string>> = {
  pdf: 'PDF',
  xlsx: 'SPREADSHEET',
  xls: 'SPREADSHEET',
  csv: 'SPREADSHEET',
  doc: 'DOCUMENT',
  docx: 'DOCUMENT',
  jpg: 'IMAGE',
  jpeg: 'IMAGE',
  png: 'IMAGE',
  webp: 'IMAGE',
  zip: 'ARCHIVE',
  json: 'OTHER',
}

/** Macro workbooks are refused by name before anything is scanned or stored. */
export class MacroWorkbook extends Error {
  readonly code = 'macro_workbook'
}
const MACRO_WORKBOOK = /\.(xlsm|xltm|xlam)$/i

const url = z
  .string()
  .max(2000)
  .regex(/^https?:\/\/[^\s]+$/)
export const createSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.enum(['file', 'social_export']),
    fileName: z.string().trim().min(1).max(200),
    fileSizeBytes: z.number().int().positive(),
    mimeType: z.string().min(1).max(200),
    contentBase64: z.base64().min(1),
  }),
  z.strictObject({ kind: z.literal('website_url'), url }),
  z.strictObject({ kind: z.literal('marketplace_link'), url, platform: z.enum(['alibaba', 'amazon', 'other']) }),
])
export type CreateSourceInput = z.infer<typeof createSourceSchema>

export interface ImportSourceRecord {
  readonly id: string
  readonly kind: 'file' | 'website_url' | 'marketplace_link' | 'social_export'
  readonly fileName: string | null
  readonly url: string | null
  readonly fileSizeBytes: number | null
  readonly status: 'PENDING' | 'PROCESSING' | 'DONE' | 'PARTIAL' | 'FAILED'
  readonly parseJobId: string | null
  readonly attempt: number
  readonly readCode: string | null
  readonly factsProposed: number
  readonly virusScanned: boolean
}

async function assertMaterialAccess(tx: Queryable, { tenantId, userId }: AdminSession, mode: 'read' | 'write'): Promise<void> {
  const res = await tx.query<{ role: string }>(
    `SELECT m.role FROM tenant t JOIN membership m ON m.tenant_id = t.id
      WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND m.user_id = $2 AND m.status = 'ACTIVE'`,
    [tenantId, userId],
  )
  const role = res.rows[0]?.role
  if (!isRole(role)) throw new AppError('forbidden', 'active membership required')
  assertCan({ role }, 'fact.manage', mode)
}

const SELECT_SOURCES = `
  SELECT * FROM (
    SELECT s.id, s.created_at,
           CASE s.kind WHEN 'OLD_WEBSITE' THEN 'website_url' WHEN 'SOCIAL_MEDIA' THEN 'social_export' ELSE 'marketplace_link' END AS kind,
           f.file_name, s.url, f.size_bytes, coalesce(f.parse_status, j.status, 'PENDING') AS status, p.id AS parse_job_id, p.attempt, p.error_code, p.facts_proposed, f.scan_status
      FROM import_source s
      LEFT JOIN source_file f ON f.tenant_id = s.tenant_id AND f.id = s.source_file_id
      LEFT JOIN LATERAL (SELECT status FROM import_job WHERE tenant_id = s.tenant_id AND import_source_id = s.id ORDER BY created_at DESC LIMIT 1) j ON true
      LEFT JOIN LATERAL (SELECT id, attempt, error_code, facts_proposed FROM parse_job WHERE tenant_id = f.tenant_id AND source_file_id = f.id ORDER BY attempt DESC LIMIT 1) p ON true
     WHERE s.tenant_id = $1
    UNION ALL
    SELECT f.id, f.created_at, 'file', f.file_name, NULL, f.size_bytes, f.parse_status, p.id, p.attempt, p.error_code, p.facts_proposed, f.scan_status
      FROM source_file f
      LEFT JOIN LATERAL (SELECT id, attempt, error_code, facts_proposed FROM parse_job WHERE tenant_id = f.tenant_id AND source_file_id = f.id ORDER BY attempt DESC LIMIT 1) p ON true
     WHERE f.tenant_id = $1 AND f.parent_source_file_id IS NULL AND f.import_job_id IS NULL AND f.kind <> 'WEBPAGE'
       AND NOT EXISTS (SELECT 1 FROM import_source s WHERE s.tenant_id = f.tenant_id AND s.source_file_id = f.id)
  ) sources`

type Row = {
  id: string
  kind: ImportSourceRecord['kind']
  file_name: string | null
  url: string | null
  size_bytes: number | string | null
  status: ImportSourceRecord['status']
  parse_job_id: string | null
  attempt: number | null
  error_code: string | null
  facts_proposed: number | null
  scan_status: string | null
}

const toRecord = (r: Row): ImportSourceRecord => ({
  id: r.id,
  kind: r.kind,
  fileName: r.file_name,
  url: r.url,
  fileSizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
  status: r.status,
  parseJobId: r.parse_job_id,
  attempt: r.attempt ?? 1,
  readCode: r.error_code,
  factsProposed: r.facts_proposed ?? 0,
  virusScanned: r.scan_status === 'CLEAN',
})

export async function listImportSources(db: Db, session: AdminSession): Promise<readonly ImportSourceRecord[]> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    await assertMaterialAccess(tx, session, 'read')
    const res = await tx.query<Row>(`${SELECT_SOURCES} ORDER BY created_at, id LIMIT 100`, [session.tenantId])
    return res.rows.map(toRecord)
  })
}

/** A file refused only for its name takes the new name and gets a new parse attempt. */
async function reopenRefused(tx: Queryable, session: AdminSession, id: string, input: { fileName: string; mimeType: string }, fileKind: string): Promise<void> {
  const res = await tx.query(
    `UPDATE source_file SET file_name = $3, mime_type = $4, kind = $5, scan_status = 'PENDING', scan_reason = NULL, parse_status = 'PENDING', parse_error = NULL
      WHERE tenant_id = $1 AND id = $2 AND scan_status = 'REJECTED' AND parse_error = 'WRONG_FORMAT' RETURNING id`,
    [session.tenantId, id, input.fileName, input.mimeType, fileKind],
  )
  if (!res.rows[0]) return
  await tx.query(
    `INSERT INTO parse_job (tenant_id, source_file_id, attempt, pipeline_version)
     SELECT tenant_id, source_file_id, max(attempt) + 1, max(pipeline_version) FROM parse_job
      WHERE tenant_id = $1 AND source_file_id = $2 GROUP BY tenant_id, source_file_id`,
    [session.tenantId, id],
  )
}

async function storeFile(
  tx: Queryable,
  session: AdminSession,
  input: Extract<CreateSourceInput, { fileName: string }>,
  scan: 'CLEAN' | 'PENDING',
): Promise<string> {
  const bytes = Buffer.from(input.contentBase64, 'base64')
  const ext = input.fileName.split('.').pop()?.toLowerCase() ?? ''
  const fileKind = FILE_KINDS[ext]
  if (!fileKind || bytes.byteLength !== input.fileSizeBytes) throw new AppError('invalid_input', 'unsupported or truncated file')
  if (bytes.byteLength > MAX_SOURCE_BYTES) throw new AppError('invalid_input', 'file too large')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const existing = await tx.query<{ id: string }>('SELECT id FROM source_file WHERE tenant_id = $1 AND sha256 = $2', [session.tenantId, sha256])
  if (existing.rows[0]) {
    const { id } = existing.rows[0]
    // the same bytes back under a name that fits them: check the file again (macros are then refused as such)
    if (input.kind === 'file' && contentRefusal(bytes, input.fileName)?.readCode !== 'WRONG_FORMAT') await reopenRefused(tx, session, id, input, fileKind)
    await recordScan(tx, sha256, scan)
    return id
  }
  const bundle = getDefaultStorefrontPublishBundle()
  if (!bundle?.staticRootDir) throw new AppError('external_unavailable', 'file storage is not configured')
  const key = `intake/${session.tenantId}/${sha256}.${ext}`
  await bundle.storage.putObject({ tenantId: session.tenantId, path: key, body: bytes, contentType: input.mimeType })
  const res = await tx.query<{ id: string }>(
    `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [session.tenantId, fileKind, input.fileName, input.mimeType, bytes.byteLength, sha256, key, session.userId],
  )
  await recordScan(tx, sha256, scan)
  return String(res.rows[0]?.id)
}

async function declareSource(tx: Queryable, session: AdminSession, kind: string, link: string | null, sourceFileId: string | null): Promise<string> {
  const find = () =>
    tx.query<{ id: string }>('SELECT id FROM import_source WHERE tenant_id = $1 AND kind = $2 AND (url = $3 OR source_file_id = $4)', [
      session.tenantId,
      kind,
      link,
      sourceFileId,
    ])
  const existing = (await find()).rows[0]
  if (existing) return existing.id
  const res = await tx.query<{ id: string }>(
    `INSERT INTO import_source (tenant_id, kind, url, source_file_id, ownership_declared_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [session.tenantId, kind, link, sourceFileId, session.userId],
  )
  return String(res.rows[0]?.id)
}

/** The first stored material completes the wizard's MATERIALS step. */
async function completeMaterialsStep(tx: Queryable, session: AdminSession): Promise<void> {
  const res = await tx.query<{ id: string }>(
    `UPDATE onboarding_session
        SET current_step = 'LAYOUT_PARSE', completed_steps = array_append(completed_steps, 'MATERIALS'), last_activity_at = statement_timestamp()
      WHERE tenant_id = $1 AND status = 'IN_PROGRESS' AND current_step = 'MATERIALS' AND NOT ('MATERIALS' = ANY (completed_steps))
      RETURNING id`,
    [session.tenantId],
  )
  if (!res.rows[0]) return
  await tx.query(
    `INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step)
     VALUES ($1, $2, $3, 'STEP_COMPLETED', 'MATERIALS'), ($1, $2, $3, 'STEP_ENTERED', 'LAYOUT_PARSE')`,
    [session.tenantId, res.rows[0].id, session.userId],
  )
}

export async function createImportSource(db: Db, session: AdminSession, request: CreateSourceInput): Promise<ImportSourceRecord> {
  let input = request
  const ctx = { tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' as const }
  let fileId: string | null = null
  // scanned outside the write transaction, after the same access check, so a slow scanner holds no database work
  let scan: 'CLEAN' | 'PENDING' = 'PENDING'
  if ('fileName' in input) {
    // before the scan and the store, so both see the bytes that are kept
    input = { ...input, contentBase64: Buffer.from(stripLocation(Buffer.from(input.contentBase64, 'base64'))).toString('base64') }
    await db.asTenant(ctx, (tx) => assertMaterialAccess(tx, session, 'write'))
    if (MACRO_WORKBOOK.test(input.fileName)) throw new MacroWorkbook('macro_workbook')
    scan = await screenUpload(Buffer.from(input.contentBase64, 'base64'), input.fileName)
  }
  const id = await db.asTenant(ctx, async (tx) => {
    await assertMaterialAccess(tx, session, 'write')
    let sourceId: string
    if ('fileName' in input) {
      sourceId = await storeFile(tx, session, input, scan)
      if (input.kind === 'social_export') sourceId = await declareSource(tx, session, 'SOCIAL_MEDIA', null, sourceId)
      else fileId = sourceId
    } else {
      // a public page on a platform we do not name is imported the same way as the merchant's own website
      const platform = input.kind === 'marketplace_link' ? input.platform : 'other'
      const kind = platform === 'alibaba' ? 'ALIBABA_STORE' : platform === 'amazon' ? 'AMAZON_STORE' : 'OLD_WEBSITE'
      sourceId = await declareSource(tx, session, kind, input.url, null)
    }
    await completeMaterialsStep(tx, session)
    return sourceId
  })
  // the upload is already stored; a read that cannot run now leaves the file queued
  if (fileId) await readSourceFile(db, session, fileId).catch((error: unknown) => console.error('source read failed', error))
  const row = await db.asTenant(ctx, async (tx) => (await tx.query<Row>(`${SELECT_SOURCES} WHERE id = $2`, [session.tenantId, id])).rows[0])
  if (!row) throw new AppError('external_unavailable', 'the source was not stored')
  return toRecord(row)
}
