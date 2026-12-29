// B5-07 / B5-02：商户确认照片可以公开（记下是谁、什么时候），并收下浏览器在确认时做好的网站尺寸。
// 能不能上站仍由建站编译器的条件决定；这里不写扫描结论。
import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { keepWithinStorageLimit } from '@platform/db-repositories/storage-quota'
import { z } from 'zod'
import { removeUnnamedObjects } from '@/server/asset-bytes'
import { readLogoImage } from '@/server/brand-store'
import { getDefaultStorefrontPublishBundle, writeStorefrontObjectToDisk } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { CONTENT_LOCK_SQL, refusedByScan, screenUpload } from '@/server/virus-scan'

const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i
export const MAX_RENDITION_WIDTH = 1600
const MAX_RENDITION_BYTES = 3 * 1024 * 1024

export const publishPhotoSchema = z.strictObject({
  attest: z.literal(true),
  focalX: z.number().min(0).max(1),
  focalY: z.number().min(0).max(1),
  logoPermission: z.string().trim().min(1).max(500).nullable(),
  faceConsent: z.string().trim().min(1).max(500).nullable(),
  renditions: z
    .array(
      z
        .string()
        .base64()
        .max(Math.ceil((MAX_RENDITION_BYTES * 4) / 3) + 4),
    )
    .min(1)
    .max(3),
})
export type PublishPhoto = z.infer<typeof publishPhotoSchema>

const asMember = <T>(db: Db, session: AdminSession, readOnly: boolean, run: (tx: Queryable) => Promise<T>): Promise<T> =>
  db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly }, run)

async function can(tx: Queryable, level: 'read' | 'write'): Promise<boolean> {
  const res = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', $1) AS ok`, [level])
  return res.rows[0]?.ok === true
}

interface PhotoRow {
  kind: string
  origin: string
  sha256: string
  width: number | null
  height: number | null
  alt_text: Record<string, string>
  focal_x: string | null
  focal_y: string | null
  rights_issues: string[]
  source_file_id: string | null
  file_name: string | null
  category: string | null
  data_level: string | null
  confirmed_at: Date | string | null
  confirmed_by: string | null
  scan_status: string | null
  scan_reason: string | null
}

async function findPhoto(tx: Queryable, assetId: string, lock: boolean): Promise<PhotoRow> {
  if (!UUID_RE.test(assetId)) throw new AppError('not_found', 'no such photo')
  if (lock) await tx.query('SELECT 1 FROM asset WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE', [assetId])
  const res = await tx.query<PhotoRow>(
    `SELECT a.kind, a.origin, a.sha256, a.width, a.height, a.alt_text, a.focal_x, a.focal_y, a.rights_issues, a.source_file_id,
            s.file_name, s.category, s.data_level, s.data_level_confirmed_at AS confirmed_at, s.scan_status, s.scan_reason,
            coalesce(u.display_name, u.email) AS confirmed_by
       FROM asset a
       LEFT JOIN source_file s ON s.tenant_id = a.tenant_id AND s.id = a.source_file_id
       LEFT JOIN user_account u ON u.id = s.data_level_confirmed_by
      WHERE a.tenant_id = app_tenant_id() AND a.id = $1::uuid`,
    [assetId],
  )
  const row = res.rows[0]
  if (row?.kind !== 'IMAGE') throw new AppError('not_found', 'no such photo')
  return row
}

export async function readPhoto(db: Db, session: AdminSession, assetId: string) {
  return asMember(db, session, true, async (tx) => {
    if (!(await can(tx, 'read'))) throw new AppError('forbidden', 'insufficient permission to read assets')
    const row = await findPhoto(tx, assetId, false)
    const renditions = await tx.query<{ width: number; height: number; format: string }>(
      `SELECT width, height, format FROM asset_rendition
        WHERE tenant_id = app_tenant_id() AND asset_id = $1::uuid AND purpose = 'RESPONSIVE' ORDER BY width`,
      [assetId],
    )
    const main = await tx.query(
      "SELECT 1 FROM product_asset WHERE tenant_id = app_tenant_id() AND asset_id = $1::uuid AND role = 'MAIN' AND variant_id IS NULL LIMIT 1",
      [assetId],
    )
    return {
      isMainPhoto: main.rows.length > 0,
      canWrite: await can(tx, 'write'),
      /** AI、图库素材和没有原件的素材不能当产品照片公开 */
      eligible: row.origin === 'UPLOADED' && row.source_file_id !== null && !row.rights_issues.includes('THIRD_PARTY_WATERMARK'),
      fileName: row.file_name ?? '',
      width: row.width,
      height: row.height,
      alt: row.alt_text,
      focalX: row.focal_x === null ? 0.5 : Number(row.focal_x),
      focalY: row.focal_y === null ? 0.5 : Number(row.focal_y),
      rightsIssues: row.rights_issues,
      published:
        row.data_level === 'PUBLIC' && row.confirmed_at && renditions.rows.length > 0
          ? { by: row.confirmed_by ?? '', atIso: new Date(row.confirmed_at).toISOString() }
          : null,
      scanPassed: row.scan_status === 'CLEAN',
      scanRefused: refusedByScan(row),
      nameRefused: row.scan_status === 'REJECTED' && !refusedByScan(row),
      renditions: renditions.rows,
    }
  })
}

