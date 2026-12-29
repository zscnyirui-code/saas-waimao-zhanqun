// #7 素材直传：先登记（校验元数据），再把原始字节 PUT 回同一路由。没有预签名对象存储，字节经后台落到已配置的存储。

import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { assertStorageRoom } from '@platform/db-repositories/storage-quota'
import { z } from 'zod'
import {
  DEFAULT_DIRECT_UPLOAD_MAX_BYTES,
  DIRECT_ASSET_GROUPS,
  DIRECT_ASSET_ORIGIN_KINDS,
  validateDirectUploadFile,
} from '@/app/assets/direct-upload/asset-direct-upload-model'
import { ASSET_FOLDER_NAME_MAX_LENGTH, ASSET_PROVENANCE_TAGS } from '@/app/assets/upload/asset-upload-model'
import { readLogoImage } from '@/server/brand-store'
import { getDefaultStorefrontPublishBundle, writeStorefrontObjectToDisk } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { contentRefusal } from '@/server/source-read'
import { stripLocation } from '@/server/strip-location'
import { CONTENT_LOCK_SQL, screenUpload } from '@/server/virus-scan'

export const MAX_UPLOAD_BYTES = DEFAULT_DIRECT_UPLOAD_MAX_BYTES

export const folderNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(ASSET_FOLDER_NAME_MAX_LENGTH)
  .refine((v) => !/[\p{Cc}/\\]/u.test(v))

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
  // 分组上传页另带的两项，随素材存在 tags 里
  folderName: folderNameSchema.optional(),
  provenanceTag: z.enum(ASSET_PROVENANCE_TAGS).optional(),
})
export type UploadMeta = z.infer<typeof uploadMetaSchema>

const ORIGIN = { uploaded: 'UPLOADED', ai_generated: 'AI_GENERATED', licensed_stock: 'LICENSED_STOCK' } as const

/** SVG can carry script and cannot be verified from its bytes, so it is refused here. */
export function isSupportedUpload(meta: UploadMeta): boolean {
  const check = validateDirectUploadFile({ name: meta.fileName, type: meta.mimeType, size: 1 })
  return check.ok && check.normalizedMime === meta.mimeType && meta.mimeType !== 'image/svg+xml'
}

/** The configured storage directory, or null when storage is not connected. */
export const uploadRoot = () => getDefaultStorefrontPublishBundle()?.staticRootDir ?? null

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

async function markAsAiGenerated(tx: Queryable, sha256: string): Promise<boolean> {
  try {
    const res = await tx.query(
      `UPDATE asset SET origin = 'AI_GENERATED', ai_model = coalesce(ai_model, 'not stated'), is_factual_depiction = false
        WHERE tenant_id = app_tenant_id() AND sha256 = $1 AND origin IN ('UPLOADED', 'LICENSED_STOCK') RETURNING id`,
      [sha256],
    )
    return res.rows.length > 0
  } catch (error) {
    // 正在用作产品主图或证书图的素材，数据库不许改成非实拍
    if ((error as { code?: unknown }).code === '23514') throw new AppError('conflict', 'asset is in use as a factual photo')
    throw error
  }
}

/** A file stored while the scanner was away becomes CLEAN when the same bytes are uploaded again and pass. */
export async function recordScan(tx: Queryable, sha256: string, scan: 'CLEAN' | 'PENDING'): Promise<void> {
  if (scan !== 'CLEAN') return
  await tx.query(`UPDATE source_file SET scan_status = 'CLEAN' WHERE tenant_id = app_tenant_id() AND sha256 = $1 AND scan_status = 'PENDING'`, [sha256])
}

/** A file refused only for its name takes the new name and gets a new parse attempt. A virus refusal is never reopened. */
export async function reopenRefused(tx: Queryable, sha256: string, input: { fileName: string; mimeType: string }, fileKind: string): Promise<void> {
  const res = await tx.query<{ id: string }>(
    `UPDATE source_file SET file_name = $2, mime_type = $3, kind = $4, scan_status = 'PENDING', scan_reason = NULL, parse_status = 'PENDING', parse_error = NULL
      WHERE tenant_id = app_tenant_id() AND sha256 = $1 AND scan_status = 'REJECTED' AND parse_error = 'WRONG_FORMAT' RETURNING id`,
    [sha256, input.fileName, input.mimeType, fileKind],
  )
  if (!res.rows[0]) return
  await tx.query(
    `INSERT INTO parse_job (tenant_id, source_file_id, attempt, pipeline_version)
     SELECT tenant_id, source_file_id, max(attempt) + 1, max(pipeline_version) FROM parse_job
      WHERE tenant_id = app_tenant_id() AND source_file_id = $1 GROUP BY tenant_id, source_file_id`,
    [res.rows[0].id],
  )
}

