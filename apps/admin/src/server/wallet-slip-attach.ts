// A5-06: keeping the slip a merchant sent with a bank transfer. Shared by both submit routes.

import { createHash } from 'node:crypto'
import type { Db, Tx } from '@platform/db'
import { requireActiveWalletMemberRole } from '@/app/api/wallet/_shared'
import type { AdminSession } from './session'
import { screenUpload } from './virus-scan'
import { MAX_TRANSFER_SLIP_UPLOAD_BYTES, type StoredTransferSlipObject } from './wallet-medium-pg'

// no repeated group: a group per four characters overflows the regex stack on files over about 3 MB
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

/** null = not a valid slip payload (bad base64, empty or over the size limit). */
export function decodeSlipBase64(content: string): Uint8Array | null {
  const clean = content.trim()
  if (!clean || clean.length % 4 !== 0 || !BASE64_RE.test(clean)) return null
  const decoded = Buffer.from(clean, 'base64')
  if (decoded.byteLength <= 0 || decoded.byteLength > MAX_TRANSFER_SLIP_UPLOAD_BYTES) return null
  return new Uint8Array(decoded)
}

/** Scanned like other merchant uploads, outside the write transaction so a slow scanner holds no database work. */
export async function screenSlip(db: Db, session: AdminSession, bytes: Uint8Array, fileName: string): Promise<'CLEAN' | 'PENDING'> {
  await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true }))
  return screenUpload(bytes, fileName)
}

/** Whether the stored key is this very file: the key carries the content hash. */
export const isSameSlip = (storageKey: string, bytes: Uint8Array): boolean => storageKey.includes(createHash('sha256').update(bytes).digest('hex'))

export async function auditSlipUpload(
  tx: Tx,
  actor: { readonly tenantId: string; readonly userId: string },
  topupId: string,
  stored: StoredTransferSlipObject,
  extra: Readonly<Record<string, string>> = {},
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.transfer_slip_uploaded', 'topup', $3::uuid, $4::jsonb)`,
    [
      actor.tenantId,
      actor.userId,
      topupId,
      JSON.stringify({
        fileName: stored.sanitizedFileName,
        fileMimeType: stored.fileMimeType,
        fileSizeBytes: stored.fileSizeBytes,
        fileSha256: stored.fileSha256,
        slipStorageKey: stored.slipStorageKey,
        ...extra,
      }),
    ],
  )
}

/** Adds the file to a pending transfer that was sent without one. A slip already there is never replaced. */
export async function attachSlipToPendingTopup(
  tx: Tx,
  actor: { readonly tenantId: string; readonly userId: string },
  topupId: string,
  stored: StoredTransferSlipObject,
  extra: Readonly<Record<string, string>> = {},
): Promise<boolean> {
  const res = await tx.query<{ id: string }>(
    `UPDATE topup SET slip_storage_key = $3
      WHERE tenant_id = $1::uuid AND id = $2::uuid AND method = 'MANUAL' AND status = 'PENDING' AND slip_storage_key IS NULL
      RETURNING id::text AS id`,
    [actor.tenantId, topupId, stored.slipStorageKey],
  )
  if (!res.rows[0]) return false
  await auditSlipUpload(tx, actor, topupId, stored, extra)
  return true
}
