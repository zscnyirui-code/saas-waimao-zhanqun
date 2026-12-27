// A5-06：确认到账的员工打开商户上传的转账水单。文件由商户后台写在静态根目录的 objects/ 下（明文），
// 路径必须属于这笔充值所在的工作区，内容要与文件名里的哈希一致，每次打开记一条审计。

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { AppError } from '@platform/core'
import type { Db } from '../../../../packages/db/src/index.ts'

const CONTENT_KEY = /^([0-9a-f]{64})\.(pdf|png|jpg)$/

export async function openTopupSlipInDb(
  db: Db,
  input: { readonly staffId: string; readonly topupId: string },
): Promise<{ readonly bytes: Buffer; readonly fileName: string }> {
  return db.asPlatform({ staffId: input.staffId, reason: '运营台打开银行转账水单' }, async (tx) => {
    const { rows } = await tx.query<{ tenant_id: string; slip_storage_key: string | null }>(
      `SELECT tenant_id::text AS tenant_id, slip_storage_key FROM topup WHERE id = $1::uuid AND method = 'MANUAL'`,
      [input.topupId],
    )
    const topup = rows[0]
    const key = topup?.slip_storage_key
    if (!topup || !key) throw new AppError('not_found', 'transfer slip not found')
    // the merchant's JSON submit may carry any key: only this workspace's own uploaded slips are read
    const prefix = `wallets/${topup.tenant_id}/transfer-slips/`
    const name = key.startsWith(prefix) ? CONTENT_KEY.exec(key.slice(prefix.length)) : null
    if (!name) throw new AppError('not_found', 'transfer slip not found')
    const root = path.resolve(process.env.STOREFRONT_STATIC_ROOT?.trim() || '.data/storefront', 'objects')
    const bytes = await readFile(path.join(root, ...key.split('/'))).catch(() => {
      throw new AppError('external_unavailable', 'the stored file cannot be read')
    })
    if (createHash('sha256').update(bytes).digest('hex') !== name[1]) {
      throw new AppError('precondition_failed', 'the stored file failed its integrity check')
    }
    // 商户看得到自己的文件被谁打开过
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'STAFF', $2::uuid, 'wallet.transfer_slip.open', 'topup', $3::uuid, '{}'::jsonb)`,
      [topup.tenant_id, input.staffId, input.topupId],
    )
    return { bytes, fileName: `transfer-slip.${name[2]}` }
  })
}
