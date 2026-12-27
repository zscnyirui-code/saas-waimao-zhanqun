// B1-03 virus scan of stored uploads: every PENDING source_file of every workspace is read from disk, checked against
// its row, scanned and written as CLEAN or REJECTED. Run by apps/admin/scripts/scan-uploads.ts with the worker
// database login. No file or network work happens inside a transaction.
// Relative and package imports only: the script runs under plain node.
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { FileScanner, FileScanResult } from '@platform/adapters/file-scan-clamd'
import type { Db } from '@platform/db'
import { contentRefusal } from './content-check.ts'
import { zipNames } from './source-text.ts'

/** A run is started every five minutes; it ends well before the next one. */
export const MAX_RUN_MS = 3 * 60_000

/** One file may not use up the run: three that never get an answer still leave time for the others. */
const FILE_LIMIT_MS = 30_000
const WORKFLOW = 'b1.file_scan'
/** Types the content checks cover; any other stays PENDING unless a virus is found in it. */
const CHECKED = /\.(jpe?g|png|webp|pdf|xlsx)$/i

export interface ScanOptions {
  readonly scanner: FileScanner
  readonly storageRoot: string
  readonly now?: Date
  readonly batchSize?: number
  readonly maxRunMs?: number
}

export interface ScanCounts {
  configured: boolean
  /** the scanner could not be reached or is set up wrongly */
  unreachable: boolean
  /** files the scanner answered clean or infected */
  scanned: number
  clean: number
  rejected: number
  unsupported: number
  scannerErrors: number
  missing: number
  mismatched: number
}

interface Claimed {
  readonly id: string
  readonly tenant_id: string
  readonly file_name: string
  readonly storage_key: string
  readonly sha256: string
  readonly size_bytes: number | string
  readonly previous: Date | string | null
}

/** The stored bytes of exactly this row, or why they can not be used. Never reads outside <root>/objects. */
async function storedBytes(root: string, file: Claimed): Promise<Buffer | 'missing' | 'mismatched'> {
  try {
    const objects = await realpath(path.join(root, 'objects'))
    const inside = async (target: string) => {
      const real = await realpath(target)
      if (!real.startsWith(objects + path.sep)) throw new Error('outside the storage')
      return real
    }
    const target = path.resolve(objects, ...file.storage_key.split('/').filter(Boolean))
    if (!target.startsWith(objects + path.sep)) return 'missing'
    const meta = JSON.parse(await readFile(await inside(`${target}.__meta__.json`), 'utf8')) as { tenantId?: unknown }
    if (meta.tenantId !== file.tenant_id) return 'missing'
    const real = await inside(target)
    if ((await stat(real)).size !== Number(file.size_bytes)) return 'mismatched'
    const bytes = await readFile(real)
    return createHash('sha256').update(bytes).digest('hex') === file.sha256 ? bytes : 'mismatched'
  } catch {
    return 'missing'
  }
}

/** The result for a file the scanner called clean; null when its type can not be checked. */
function contentVerdict(bytes: Buffer, fileName: string): { status: 'CLEAN' | 'REJECTED'; reason: string | null } | null {
  const ext = CHECKED.exec(fileName)?.[1]?.toLowerCase()
  if (!ext) return null
  const refusal = contentRefusal(bytes, fileName)
  if (refusal) return { status: 'REJECTED', reason: refusal.message }
  if (ext === 'xlsx') {
    // names only: unpacking or parsing a crafted workbook could hold up every workspace
    let names: string[]
    try {
      names = zipNames(bytes)
    } catch {
      return null
    }
    if (names.some((name) => name.toLowerCase().endsWith('vbaproject.bin'))) return { status: 'REJECTED', reason: 'the spreadsheet contains macros' }
    if (!names.includes('xl/workbook.xml')) return null
  }
  return { status: 'CLEAN', reason: null }
}

/** The answer of the scanner, or null when the time limit passes first. A crash counts as a bad answer. */
async function scanWithin(scanner: FileScanner, bytes: Uint8Array, ms: number): Promise<FileScanResult | null> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  const answer = Promise.resolve()
    .then(() => scanner.scan(bytes))
    .catch((): FileScanResult => ({ status: 'error', reason: 'bad_reply' }))
  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

