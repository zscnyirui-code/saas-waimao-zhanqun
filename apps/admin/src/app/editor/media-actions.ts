'use server'
// C3-04: the tenant's own images for the editor's picker.
import type { EditorMediaAsset } from '@/editor/factual-photo-guard'
import { readLogoImage } from '@/server/brand-store'
import { getDb } from '@/server/db'
import { listLibraryAssets } from '@/server/merchant-assets'
import { resolveEffectiveStorefrontPublishTarget } from '@/server/merchant-site-compile'
import { requireSession } from '@/server/session'

// The files a release actually carries: the brand logo and confirmed public main photos of active products.
// Keep in step with the brandLogo and productMainPhotos queries in server/merchant-site-compile.ts.
const LOGO = `
  SELECT a.id, a.storage_key
    FROM brand b
    JOIN asset a ON a.tenant_id = b.tenant_id AND a.id = b.logo_asset_id
    LEFT JOIN company_profile c ON c.tenant_id = b.tenant_id
   WHERE b.tenant_id = $1 AND c.field_visibility->>'brandIdentity' IS DISTINCT FROM 'private'`
const MAIN_PHOTOS = `
  SELECT a.id
    FROM product_asset pa
    JOIN product p ON p.tenant_id = pa.tenant_id AND p.id = pa.product_id
    JOIN asset a ON a.tenant_id = pa.tenant_id AND a.id = pa.asset_id
    JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
    JOIN asset_rendition r ON r.tenant_id = a.tenant_id AND r.asset_id = a.id
   WHERE pa.tenant_id = $1 AND p.status = 'ACTIVE' AND pa.variant_id IS NULL AND pa.role = 'MAIN'
     AND pa.confirmed_by IS NOT NULL AND pa.confirmed_at IS NOT NULL
     AND a.kind = 'IMAGE' AND a.origin = 'UPLOADED'
     AND sf.data_level = 'PUBLIC' AND sf.data_level_confirmed_by IS NOT NULL AND sf.data_level_confirmed_at IS NOT NULL
     AND sf.scan_status = 'CLEAN' AND (sf.category IS NULL OR sf.category NOT IN ('PRICE_LIST', 'COST_SHEET', 'CUSTOMER_LIST', 'CONTRACT'))
     AND NOT ('THIRD_PARTY_WATERMARK' = ANY(a.rights_issues))
     AND (cardinality(a.rights_issues) = 0 OR (
       a.rights_confirmed_by IS NOT NULL AND a.rights_confirmed_at IS NOT NULL
       AND (NOT ('THIRD_PARTY_LOGO' = ANY(a.rights_issues)) OR EXISTS (
         SELECT 1 FROM asset_rights ar WHERE ar.tenant_id = a.tenant_id AND ar.asset_id = a.id AND ar.kind = 'LOGO_PERMISSION'))
       AND (NOT ('FACE' = ANY(a.rights_issues)) OR EXISTS (
         SELECT 1 FROM asset_rights ar WHERE ar.tenant_id = a.tenant_id AND ar.asset_id = a.id AND ar.kind = 'PORTRAIT_CONSENT'))))
     AND NOT EXISTS (
       SELECT 1 FROM asset_rights ar WHERE ar.tenant_id = a.tenant_id AND ar.asset_id = a.id
         AND ar.valid_until IS NOT NULL AND ar.valid_until <= (now() AT TIME ZONE 'UTC')::date)
     AND r.purpose = 'RESPONSIVE' AND r.format IN ('WEBP', 'AVIF', 'PNG', 'JPEG') AND r.size_bytes > 0
     AND r.storage_key <> a.storage_key AND r.storage_key <> sf.storage_key`

/** A release leaves the logo out when its stored file is missing or is not an image. */
async function isReadableLogo(tenantId: string, storageKey: string): Promise<boolean> {
  const target = resolveEffectiveStorefrontPublishTarget()
  const at = { tenantId, path: storageKey }
  const file = await (target?.storage?.getObject ? target.storage.getObject(at) : target?.siteEngine.readObject?.(at))?.catch(() => null)
  return Boolean(file && readLogoImage(file.body))
}

export async function listEditorMediaAction(): Promise<EditorMediaAsset[]> {
  const session = await requireSession()
  const db = await getDb()
  const images = (await listLibraryAssets(db, session)).filter((asset) => asset.mimeType.startsWith('image/'))
  const { logo, onSite } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => ({
    logo: (await tx.query<{ id: string; storage_key: string }>(LOGO, [session.tenantId])).rows[0],
    onSite: new Set((await tx.query<{ id: string }>(MAIN_PHOTOS, [session.tenantId])).rows.map((row) => row.id)),
  }))
  if (logo && (await isReadableLogo(session.tenantId, logo.storage_key))) onSite.add(logo.id)
  // isFactualDepiction is deliberately left out: uploads never set the column, so it would block every photo.
  return images.map((asset) => ({
    assetId: asset.id,
    label: asset.fileName,
    origin: asset.origin as EditorMediaAsset['origin'],
    onSite: onSite.has(asset.id),
  }))
}
