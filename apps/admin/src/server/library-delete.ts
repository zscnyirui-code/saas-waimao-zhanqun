// B5-09 cleanup: delete a library picture, logo or font that nothing uses. Whoever may upload may do it (产品与素材).
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { removeUnnamedObjects } from '@/server/asset-bytes'
import { AssetInUse, findAssetUses } from '@/server/asset-uses'
import type { AdminSession } from '@/server/session'
import { CONTENT_LOCK_SQL } from '@/server/virus-scan'

export async function deleteLibraryAsset(db: Db, session: AdminSession, given: string): Promise<void> {
  const gone = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS ok`)
    if (!allowed.rows[0]?.ok) throw new AppError('forbidden', 'this role cannot delete library files')
    const read = () =>
      tx.query<{ id: string; sha256: string; storage_key: string; source_file_id: string | null }>(
        `SELECT id::text AS id, trim(sha256) AS sha256, storage_key, source_file_id FROM asset WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
        [given],
      )
    const seen = (await read()).rows[0]
    if (!seen) throw new AppError('not_found', 'no such file')
    // the address can carry the id without dashes or in capitals: everything below uses the stored form, which is what
    // drafts, releases and font lists hold
    const assetId = seen.id
    await tx.query(CONTENT_LOCK_SQL, [seen.sha256])
    // the row lock stops a product, brand, certificate or payment code from taking the file meanwhile
    await tx.query('SELECT 1 FROM asset WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE', [assetId])
    const asset = (await read()).rows[0]
    if (!asset) throw new AppError('not_found', 'no such file')
    // the original behind it goes too, unless another library entry holds the same bytes
    const original = asset.source_file_id
      ? await tx.query<{ id: string; storage_key: string }>(
          `SELECT id, storage_key FROM source_file s WHERE tenant_id = app_tenant_id() AND id = $1::uuid
              AND NOT EXISTS (SELECT 1 FROM asset a WHERE a.tenant_id = s.tenant_id AND a.id <> $2::uuid AND (a.source_file_id = s.id OR a.sha256 = s.sha256))
              FOR UPDATE`,
          [asset.source_file_id, assetId],
        )
      : { rows: [] }
    const source = original.rows[0]
    const uses = await findAssetUses(tx, {
      assets: [{ id: assetId, storageKey: asset.storage_key }],
      sourceFileIds: source ? [source.id] : [],
      facts: true,
    })
    if (uses.length > 0) throw new AssetInUse(uses)

    const renditions = await tx.query<{ storage_key: string }>(
      'SELECT storage_key FROM asset_rendition WHERE tenant_id = app_tenant_id() AND asset_id = $1::uuid',
      [assetId],
    )
    await tx.query('DELETE FROM asset WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [assetId])
    if (source) await tx.query('DELETE FROM source_file WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [source.id])
    // an uploaded font is also listed in the brand archive
    await tx.query(
      `UPDATE brand SET design_tokens = jsonb_set(design_tokens, '{uploadedFonts}',
              COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(design_tokens->'uploadedFonts') f WHERE f->>'assetId' IS DISTINCT FROM $1), '[]'::jsonb))
        WHERE tenant_id = app_tenant_id() AND jsonb_typeof(design_tokens->'uploadedFonts') = 'array'`,
      [assetId],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'asset.deleted', 'asset', $1)`,
      [assetId],
    )
    const keys = [asset.storage_key, ...renditions.rows.map((r) => r.storage_key), ...(source ? [source.storage_key] : [])]
    return { digest: asset.sha256, keys: new Set(keys) }
  })
  await removeUnnamedObjects(db, session, [gone.digest], gone.keys)
}