export async function scanPendingUploads(db: Db, o: ScanOptions): Promise<ScanCounts> {
  const counts: ScanCounts = {
    configured: o.scanner.configured !== false,
    unreachable: false,
    scanned: 0,
    clean: 0,
    rejected: 0,
    unsupported: 0,
    scannerErrors: 0,
    missing: 0,
    mismatched: 0,
  }
  if (!counts.configured) return counts

  const claimedAt = (o.now ?? new Date()).toISOString()
  const deadline = Date.now() + (o.maxRunMs ?? MAX_RUN_MS)
  const ctx = { workflowKey: WORKFLOW, runId: claimedAt }
  // One row at a time, marked just before it is scanned: a file that ends the process leaves only itself marked and
  // so comes behind all the others next time.
  const claim = () =>
    db.asSystem(ctx, async (tx) => {
      const res = await tx.query<Claimed & Record<string, unknown>>(
        `WITH due AS (
           SELECT id, tenant_id, scan_tried_at AS previous FROM source_file
            WHERE scan_status = 'PENDING' AND (scan_tried_at IS NULL OR scan_tried_at <= $1::timestamptz - interval '1 hour')
            ORDER BY scan_tried_at NULLS FIRST, created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
         UPDATE source_file f SET scan_tried_at = $1::timestamptz, scan_tries = least(f.scan_tries + 1, 1000)
           FROM due WHERE f.tenant_id = due.tenant_id AND f.id = due.id
         RETURNING f.id, f.tenant_id, f.file_name, f.storage_key, f.sha256, f.size_bytes, due.previous`,
        [claimedAt],
      )
      return res.rows[0]
    })
  /** Takes back a try that says nothing about the file; with `at` also its place in the queue. */
  const giveBack = (file: Claimed, at: Date | string | null) =>
    db.asSystem({ ...ctx, tenantId: file.tenant_id }, (tx) =>
      tx.query(
        `UPDATE source_file SET scan_tried_at = $4::timestamptz, scan_tries = greatest(scan_tries - 1, 0)
          WHERE tenant_id = $1 AND id = $2 AND scan_tried_at = $3::timestamptz`,
        [file.tenant_id, file.id, claimedAt, at && new Date(at).toISOString()],
      ),
    )

  /** Writes only while the row is still the one that was claimed and scanned. */
  const write = async (file: Claimed, status: 'CLEAN' | 'REJECTED', reason: string | null, virus = false): Promise<boolean> => {
    const res = await db.asSystem({ ...ctx, tenantId: file.tenant_id }, (tx) =>
      tx.query(
        `UPDATE source_file SET scan_status = $7, scan_reason = $8,
                parse_error = CASE WHEN $9::boolean AND parse_error = 'WRONG_FORMAT' THEN NULL ELSE parse_error END
          WHERE tenant_id = $1 AND id = $2 AND sha256 = $3 AND storage_key = $4 AND file_name = $5 AND scan_tried_at = $6::timestamptz
            AND scan_status = 'PENDING' RETURNING id`,
        [file.tenant_id, file.id, file.sha256, file.storage_key, file.file_name, claimedAt, status, reason, virus],
      ),
    )
    return res.rows.length === 1
  }

  for (let n = 0; n < (o.batchSize ?? 100) && Date.now() < deadline; n += 1) {
    const file = await claim()
    if (!file) break
    const bytes = await storedBytes(o.storageRoot, file)
    if (typeof bytes === 'string') {
      counts[bytes] += 1
      continue
    }
    const result = await scanWithin(o.scanner, bytes, Math.max(0, Math.min(FILE_LIMIT_MS, deadline - Date.now())))
    if (!result) {
      counts.scannerErrors += 1
      continue
    }
    if (result.status === 'not_configured') {
      counts.configured = false
      await giveBack(file, file.previous)
      break
    }
    if (result.status === 'error') {
      counts.scannerErrors += 1
      if (result.reason !== 'unavailable' && result.reason !== 'misconfigured') continue
      counts.unreachable = true
      // the file waits its hour, but an outage is no failed check of it
      await giveBack(file, claimedAt)
      break
    }
    counts.scanned += 1
    if (result.status === 'infected') {
      if (await write(file, 'REJECTED', `virus found: ${result.signature}`, true)) counts.rejected += 1
      continue
    }
    const verdict = contentVerdict(bytes, file.file_name)
    if (!verdict) counts.unsupported += 1
    else if (await write(file, verdict.status, verdict.reason)) counts[verdict.status === 'CLEAN' ? 'clean' : 'rejected'] += 1
  }
  return counts
}

/** One run for the script: prints one line without any name, id or virus, and returns the exit status. */
export async function runUploadScan(db: Db, o: ScanOptions): Promise<number> {
  try {
    const counts = await scanPendingUploads(db, o)
    const pending = await db.asSystem({ workflowKey: WORKFLOW, runId: 'count' }, async (tx) => {
      const res = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM source_file WHERE scan_status = 'PENDING'`)
      return res.rows[0]?.n ?? 0
    })
    const note = !counts.configured ? 'no scanner is configured, ' : counts.unreachable ? 'the scanner can not be reached, ' : ''
    console.log(`file scan: ${note}${counts.scanned} scanned, ${counts.clean} clean, ${counts.rejected} rejected, ${pending} still pending`)
    return counts.unreachable ? 1 : 0
  } catch (error) {
    // only the code: a message may carry a path or an id
    console.log(`file scan: failed (${String((error as { code?: unknown }).code ?? 'unknown error')})`)
    return 1
  }
}
