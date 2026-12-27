// A4-11: delete verification files whose retention has ended (spec 5.5: per country, counted from the end of the
// relationship). A file is due on its own or its case's purge_after date; without one, once the workspace has been closed
// for the configured number of days. No periods configured means only dated files are deleted: none is invented here.
// Nothing is deleted while an authority's request or a payment dispute is open. The row stays as proof (purged_at, sensitive fields cleared) and each deletion is audited.
import { randomUUID } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Db } from '@platform/db'

/** days after closure, by registration country (ISO alpha-2), with an optional "default" */
export type KybRetentionDays = Readonly<Record<string, number>>

export function parseKybRetentionDays(raw: unknown): KybRetentionDays {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('kyb_file_retention_days must be an object')
  for (const [country, days] of Object.entries(raw)) {
    if (!/^([A-Z]{2}|default)$/.test(country) || !Number.isInteger(days) || (days as number) < 1) {
      throw new Error(`kyb_file_retention_days.${country} must be a whole number of days under a country code or "default"`)
    }
  }
  return raw as KybRetentionDays
}

const DUE = `
  SELECT d.id::text AS id, d.tenant_id::text AS tenant_id, d.storage_key
    FROM kyb_document d
    JOIN kyb_case k ON k.tenant_id = d.tenant_id AND k.id = d.case_id
    JOIN tenant t ON t.id = d.tenant_id
   WHERE d.purged_at IS NULL
     AND ($2::uuid IS NULL OR d.id = $2::uuid)
     -- legal hold, the same rule as workspace offboarding (ops-tenant-offboard.ts)
     AND NOT EXISTS (SELECT 1 FROM official_request o WHERE o.tenant_id = d.tenant_id AND o.status IN ('RECEIVED', 'IN_REVIEW'))
     AND NOT EXISTS (SELECT 1 FROM dispute x WHERE x.tenant_id = d.tenant_id AND x.status IN ('OPEN', 'SUBMITTED'))
     AND CASE WHEN coalesce(d.purge_after, k.purge_after) IS NOT NULL
              THEN coalesce(d.purge_after, k.purge_after) <= (now() AT TIME ZONE 'UTC')::date
              ELSE t.status = 'CLOSED' AND t.closed_at + make_interval(days => coalesce($1::jsonb ->> k.registration_country::text, $1::jsonb ->> 'default')::int) <= now()
         END
   ORDER BY d.created_at, d.id`

export async function purgeExpiredKybFiles(db: Db, input: { readonly staticRoot: string; readonly days: KybRetentionDays }) {
  const run = { workflowKey: 'kyb.file_retention', runId: randomUUID() }
  const due = await db.asSystem(run, async (tx) => {
    const { rows } = await tx.query<{ id: string; tenant_id: string; storage_key: string }>(DUE, [JSON.stringify(input.days), null])
    return rows
  })
  const objects = path.resolve(input.staticRoot, 'objects')
  // a wrong storage root must not mark files as deleted while they are still on disk
  if (due.length > 0) await stat(path.join(objects, 'kyb'))
  let failed = 0
  let purged = 0
  for (const doc of due) {
    try {
      const file = path.resolve(objects, ...doc.storage_key.split('/').filter(Boolean))
      if (!file.startsWith(path.join(objects, 'kyb', doc.tenant_id) + path.sep)) throw new Error('unexpected storage key')
      purged += await db.asSystem(run, async (tx) => {
        // Lock the workspace (a new hold or a reopening waits for us), then ask again whether this file is still due.
        // Two statements: the second one must see whatever was committed while the lock was awaited.
        await tx.query('SELECT 1 FROM tenant WHERE id = $1::uuid FOR UPDATE', [doc.tenant_id])
        const still = await tx.query(`${DUE} FOR UPDATE OF d, k`, [JSON.stringify(input.days), doc.id])
        if (still.rows.length === 0) return 0
        await Promise.all([file, `${file}.__meta__.json`].map((f) => rm(f, { force: true })))
        const changed = await tx.query(
          `UPDATE kyb_document SET storage_key = NULL, file_name = NULL, doc_number_enc = NULL, ocr_fields_enc = NULL, purged_at = now()
            WHERE id = $1::uuid AND purged_at IS NULL RETURNING id`,
          [doc.id],
        )
        if (changed.rows.length === 0) return 0
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1::uuid, 'SYSTEM', NULL, 'kyb.document.purge', 'kyb_document', $2::uuid, '{}'::jsonb)`,
          [doc.tenant_id, doc.id],
        )
        return 1
      })
    } catch (error) {
      failed += 1
      console.error(`kyb file retention: document ${doc.id} not deleted:`, error instanceof Error ? error.message : error)
    }
  }
  return { purged, failed }
}
