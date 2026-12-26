// A4-11：审核员打开商户上传的验证文件。文件在服务器上解密，只在批准过的 KYB_DOCUMENT_VIEW 申请下读取，每次打开记一条审计。
// 密文格式与 apps/admin/src/server/kyb-submission.ts 一致：版本 1 | iv(12) | tag(16) | 密文，AAD 绑定租户。

import { createDecipheriv, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { AppError } from '@platform/core'
import type { Db } from '../../../../packages/db/src/index.ts'
import { isValidOpsUuid } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { withViewGrant, writeStaff } from './ops-kyb-manual-screening'

const EXTENSIONS: Readonly<Record<string, string>> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' }

async function decryptStored(storageKey: string, tenantId: string): Promise<Buffer> {
  const key = Buffer.from(process.env.FIELD_ENCRYPTION_KEY?.trim() ?? '', 'base64')
  const root = path.resolve(process.env.STOREFRONT_STATIC_ROOT?.trim() || '.data/storefront', 'objects')
  const file = path.resolve(root, ...storageKey.split('/').filter(Boolean))
  if (key.length !== 32 || !file.startsWith(path.join(root, 'kyb', tenantId) + path.sep)) {
    throw new AppError('external_unavailable', 'verification files cannot be read on this server')
  }
  const stored = await readFile(file).catch(() => {
    throw new AppError('external_unavailable', 'the stored file cannot be read')
  })
  try {
    if (stored[0] !== 1) throw new Error('unknown format')
    const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(1, 13), { authTagLength: 16 })
    decipher.setAAD(Buffer.from(`kyb_document:${tenantId}`))
    decipher.setAuthTag(stored.subarray(13, 29))
    return Buffer.concat([decipher.update(stored.subarray(29)), decipher.final()])
  } catch {
    throw new AppError('precondition_failed', 'the stored file failed its integrity check')
  }
}

export async function openKybDocumentInDb(
  db: Db,
  input: { readonly staffId: string; readonly caseId: string; readonly documentId: string },
): Promise<{ readonly bytes: Buffer; readonly fileName: string }> {
  const reason = '运营台打开企业验证文件'
  const staff = await writeStaff(db, input.staffId, reason)
  if (!isValidOpsUuid(input.documentId)) throw new AppError('not_found', 'document not found')
  return withViewGrant(db, staff.staffId, input.caseId, reason, async (tx, access) => {
    if (access.state !== 'granted') throw new AppError('precondition_failed', 'an approved view request is required')
    const { rows } = await tx.query<{ tenant_id: string; storage_key: string; mime_type: string; sha256: string }>(
      `SELECT tenant_id::text AS tenant_id, storage_key, mime_type, sha256 FROM kyb_document
        WHERE id = $1::uuid AND case_id = $2::uuid AND purged_at IS NULL`,
      [input.documentId, input.caseId],
    )
    const doc = rows[0]
    if (!doc) throw new AppError('not_found', 'document not found')
    const bytes = await decryptStored(doc.storage_key, doc.tenant_id)
    if (createHash('sha256').update(bytes).digest('hex') !== doc.sha256) {
      throw new AppError('precondition_failed', 'the stored file failed its integrity check')
    }
    // 商户看得到自己的文件被谁打开过
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'STAFF', $2::uuid, 'kyb.document.open', 'kyb_document', $3::uuid, '{}'::jsonb)`,
      [doc.tenant_id, staff.staffId, input.documentId],
    )
    return { bytes, fileName: `kyb-document.${EXTENSIONS[doc.mime_type] ?? 'bin'}` }
  })
}
