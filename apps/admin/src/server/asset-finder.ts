// B5-09：按文件名、类型、标签、产品查找素材；商户自定标签记在 asset.tags 里（tag: 前缀）。

import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from '@/server/session'
import { shownNameSql } from './asset-name.ts'

const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i
const CATEGORIES = ['product', 'factory', 'certificate', 'general'] as const

export const assetTagsSchema = z.strictObject({
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(40)
        .refine((v) => !/[\p{Cc},，]/u.test(v)),
    )
    .max(20),
})

export interface AssetSearch {
  readonly q?: string | undefined
  /** IMAGE / DOCUMENT / VIDEO 或上传分组名 */
  readonly type?: string | undefined
  readonly tag?: string | undefined
  readonly product?: string | undefined
}

export interface FoundAsset {
  readonly id: string
  readonly sourceFileId: string | null
  readonly fileName: string
  readonly isImage: boolean
  readonly sizeBytes: number
  readonly createdAtIso: string
  readonly tags: readonly string[]
  readonly products: readonly string[]
}

const asMember = <T>(db: Db, session: AdminSession, readOnly: boolean, run: (tx: Queryable) => Promise<T>): Promise<T> =>
  db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly }, run)

const PRODUCT_LABEL = `concat_ws(' · ', p.model_no, p.name_zh)`

export async function findAssets(db: Db, session: AdminSession, search: AssetSearch) {
  const category = CATEGORIES.find((c) => c === search.type) ?? null
  const kind = ['IMAGE', 'DOCUMENT', 'VIDEO'].find((k) => k === search.type) ?? null
  const product = search.product && UUID_RE.test(search.product) ? search.product : null
  return asMember(db, session, true, async (tx) => {
    const me = await tx.query<{ can_read: boolean; can_write: boolean; can_delete: boolean }>(
      `SELECT app_member_can(app_tenant_id(), 'product.manage', 'read') AS can_read,
              app_member_can(app_tenant_id(), 'product.manage', 'write') AS can_write,
              app_member_can(app_tenant_id(), 'fact.manage', 'write') AS can_delete`,
    )
    if (!me.rows[0]?.can_read) throw new AppError('forbidden', 'insufficient permission to read assets')
    const rows = await tx.query<{
      id: string
      source_file_id: string | null
      file_name: string | null
      storage_key: string
      kind: string
      size_bytes: number | string
      created_at: Date | string
      tags: string[]
      products: string[]
    }>(
      `SELECT a.id, a.source_file_id, ${shownNameSql('a')} AS file_name, a.storage_key, a.kind, a.size_bytes, a.created_at, a.tags,
              ARRAY(SELECT ${PRODUCT_LABEL} FROM product p WHERE p.tenant_id = a.tenant_id
                      AND EXISTS (SELECT 1 FROM product_asset pa WHERE pa.tenant_id = p.tenant_id AND pa.product_id = p.id AND pa.asset_id = a.id)
                     ORDER BY 1) AS products
         FROM asset a
         LEFT JOIN source_file s ON s.tenant_id = a.tenant_id AND s.id = a.source_file_id
        WHERE a.tenant_id = app_tenant_id()
          AND strpos(lower(coalesce(${shownNameSql('a')}, a.storage_key)), lower($1::text)) > 0
          AND ($2::text IS NULL OR a.kind = $2)
          AND ($3::text IS NULL OR $3 = ANY(a.tags))
          AND ($4::text IS NULL OR $4 = ANY(a.tags))
          AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM product_asset pa WHERE pa.tenant_id = a.tenant_id AND pa.asset_id = a.id AND pa.product_id = $5))
        ORDER BY a.created_at DESC, a.id`,
      [search.q?.trim() ?? '', kind, category, search.tag ? `tag:${search.tag}` : null, product],
    )
    const tags = await tx.query<{ tag: string }>(
      `SELECT DISTINCT substr(t, 5) AS tag FROM asset a, unnest(a.tags) t WHERE a.tenant_id = app_tenant_id() AND t LIKE 'tag:%' ORDER BY 1`,
    )
    const products = await tx.query<{ id: string; label: string }>(
      `SELECT p.id, ${PRODUCT_LABEL} AS label FROM product p WHERE p.tenant_id = app_tenant_id()
          AND EXISTS (SELECT 1 FROM product_asset pa WHERE pa.tenant_id = p.tenant_id AND pa.product_id = p.id)
        ORDER BY 2, 1`,
    )
    return {
      canTag: me.rows[0].can_write,
      canDelete: me.rows[0].can_delete,
      tagOptions: tags.rows.map((r) => r.tag),
      productOptions: products.rows,
      assets: rows.rows.map(
        (r): FoundAsset => ({
          id: r.id,
          sourceFileId: r.source_file_id,
          fileName: r.file_name ?? r.storage_key.split('/').at(-1) ?? r.storage_key,
          isImage: r.kind === 'IMAGE',
          sizeBytes: Number(r.size_bytes),
          createdAtIso: new Date(r.created_at).toISOString(),
          tags: r.tags.filter((t) => t.startsWith('tag:')).map((t) => t.slice(4)),
          products: r.products,
        }),
      ),
    }
  })
}

export async function saveAssetTags(db: Db, session: AdminSession, assetId: string, tags: readonly string[]): Promise<readonly string[]> {
  if (!UUID_RE.test(assetId)) throw new AppError('not_found', 'no such asset')
  const unique = [...new Set(tags)]
  await asMember(db, session, false, async (tx) => {
    const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS ok`)
    if (!allowed.rows[0]?.ok) throw new AppError('forbidden', 'this role cannot manage assets')
    const res = await tx.query(
      `UPDATE asset SET tags = ARRAY(SELECT t FROM unnest(tags) t WHERE t NOT LIKE 'tag:%') || $2::text[]
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid RETURNING id`,
      [assetId, unique.map((t) => `tag:${t}`)],
    )
    if (!res.rows.length) throw new AppError('not_found', 'no such asset')
  })
  return unique
}
