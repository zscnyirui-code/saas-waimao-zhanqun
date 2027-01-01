// B5 素材库：按本租户读取已存素材、取文件内容、保存图片描述。上传在 /api/merchant/assets/uploads。

import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { examplePictureSrc } from '@platform/renderer/example-content'
import type { AssetOriginKind, EditorMediaAsset } from '@/editor/factual-photo-guard'
import { getDefaultStorefrontPublishBundle, PUBLIC_PHOTO_SQL } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { readStarterCc0Bytes } from '@/server/starter-cc0-disk'
import { refusedByScan } from '@/server/virus-scan'
import { shownNameSql } from './asset-name.ts'

const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i

const asMember = <T>(db: Db, session: AdminSession, run: (tx: Queryable) => Promise<T>): Promise<T> =>
  db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, run)

interface AssetRow {
  id: string
  file_name: string | null
  storage_key: string
  mime_type: string
  size_bytes: number | string
  origin: string
  tags: string[]
  sha256: string
  used: number
  created_at: Date | string
  scan_status: string | null
  scan_reason: string | null
}

// 原始文件名记在 source_file 里（标志记在素材自身）；都没有的用对象键的最后一段
const SELECT_ASSET = `SELECT a.id, ${shownNameSql('a')} AS file_name, a.storage_key, a.mime_type, a.size_bytes, a.origin, a.tags, a.sha256,
         (SELECT count(*)::int FROM product_asset p WHERE p.tenant_id=a.tenant_id AND p.asset_id=a.id) AS used, a.created_at, s.scan_status, s.scan_reason
    FROM asset a LEFT JOIN source_file s ON s.tenant_id=a.tenant_id AND s.id=a.source_file_id
   WHERE a.tenant_id=$1`

const fileName = (row: Pick<AssetRow, 'file_name' | 'storage_key'>) => row.file_name ?? row.storage_key.split('/').at(-1) ?? row.storage_key

export async function listLibraryAssets(db: Db, session: AdminSession) {
  const rows = await asMember(
    db,
    session,
    async (tx) => (await tx.query<AssetRow>(`${SELECT_ASSET} ORDER BY a.created_at DESC, a.id`, [session.tenantId])).rows,
  )
  return rows.map((row) => ({
    id: row.id,
    fileName: fileName(row),
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    origin: row.origin,
    group: row.tags.find((tag) => ['product', 'factory', 'certificate', 'general'].includes(tag)) ?? null,
    folderName: row.tags.find((tag) => tag.startsWith('folder:'))?.slice(7) ?? null,
    sha256: row.sha256,
    scanRefused: refusedByScan(row),
    usedCount: row.used,
    createdAtIso: new Date(row.created_at).toISOString(),
    // 页面会把地址里的带横线 UUID 换成短码，所以缩略图地址用不带横线的写法
    thumbnailUrl: row.mime_type.startsWith('image/') ? `/api/merchant/assets/${row.id.replaceAll('-', '')}/content` : null,
  }))
}