/** Stores the file once per workspace and content. Returns null when the bytes are not the declared type. */
export async function storeUpload(
  db: Db,
  session: AdminSession,
  root: string,
  meta: UploadMeta,
  input: Uint8Array,
): Promise<{ duplicate: boolean; markedAi?: boolean; storedSha256?: string } | null> {
  const file = inspect(input, meta.mimeType)
  if (!file) return null
  const bytes = stripLocation(input)
  const scan = await screenUpload(bytes, meta.fileName)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const key = `assets/${session.tenantId}/${sha256}.${file.ext}`
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!(await canWrite(tx))) throw new AppError('forbidden', 'insufficient permission to upload assets')
    await tx.query(CONTENT_LOCK_SQL, [sha256])
    await assertStorageRoom(tx, { storageKey: key, bytes: bytes.byteLength, sha256 })
    // 直接落盘：适配器的 putObject 会把每个对象永久留在进程内存里
    await writeStorefrontObjectToDisk(root, { tenantId: session.tenantId, path: key, body: bytes, contentType: meta.mimeType })
    const fileKind = meta.mimeType === 'application/pdf' ? 'PDF' : 'IMAGE'
    // a name that still does not fit the bytes would only leave the file waiting for ever
    if (!contentRefusal(Buffer.from(bytes), meta.fileName)) await reopenRefused(tx, sha256, meta, fileKind)
    const existing = await tx.query<{ id: string; source_file_id: string | null }>(
      `SELECT id, source_file_id FROM asset WHERE tenant_id = app_tenant_id() AND sha256 = $1 ORDER BY created_at LIMIT 1`,
      [sha256],
    )
    const found = existing.rows[0]
    // 只会把“实拍/授权”改成 AI 生成，绝不反向
    const markedAi = found && meta.originKind === 'ai_generated' ? await markAsAiGenerated(tx, sha256) : false
    if (found?.source_file_id) {
      await recordScan(tx, sha256, scan)
      return { duplicate: true, markedAi }
    }

    await tx.query(
      `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
       VALUES (app_tenant_id(), $1, $2, $3, $4, $5, $6, app_user_id()) ON CONFLICT (tenant_id, sha256) DO NOTHING`,
      [fileKind, meta.fileName, meta.mimeType, bytes.byteLength, sha256, key],
    )
    const source = await tx.query<{ id: string }>(`SELECT id FROM source_file WHERE tenant_id = app_tenant_id() AND sha256 = $1`, [sha256])
    const sourceId = source.rows[0]?.id
    await recordScan(tx, sha256, scan)
    if (found) {
      await tx.query(`UPDATE asset SET source_file_id = $2::uuid WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [found.id, sourceId])
      return { duplicate: true, markedAi }
    }
    const origin = ORIGIN[meta.originKind]
    await tx.query(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height, ai_model, tags, source_file_id)
       VALUES (app_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11::uuid)`,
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
        [meta.group, meta.folderName && `folder:${meta.folderName}`, meta.provenanceTag && `provenance:${meta.provenanceTag}`].filter(Boolean),
        sourceId,
      ],
    )
    // the page knows the file by the digest of what it sent; say so when what is stored differs
    return bytes === input ? { duplicate: false } : { duplicate: false, storedSha256: sha256 }
  })
}

/** The library id of a file just stored, found by the digest of what `storeUpload` keeps. */
export async function uploadedAssetId(db: Db, session: AdminSession, input: Uint8Array): Promise<string | undefined> {
  const sha256 = createHash('sha256').update(stripLocation(input)).digest('hex')
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string }>('SELECT id FROM asset WHERE tenant_id = app_tenant_id() AND sha256 = $1 ORDER BY created_at LIMIT 1', [sha256])
    return res.rows[0]?.id
  })
}

/** 改素材的分组；null 表示移出分组。按内容摘要找，页面手里没有素材 id。 */
export async function moveAsset(db: Db, session: AdminSession, sha256: string, folderName: string | null): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!(await canWrite(tx))) throw new AppError('forbidden', 'insufficient permission to organise assets')
    const res = await tx.query(
      `UPDATE asset SET tags = ARRAY(SELECT t FROM unnest(tags) t WHERE t NOT LIKE 'folder:%')
                              || CASE WHEN $2::text IS NULL THEN '{}'::text[] ELSE ARRAY[$2::text] END
        WHERE tenant_id = app_tenant_id() AND sha256 = $1 RETURNING id`,
      [sha256, folderName && `folder:${folderName}`],
    )
    if (!res.rows.length) throw new AppError('not_found', 'no such asset')
  })
}
