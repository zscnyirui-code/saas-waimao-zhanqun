// A product main photo reaches the public site only as a derivative: the merchant's confirmation makes the source
// file PUBLIC, and a copy without camera metadata (GPS, device, XMP) becomes the responsive rendition. The virus
// verdict is separate: the publish compiler still requires scan_status = 'CLEAN' on the source file.
import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Queryable } from '@platform/db'
import { stripImageMetadata } from '@/server/image-metadata'
import { getDefaultStorefrontPublishBundle, writeStorefrontObjectToDisk } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'

const FORMATS: Readonly<Record<string, { format: 'PNG' | 'JPEG' | 'WEBP'; ext: string }>> = {
  'image/png': { format: 'PNG', ext: 'png' },
  'image/jpeg': { format: 'JPEG', ext: 'jpg' },
  'image/webp': { format: 'WEBP', ext: 'webp' },
}

export async function publishMainPhoto(tx: Queryable, session: AdminSession, assetId: string): Promise<void> {
  const res = await tx.query<{
    key: string
    mime: string
    width: number | null
    height: number | null
    source_id: string | null
    category: string | null
  }>(
    `SELECT a.storage_key AS key, a.mime_type AS mime, a.width, a.height, sf.id AS source_id, sf.category
       FROM asset a LEFT JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
      WHERE a.tenant_id = app_tenant_id() AND a.id = $1::uuid`,
    [assetId],
  )
  const asset = res.rows[0]
  const kind = asset && FORMATS[asset.mime]
  if (!asset?.source_id || !kind) throw new AppError('precondition_failed', 'this photo cannot be published')
  if (['PRICE_LIST', 'COST_SHEET', 'CUSTOMER_LIST', 'CONTRACT'].includes(asset.category ?? '')) {
    throw new AppError('precondition_failed', 'this file can never be public')
  }
  const bundle = getDefaultStorefrontPublishBundle()
  if (!bundle?.staticRootDir) throw new AppError('external_unavailable', 'file storage is not configured')
  const stored = await bundle.storage.getObject({ tenantId: session.tenantId, path: asset.key })
  const copy = stored && stripImageMetadata(Buffer.from(stored.body), asset.mime)
  if (!copy) throw new AppError('precondition_failed', 'the photo file is missing or damaged')

  const key = `renditions/${session.tenantId}/${createHash('sha256').update(copy.bytes).digest('hex')}.${kind.ext}`
  await writeStorefrontObjectToDisk(bundle.staticRootDir, { tenantId: session.tenantId, path: key, body: copy.bytes, contentType: asset.mime })
  await tx.query(
    `UPDATE source_file SET data_level = 'PUBLIC', data_level_confirmed_by = app_user_id(), data_level_confirmed_at = statement_timestamp()
      WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND data_level <> 'PUBLIC'`,
    [asset.source_id],
  )
  const [width, height] = copy.turned ? [asset.height, asset.width] : [asset.width, asset.height]
  await tx.query(
    `INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes)
     VALUES (app_tenant_id(), $1::uuid, 'RESPONSIVE', $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
    [assetId, kind.format, width, height, key, asset.mime, copy.bytes.byteLength],
  )
}
