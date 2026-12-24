// #7 素材直传：先登记（校验元数据），再把原始字节 PUT 回同一路由。没有预签名对象存储，字节经后台落到已配置的存储。
import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { z } from 'zod'
import {
  DEFAULT_DIRECT_UPLOAD_MAX_BYTES,
  DIRECT_ASSET_GROUPS,
  DIRECT_ASSET_ORIGIN_KINDS,
  validateDirectUploadFile,
} from '@/app/assets/direct-upload/asset-direct-upload-model'
import { readLogoImage } from '@/server/brand-store'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'

export const MAX_UPLOAD_BYTES = DEFAULT_DIRECT_UPLOAD_MAX_BYTES

export const uploadMetaSchema = z.strictObject({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((v) => !/[\p{Cc}/\\]/u.test(v)),
  mimeType: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive(),
  group: z.enum(DIRECT_ASSET_GROUPS),
  originKind: z.enum(DIRECT_ASSET_ORIGIN_KINDS),
})
export type UploadMeta = z.infer<typeof uploadMetaSchema>

const ORIGIN = { uploaded: 'UPLOADED', ai_generated: 'AI_GENERATED', licensed_stock: 'LICENSED_STOCK' } as const

/** SVG can carry script and cannot be verified from its bytes, so it is refused here. */
export function isSupportedUpload(meta: UploadMeta): boolean {
  const check = validateDirectUploadFile({ name: meta.fileName, type: meta.mimeType, size: 1 })
  return check.ok && check.normalizedMime === meta.mimeType && meta.mimeType !== 'image/svg+xml'
}

export const uploadStorage = () => {
  const bundle = getDefaultStorefrontPublishBundle()
  return bundle?.staticRootDir ? bundle.storage : null
}

async function canWrite(tx: Queryable): Promise<boolean> {
  const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
  return res.rows[0]?.allowed === true
}

export async function assertCanUpload(db: Db, session: AdminSession): Promise<void> {
  const allowed = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, canWrite)
  if (!allowed) throw new AppError('forbidden', 'insufficient permission to upload assets')
}

/** Type from the bytes themselves; null when they are not what was declared. */
function inspect(bytes: Uint8Array, mimeType: string): { ext: string; width: number | null; height: number | null } | null {
  if (mimeType === 'application/pdf') {
    return Buffer.from(bytes.subarray(0, 5)).toString('ascii') === '%PDF-' ? { ext: 'pdf', width: null, height: null } : null
  }
  const image = readLogoImage(bytes)
  return image && image.mime === mimeType ? image : null
}

/** Stores the file once per workspace and content. Returns null when the bytes are not the declared type. */
export async function storeUpload(
  db: Db,
  session: AdminSession,
  storage: NonNullable<ReturnType<typeof uploadStorage>>,
  meta: UploadMeta,
  bytes: Uint8Array,
): Promise<{ duplicate: boolean } | null> {
  const file = inspect(bytes, meta.mimeType)
  if (!file) return null
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const key = `assets/${session.tenantId}/${sha256}.${file.ext}`
  await storage.putObject({ tenantId: session.tenantId, path: key, body: bytes, contentType: meta.mimeType })

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!(await canWrite(tx))) throw new AppError('forbidden', 'insufficient permission to upload assets')
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended(app_tenant_id()::text || $1, 0))`, [sha256])
    const existing = await tx.query<{ id: string; source_file_id: string | null }>(
      `SELECT id, source_file_id FROM asset WHERE tenant_id = app_tenant_id() AND sha256 = $1 ORDER BY created_at LIMIT 1`,
      [sha256],
    )
    const found = existing.rows[0]
    if (found?.source_file_id) return { duplicate: true }

    await tx.query(
      `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
       VALUES (app_tenant_id(), $1, $2, $3, $4, $5, $6, app_user_id()) ON CONFLICT (tenant_id, sha256) DO NOTHING`,
      [meta.mimeType === 'application/pdf' ? 'PDF' : 'IMAGE', meta.fileName, meta.mimeType, bytes.byteLength, sha256, key],
    )
    const source = await tx.query<{ id: string }>(`SELECT id FROM source_file WHERE tenant_id = app_tenant_id() AND sha256 = $1`, [sha256])
    const sourceId = source.rows[0]?.id
    if (found) {
      await tx.query(`UPDATE asset SET source_file_id = $2::uuid WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [found.id, sourceId])
      return { duplicate: true }
    }
    const origin = ORIGIN[meta.originKind]
    await tx.query(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height, ai_model, tags, source_file_id)
       VALUES (app_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, ARRAY[$10::text], $11::uuid)`,
      [
        meta.mimeType === 'application/pdf' ? 'DOCUMENT' : 'IMAGE',
        origin,
        key,
        meta.mimeType,
        bytes.byteLength,
        sha256,
        file.width,
        file.height,
        // 页面不问模型名，表要求 AI 素材写明：如实记“未说明”
        origin === 'AI_GENERATED' ? 'not stated' : null,
        meta.group,
        sourceId,
      ],
    )
    return { duplicate: false }
  })
}
