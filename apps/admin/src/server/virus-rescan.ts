// Files stored before the scanner existed, or while it was down, are still PENDING. This scans them later with the
// same verdict as an upload: CLEAN only after a real scan of the very bytes on record, REJECTED on a finding.
// Safe to run again and again. Each update runs inside the owning workspace's context.
import { createHash } from 'node:crypto'
import type { Db } from '@platform/db'
import { InfectedUpload, screenUpload } from './virus-scan.ts'

const WORKFLOW = 'intake.virus_rescan'
const PAGE = 100

type Pending = { id: string; tenant_id: string; name: string; key: string; sha256: string }

export async function rescanPendingUploads(
  db: Db,
  readObject: (key: string) => Promise<Buffer | null>,
  scanner: () => Promise<boolean>,
): Promise<{ clean: number; rejected: number; left: number }> {
  const total = { clean: 0, rejected: 0, left: 0 }
  // without a scanner there is nothing to do: no file is read and no row is touched
  if (!(await scanner())) return total
  let after = '00000000-0000-0000-0000-000000000000'
  for (;;) {
    const page = await db.asSystem({ workflowKey: WORKFLOW, runId: 'list' }, async (tx) => {
      const res = await tx.query<Pending>(
        `SELECT id, tenant_id, file_name AS name, storage_key AS key, sha256 FROM source_file
          WHERE scan_status = 'PENDING' AND id > $1::uuid ORDER BY id LIMIT ${PAGE}`,
        [after],
      )
      return res.rows
    })
    for (const file of page) {
      after = file.id
      // the key must lie in the owning workspace's own folder
      const bytes = file.key.split('/').includes(file.tenant_id) ? await readObject(file.key).catch(() => null) : null
      let verdict: 'CLEAN' | 'PENDING' | 'REJECTED' = 'PENDING'
      let reason: string | null = null
      if (bytes && createHash('sha256').update(bytes).digest('hex') === file.sha256.trim()) {
        try {
          verdict = await screenUpload(bytes, file.name)
        } catch (error) {
          if (!(error instanceof InfectedUpload)) throw error
          verdict = 'REJECTED'
          reason = `virus found: ${error.signature}`.slice(0, 500)
        }
      }
      if (verdict === 'PENDING') {
        total.left += 1
        continue
      }
      await db.asSystem({ workflowKey: WORKFLOW, runId: file.id, tenantId: file.tenant_id }, (tx) =>
        tx.query(
          `UPDATE source_file SET scan_status = $3, scan_reason = coalesce($4, scan_reason)
            WHERE tenant_id = $1::uuid AND id = $2::uuid AND scan_status = 'PENDING'`,
          [file.tenant_id, file.id, verdict, reason],
        ),
      )
      total[verdict === 'CLEAN' ? 'clean' : 'rejected'] += 1
    }
    if (page.length < PAGE) return total
  }
}
