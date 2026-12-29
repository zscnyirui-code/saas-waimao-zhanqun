import { AppError, isAppError } from '@platform/core'
import type { Queryable } from '@platform/db'
import { DEFAULT_TENANT_STORAGE_QUOTA_BYTES } from '../../storage-and-media/src/types.ts'

// A5-15 / R-061: the storage limit of a workspace. What counts is what the merchant keeps in the library and
// the material files (source_file, asset, asset_rendition), each file once: records of the same stored object, and
// records with the same content (an onboarding photo is kept both as material and as a library photo). Verification documents,
// transfer slips and buyers' attachments live in their own tables and are never counted or refused.

export type StorageUse = { readonly usedBytes: bigint; readonly limitBytes: bigint }

const FILES = `SELECT storage_key, sha256, size_bytes FROM source_file WHERE tenant_id = app_tenant_id()
  UNION ALL SELECT storage_key, sha256, size_bytes FROM asset WHERE tenant_id = app_tenant_id()
  UNION ALL SELECT storage_key, NULL, size_bytes FROM asset_rendition WHERE tenant_id = app_tenant_id()`

// one row per stored object, then one per content
const COUNTED = `SELECT max(bytes) AS bytes FROM (
    SELECT storage_key, max(sha256) AS content, max(size_bytes) AS bytes FROM (${FILES}) f GROUP BY storage_key) o
  GROUP BY COALESCE(content, storage_key)`

/** `tx` is a tenant transaction. */
export async function readStorageUse(tx: Queryable): Promise<StorageUse> {
  const { rows } = await tx.query<{ used: string; own: string | null }>(
    `SELECT (SELECT COALESCE(sum(bytes), 0) FROM (${COUNTED}) c)::text AS used,
            (SELECT free_limit_storage_bytes::text FROM tenant WHERE id = app_tenant_id()) AS own`,
  )
  return { usedBytes: BigInt(rows[0]?.used ?? 0), limitBytes: BigInt(rows[0]?.own ?? DEFAULT_TENANT_STORAGE_QUOTA_BYTES) }
}

/**
 * Call in the transaction that records an uploaded file, before the insert. Uploads of one workspace are
 * taken one at a time, so two of them cannot both take the last room. A file already recorded takes none, under its key
 * or by its content (`sha256` of the bytes to be stored).
 */
export async function assertStorageRoom(tx: Queryable, file: { readonly storageKey: string; readonly bytes: number; readonly sha256?: string }): Promise<void> {
  await tx.query(LOCK)
  const stored = await tx.query(`SELECT 1 FROM (${FILES}) f WHERE storage_key = $1 OR sha256 = $2 LIMIT 1`, [file.storageKey, file.sha256 ?? null])
  if (stored.rows.length) return
  const { usedBytes, limitBytes } = await readStorageUse(tx)
  if (usedBytes + BigInt(file.bytes) <= limitBytes) return
  throw storageFull({ usedBytes, limitBytes })
}

/**
 * For a write that adds files and drops others (new website sizes of a photo): refused only when the workspace ends up
 * over the limit and with more than before, so replacing files works in a full workspace. `tx` is rolled back by the
 * refusal. Takes the same lock as `assertStorageRoom`.
 */
export async function keepWithinStorageLimit(tx: Queryable, change: () => Promise<void>): Promise<void> {
  await tx.query(LOCK)
  const before = await readStorageUse(tx)
  await change()
  const after = await readStorageUse(tx)
  if (after.usedBytes > after.limitBytes && after.usedBytes > before.usedBytes) throw storageFull(before)
}

const LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('storage:' || app_tenant_id()::text, 0))`
const storageFull = ({ usedBytes, limitBytes }: StorageUse) =>
  new AppError('validation_failed', 'storage is full', { reason: 'storage_full', usedBytes: String(usedBytes), limitBytes: String(limitBytes) })

/** The figures of a refusal by `assertStorageRoom`, or null for any other error. */
export function storageFullOf(error: unknown): { readonly usedBytes: string; readonly limitBytes: string } | null {
  if (!isAppError(error)) return null
  const details = error.details as { reason?: unknown; usedBytes?: string; limitBytes?: string } | undefined
  return details?.reason === 'storage_full' ? { usedBytes: String(details.usedBytes), limitBytes: String(details.limitBytes) } : null
}