/** 带 EXIF / XMP 段的文件可能含定位信息（也可能就是原图），不收。浏览器画布导出的图没有这些段。 */
function hasMetadata(bytes: Buffer, mime: string): boolean {
  if (mime === 'image/jpeg') {
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; at += 2 + bytes.readUInt16BE(at + 2)) {
      if (bytes[at + 1] === 0xe1) return true
      if (bytes[at + 1] === 0xda) break
    }
    return false
  }
  for (let at = 12; at + 8 <= bytes.length; at += 8 + bytes.readUInt32LE(at + 4) + (bytes.readUInt32LE(at + 4) % 2)) {
    const chunk = bytes.toString('ascii', at, at + 4)
    if (chunk === 'EXIF' || chunk === 'XMP ') return true
  }
  return false
}

function inspectRendition(encoded: string, original: PhotoRow) {
  const bytes = Buffer.from(encoded, 'base64')
  const image = bytes.byteLength <= MAX_RENDITION_BYTES ? readLogoImage(bytes) : null
  if (!image || (image.mime !== 'image/webp' && image.mime !== 'image/jpeg')) throw new AppError('invalid_input', 'renditions must be WebP or JPEG')
  // 手机照片按方向标记转正后宽高会对调
  const [long, short] = [Math.max(original.width ?? 0, original.height ?? 0), Math.min(original.width ?? 0, original.height ?? 0)]
  if (image.width > MAX_RENDITION_WIDTH || Math.max(image.width, image.height) > long || Math.min(image.width, image.height) > short)
    throw new AppError('invalid_input', 'rendition is larger than allowed')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 === original.sha256 || hasMetadata(bytes, image.mime)) throw new AppError('invalid_input', 'rendition must be a re-encoded copy without metadata')
  return { bytes, sha256, mime: image.mime, ext: image.ext, format: image.mime === 'image/webp' ? 'WEBP' : 'JPEG', width: image.width, height: image.height }
}

function assertPublishable(row: PhotoRow): asserts row is PhotoRow & { source_file_id: string } {
  if (row.origin !== 'UPLOADED' || !row.source_file_id) throw new AppError('conflict', 'only your own uploaded photos can be made public')
  if (['PRICE_LIST', 'COST_SHEET', 'CUSTOMER_LIST', 'CONTRACT'].includes(row.category ?? '')) throw new AppError('conflict', 'this file is internal')
  if (row.rights_issues.includes('THIRD_PARTY_WATERMARK')) throw new AppError('conflict', 'the photo carries another company watermark')
}