/** C3-03: the photos the page editor offers, newest first, each with whether buyers may see it. */
export async function listEditorPhotos(db: Db, session: Pick<AdminSession, 'tenantId' | 'userId'>, locale: string): Promise<EditorMediaAsset[]> {
  const rows = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      id: string
      file_name: string | null
      storage_key: string
      origin: AssetOriginKind
      alt: string | null
      public_ready: boolean
      can_approve: boolean
      approvable: boolean
      sku_code: string | null
    }>(
      `SELECT p.id, ${shownNameSql('p')} AS file_name, p.storage_key, p.origin, p.alt_text->>$2 AS alt,
              p.source_file_id IS NOT NULL AND NOT ('THIRD_PARTY_WATERMARK' = ANY(p.rights_issues)) AS approvable,
              -- the website's own logo is published as it is, without a photo approval
              EXISTS (SELECT 1 FROM brand b WHERE b.tenant_id = p.tenant_id AND b.logo_asset_id = p.id) OR EXISTS (SELECT 1 FROM asset a
                        JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
                        JOIN asset_rendition r ON r.tenant_id = a.tenant_id AND r.asset_id = a.id
                       WHERE a.tenant_id = p.tenant_id AND a.id = p.id AND ${PUBLIC_PHOTO_SQL}) AS public_ready,
              app_member_can(p.tenant_id, 'product.manage', 'write') AS can_approve,
              -- the live product it shows
              (SELECT coalesce(pr.sku, pr.model_no, pr.slug) FROM product_asset pa JOIN product pr ON pr.tenant_id = pa.tenant_id AND pr.id = pa.product_id
                WHERE pa.tenant_id = p.tenant_id AND pa.asset_id = p.id AND pa.role IN ('MAIN', 'GALLERY') AND pr.status = 'ACTIVE'
                ORDER BY pa.role = 'MAIN' DESC, pr.id LIMIT 1) AS sku_code
         FROM asset p LEFT JOIN source_file s ON s.tenant_id = p.tenant_id AND s.id = p.source_file_id
        WHERE p.tenant_id = $1::uuid AND p.kind = 'IMAGE'
        ORDER BY p.created_at DESC, p.id
        LIMIT 200`,
      [session.tenantId, locale],
    )
    return res.rows
  })
  return rows.map((row) => ({
    assetId: row.id,
    label: fileName(row),
    origin: row.origin,
    ...(row.alt?.trim() ? { alt: row.alt.trim() } : {}),
    thumbnailUrl: `/api/merchant/assets/${row.id.replaceAll('-', '')}/content`,
    publicReady: row.public_ready,
    ...(row.sku_code ? { skuCode: row.sku_code } : {}),
    canApprove: row.can_approve && row.origin === 'UPLOADED' && row.approvable,
    ...(!row.public_ready && (row.origin !== 'UPLOADED' || !row.approvable)
      ? { cannotUse: row.origin.startsWith('AI_') ? ('ai' as const) : ('other' as const) }
      : {}),
  }))
}

export async function readMerchantAsset(db: Db, session: AdminSession, assetId: string) {
  const starterCc0 = await readStarterCc0Bytes(assetId)
  if (starterCc0) {
    return { body: Buffer.from(starterCc0.bytes), mimeType: 'image/webp', fileName: starterCc0.item.file }
  }
  // the drawings new sections start with are in nobody's library; the editor canvas asks for them like for any picture
  const drawing = examplePictureSrc(assetId)
  if (drawing?.startsWith('data:image/svg+xml,')) {
    return { body: Buffer.from(decodeURIComponent(drawing.slice(drawing.indexOf(',') + 1))), mimeType: 'image/svg+xml', fileName: 'example.svg' }
  }
  const storage = getDefaultStorefrontPublishBundle()?.storage
  if (!UUID_RE.test(assetId) || !storage) return null
  const row = await asMember(db, session, async (tx) => (await tx.query<AssetRow>(`${SELECT_ASSET} AND a.id=$2`, [session.tenantId, assetId])).rows[0])
  const stored = row && (await storage.getObject({ tenantId: session.tenantId, path: row.storage_key }))
  return row && stored ? { body: stored.body, mimeType: row.mime_type, fileName: fileName(row) } : null
}

export async function saveAssetAlt(db: Db, session: AdminSession, assetId: string, locale: string, alt: string): Promise<void> {
  if (!UUID_RE.test(assetId) || !alt || alt.length > 240) throw new AppError('invalid_input', 'alt text is required, at most 240 characters')
  await asMember(db, session, async (tx) => {
    const allowed = await tx.query<{ allowed: boolean }>(
      `SELECT (app_member_can($1,'product.manage','write') OR app_member_can($1,'page.edit','write')) AS allowed`,
      [session.tenantId],
    )
    if (!allowed.rows[0]?.allowed) throw new AppError('forbidden', 'this role cannot manage assets')
    const res = await tx.query(
      `UPDATE asset SET alt_text = jsonb_set(alt_text, ARRAY[$3::text], to_jsonb($4::text)) WHERE tenant_id=$1 AND id=$2 RETURNING id`,
      [session.tenantId, assetId, locale, alt],
    )
    if (!res.rows.length) throw new AppError('not_found', 'no such asset')
  })
}
