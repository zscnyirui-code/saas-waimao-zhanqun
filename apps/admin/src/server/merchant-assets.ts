// B5 素材库：按本租户读取已存素材、取文件内容、保存图片描述。上传在 /api/merchant/assets/uploads。
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import type { AssetSafety } from '@/app/assets/assets-live-model'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'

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
  scan_status: string | null
  scan_reason: string | null
  scan_tries: number | null
  created_at: Date | string
}

// 原始文件名记在 source_file 里；没有来源文件的素材用对象键的最后一段
const SELECT_ASSET = `SELECT a.id, s.file_name, a.storage_key, a.mime_type, a.size_bytes, a.origin, a.tags, a.sha256, s.scan_status, s.scan_reason, s.scan_tries,
         (SELECT count(*)::int FROM product_asset p WHERE p.tenant_id=a.tenant_id AND p.asset_id=a.id) AS used, a.created_at
    FROM asset a LEFT JOIN source_file s ON s.tenant_id=a.tenant_id AND s.id=a.source_file_id
   WHERE a.tenant_id=$1`

/** What the page may say about the safety check: never the stored reason itself, only a virus name. */
function safetyOf({ scan_status, scan_reason, scan_tries }: Pick<AssetRow, 'scan_status' | 'scan_reason' | 'scan_tries'>): AssetSafety | null {
  if (!scan_status) return null
  if (scan_status === 'CLEAN') return { state: 'passed' }
  if (scan_status !== 'REJECTED') return { state: (scan_tries ?? 0) >= 3 ? 'unchecked' : 'waiting' }
  const signature = /^virus found: (.+)$/.exec(scan_reason ?? '')?.[1]
  if (signature) return { state: 'virus', signature }
  return { state: scan_reason === 'the content does not match the file extension' ? 'disguised' : 'refused' }
}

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
    usedCount: row.used,
    safety: safetyOf(row),
    createdAtIso: new Date(row.created_at).toISOString(),
    // 页面会把地址里的带横线 UUID 换成短码，所以缩略图地址用不带横线的写法
    thumbnailUrl: row.mime_type.startsWith('image/') ? `/api/merchant/assets/${row.id.replaceAll('-', '')}/content` : null,
  }))
}

export async function readMerchantAsset(db: Db, session: AdminSession, assetId: string) {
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