export async function publishPhoto(db: Db, session: AdminSession, assetId: string, input: PublishPhoto): Promise<void> {
  const root = getDefaultStorefrontPublishBundle()?.staticRootDir
  if (!root) throw new AppError('external_unavailable', 'storage is not connected')
  const original = await asMember(db, session, true, async (tx) => {
    if (!(await can(tx, 'write'))) throw new AppError('forbidden', 'this role cannot publish photos')
    return findPhoto(tx, assetId, false)
  })
  assertPublishable(original)
  const files = input.renditions.map((encoded) => inspectRendition(encoded, original))
  // uploaded bytes that go public: a finding refuses them, and a scanned original never gains unscanned sizes
  // (sizes of an original that is still waiting are scanned together with it by the rescan job)
  for (const file of files) {
    const verdict = await screenUpload(file.bytes, `rendition.${file.ext}`)
    if (verdict !== 'CLEAN' && original.scan_status === 'CLEAN') throw new AppError('external_unavailable', 'the virus scanner is not answering')
  }
  const key = (file: (typeof files)[number]) => `assets/${session.tenantId}/renditions/${file.sha256}.${file.ext}`

  const replaced = await asMember(db, session, false, async (tx) => {
    if (!(await can(tx, 'write'))) throw new AppError('forbidden', 'this role cannot publish photos')
    // the removal of a replaced file takes this lock too, so it cannot take one that is being recorded again
    for (const digest of files.map((file) => file.sha256).sort()) await tx.query(CONTENT_LOCK_SQL, [digest])
    const row = await findPhoto(tx, assetId, true)
    assertPublishable(row)
    const declared = [
      input.logoPermission ? (['THIRD_PARTY_LOGO', 'LOGO_PERMISSION', input.logoPermission] as const) : null,
      input.faceConsent ? (['FACE', 'PORTRAIT_CONSENT', input.faceConsent] as const) : null,
    ].filter((entry) => entry !== null)
    const issues = [...new Set([...row.rights_issues, ...declared.map(([issue]) => issue)])]
    if (issues.some((issue) => !declared.some(([name]) => name === issue))) throw new AppError('invalid_input', 'a permission note is required')

    await tx.query(
      `UPDATE asset SET rights_issues = $2::text[], rights_confirmed_by = app_user_id(), rights_confirmed_at = now(), focal_x = $3, focal_y = $4
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [assetId, issues, input.focalX.toFixed(3), input.focalY.toFixed(3)],
    )
    for (const [, kind, note] of declared) {
      await tx.query(`INSERT INTO asset_rights (tenant_id, asset_id, kind, note, confirmed_by) VALUES (app_tenant_id(), $1::uuid, $2, $3, app_user_id())`, [
        assetId,
        kind,
        note,
      ])
    }
    await tx.query(
      `UPDATE source_file SET data_level = 'PUBLIC', data_level_confirmed_by = app_user_id(), data_level_confirmed_at = now()
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [row.source_file_id],
    )
    let dropped: string[] = []
    await keepWithinStorageLimit(tx, async () => {
      dropped = await dropSizes(tx, assetId)
      for (const file of files) {
        await tx.query(
          `INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes)
           VALUES (app_tenant_id(), $1::uuid, 'RESPONSIVE', $2, $3, $4, $5, $6, $7)
           ON CONFLICT ON CONSTRAINT asset_rendition_uq DO NOTHING`,
          [assetId, file.format, file.width, file.height, key(file), file.mime, file.bytes.byteLength],
        )
      }
    })
    await audit(tx, assetId, 'asset.publication_confirmed', { issues })
    // only now that there is room for them
    for (const file of files) {
      await writeStorefrontObjectToDisk(root, { tenantId: session.tenantId, path: key(file), body: file.bytes, contentType: file.mime })
    }
    return dropped
  })
  await removeSizeFiles(db, session, replaced)
}

async function dropSizes(tx: Queryable, assetId: string): Promise<string[]> {
  const res = await tx.query<{ storage_key: string }>(
    `DELETE FROM asset_rendition WHERE tenant_id = app_tenant_id() AND asset_id = $1::uuid AND purpose = 'RESPONSIVE' RETURNING storage_key`,
    [assetId],
  )
  return res.rows.map((row) => row.storage_key)
}

/**
 * Removes the files of dropped sizes that no record names any more. A published release holds its own copies, and a
 * publish or rollback reads the sizes recorded now. A removal that fails leaves a file behind, not a failed request.
 */
async function removeSizeFiles(db: Db, session: AdminSession, keys: readonly string[]): Promise<void> {
  // the file name is the digest of its content
  const digests = keys.map((key) => key.slice(key.lastIndexOf('/') + 1).split('.')[0] ?? '')
  await removeUnnamedObjects(db, session, digests, new Set(keys)).catch((error: unknown) => {
    console.error('photo size removal failed', error instanceof Error ? error.name : 'unknown')
  })
}

export async function withdrawPhoto(db: Db, session: AdminSession, assetId: string): Promise<void> {
  const dropped = await asMember(db, session, false, async (tx) => {
    if (!(await can(tx, 'write'))) throw new AppError('forbidden', 'this role cannot publish photos')
    const row = await findPhoto(tx, assetId, true)
    if (row.source_file_id) {
      await tx.query(
        `UPDATE source_file SET data_level = 'INTERNAL', data_level_confirmed_by = NULL, data_level_confirmed_at = NULL
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
        [row.source_file_id],
      )
    }
    const keys = await dropSizes(tx, assetId)
    await audit(tx, assetId, 'asset.publication_withdrawn', {})
    return keys
  })
  await removeSizeFiles(db, session, dropped)
}

async function audit(tx: Queryable, assetId: string, action: string, metadata: object): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'asset', $2, $3::jsonb)`,
    [action, assetId, JSON.stringify(metadata)],
  )
}
