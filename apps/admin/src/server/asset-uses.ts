// B5-09: who still uses a library picture, logo, font or original file. A delete is refused while this list is not empty.
import { AppError } from '@platform/core'
import type { Queryable } from '@platform/db'
import { examplePictureSrc } from '@platform/renderer/example-content'

export type AssetUseKind =
  | 'product'
  | 'theme'
  | 'brand'
  | 'certificate'
  | 'payment_code'
  | 'page_draft'
  | 'published_version'
  | 'quote'
  | 'social_post'
  | 'article'
  | 'campaign'
  | 'mail'
  | 'outreach'
  | 'company_profile'
  | 'video'
  | 'evidence'

export interface AssetUse {
  readonly kind: AssetUseKind
  /** the product, route or number concerned; empty when the screen itself says enough */
  readonly label: string
  readonly href: string
}

export class AssetInUse extends AppError {
  readonly uses: readonly AssetUse[]
  constructor(uses: readonly AssetUse[]) {
    super('conflict', 'the file is still in use')
    this.uses = uses
  }
}

export interface UseTarget {
  readonly assets: readonly { readonly id: string; readonly storageKey: string }[]
  readonly sourceFileIds: readonly string[]
  /** facts that cite the file. Deleting an original marks them as missing evidence (B1-13); the library never does that. */
  readonly facts: boolean
}

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/**
 * The save paths call this for the pictures they are about to name. The lock makes a delete of one of them wait for the
 * save; a save that comes second finds the row gone and, from this workspace's own record of the delete, says so. An id
 * that was never deleted here (another workspace's, a mistake) is left to the checks that already exist.
 * Posts, articles, campaigns and mail do not do this: a delete and such a save of the same file in the same instant, in
 * one workspace, can leave a name behind (known limit).
 */
export async function namesDeletedPicture(tx: Queryable, tenantId: string, assetIds: readonly string[]): Promise<boolean> {
  if (assetIds.length === 0) return false
  const held = await tx.query<{ id: string }>(`SELECT id FROM asset WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[]) FOR KEY SHARE`, [tenantId, assetIds])
  const there = new Set(held.rows.map((row) => row.id))
  const missing = assetIds.map((id) => id.toLowerCase()).filter((id) => !there.has(id))
  if (missing.length === 0) return false
  const deleted = await tx.query(
    `SELECT 1 FROM audit_log
      WHERE tenant_id = $1::uuid
        AND ((action = 'asset.deleted' AND lower(target_id::text) = ANY($2::text[]))
          OR (action = 'source_file.deleted' AND metadata->'assetIds' ?| $2::text[]))
      LIMIT 1`,
    [tenantId, [...missing, ...missing.map((id) => id.replaceAll('-', ''))]],
  )
  return deleted.rows.length > 0
}

/** Every `assetId` a page document names. */
export function namedPictures(doc: unknown): string[] {
  const found = new Set<string>()
  const queue: unknown[] = [doc]
  while (queue.length > 0) {
    const node = queue.pop()
    if (!node || typeof node !== 'object') continue
    for (const [key, value] of Object.entries(node)) {
      if (key === 'assetId' && typeof value === 'string' && UUID_RE.test(value)) found.add(value.toLowerCase())
      else queue.push(value)
    }
  }
  return [...found]
}

/** The sample picture a new image field starts with. Like the drawings of a new section, it is not a library file. */
const SAMPLE_PICTURE = '00000000-0000-4000-8000-00000000a101'

/** Pictures a stored page names that this workspace's library does not have. */
export async function missingPictures(tx: Queryable, tenantId: string, doc: unknown): Promise<string[]> {
  const named = namedPictures(doc).filter((id) => id !== SAMPLE_PICTURE && !examplePictureSrc(id))
  if (named.length === 0) return []
  const held = await tx.query<{ id: string }>(`SELECT id FROM asset WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[])`, [tenantId, named])
  const there = new Set(held.rows.map((row) => row.id))
  return named.filter((id) => !there.has(id))
}

const RELEASES = `r.tenant_id = app_tenant_id() AND r.status IN ('BUILDING', 'READY', 'LIVE', 'SUPERSEDED')`

export async function findAssetUses(tx: Queryable, target: UseTarget): Promise<AssetUse[]> {
  const assetIds = target.assets.map((a) => a.id)
  const ids = [...assetIds, ...target.sourceFileIds]
  // stored documents name a picture by its id (with or without dashes) or by where its bytes are
  const marks = [...ids.flatMap((id) => [id, id.replaceAll('-', '')]), ...target.assets.map((a) => a.storageKey)].map((m) => `%${m}%`)
  const uses: AssetUse[] = []
  const add = async (kind: AssetUseKind, sql: string, params: unknown[], href: (row: { ref: string | null }) => string) => {
    const res = await tx.query<{ label: string | null; ref: string | null }>(`${sql} LIMIT 20`, params)
    for (const row of res.rows) uses.push({ kind, label: row.label ?? '', href: href(row) })
  }
  const at = (href: string) => () => href
  // every column of a row, so a reference in any stored field is found
  const mentions = (table: string) => `FROM ${table} t WHERE t.tenant_id = app_tenant_id() AND row_to_json(t)::text ILIKE ANY($1::text[])`

  await add(
    'product',
    `SELECT DISTINCT p.name_zh AS label, NULL AS ref FROM product p WHERE p.tenant_id = app_tenant_id() AND (
       EXISTS (SELECT 1 FROM product_asset x WHERE x.tenant_id = p.tenant_id AND x.product_id = p.id AND x.asset_id = ANY($1::uuid[]))
       OR EXISTS (SELECT 1 FROM product_variant v WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id AND row_to_json(v)::text ILIKE ANY($2::text[])))`,
    [assetIds, marks],
    at('/products/catalog'),
  )
  await add(
    'theme',
    `SELECT NULL AS label, NULL AS ref FROM brand b WHERE b.tenant_id = app_tenant_id() AND b.logo_asset_id = ANY($1::uuid[])
     UNION SELECT NULL, NULL FROM site s WHERE s.tenant_id = app_tenant_id() AND s.settings::text ILIKE ANY($2::text[])`,
    [assetIds, marks],
    at('/site/theme'),
  )
  await add(
    'brand',
    `SELECT brand_name AS label, NULL AS ref FROM tenant_brand_profile WHERE tenant_id = app_tenant_id() AND logo_asset_id = ANY($1::uuid[])`,
    [assetIds],
    at('/brands'),
  )
  await add(
    'certificate',
    `SELECT cert_number AS label, NULL AS ref FROM certificate WHERE tenant_id = app_tenant_id()
        AND (display_asset_id = ANY($1::uuid[]) OR source_file_id = ANY($2::uuid[]) OR authorization_file_id = ANY($2::uuid[]))`,
    [assetIds, target.sourceFileIds],
    at('/facts'),
  )
  await add(
    'payment_code',
    `SELECT label, NULL AS ref FROM payment_link WHERE tenant_id = app_tenant_id() AND qr_asset_id = ANY($1::uuid[])`,
    [assetIds],
    at('/payments'),
  )
  await add(
    'page_draft',
    `SELECT route AS label, id::text AS ref FROM page WHERE tenant_id = app_tenant_id() AND draft_data::text ILIKE ANY($1::text[]) ORDER BY route`,
    [marks],
    (row) => `/editor?pageId=${row.ref}`,
  )
  // a stored release can be restored, so its pages and settings are uses too
  await add(
    'published_version',
    `SELECT DISTINCT 'v' || coalesce(s.version, 1) AS label, NULL AS ref FROM site_release r
       LEFT JOIN site_spec_version s ON s.tenant_id = r.tenant_id AND s.id = r.spec_version_id
      WHERE ${RELEASES} AND (r.settings_snapshot::text ILIKE ANY($1::text[]) OR s.spec::text ILIKE ANY($1::text[])
        OR EXISTS (SELECT 1 FROM release_page rp JOIN page_version v ON v.tenant_id = rp.tenant_id AND v.id = rp.page_version_id
                    WHERE rp.tenant_id = r.tenant_id AND rp.release_id = r.id AND v.data::text ILIKE ANY($1::text[])))
      ORDER BY label`,
    [marks],
    at('/site/releases'),
  )
  await add(
    'quote',
    `SELECT DISTINCT q.number AS label, q.id::text AS ref FROM quote q WHERE q.tenant_id = app_tenant_id() AND (
       q.prefill_sources::text ILIKE ANY($1::text[])
       OR EXISTS (SELECT 1 FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id AND row_to_json(l)::text ILIKE ANY($1::text[]))
       OR EXISTS (SELECT 1 FROM quote_version v WHERE v.tenant_id = q.tenant_id AND v.quote_id = q.id AND v.document::text ILIKE ANY($1::text[])))`,
    [marks],
    (row) => `/quotes/editor/${row.ref}`,
  )
  await add(
    'social_post',
    `SELECT DISTINCT p.topic AS label, NULL AS ref FROM social_post p WHERE p.tenant_id = app_tenant_id() AND EXISTS (
       SELECT 1 FROM social_post_media m WHERE m.tenant_id = p.tenant_id AND m.post_id = p.id AND m.asset_id = ANY($1::uuid[]))
     UNION SELECT NULL, NULL FROM shot_list_item WHERE tenant_id = app_tenant_id() AND fulfilled_asset_id = ANY($1::uuid[])`,
    [assetIds],
    at('/marketing/posts'),
  )
  await add('article', `SELECT title AS label, NULL AS ref ${mentions('content_hub_article')}`, [marks], at('/marketing/content-hub'))
  await add('campaign', `SELECT campaign_name AS label, NULL AS ref ${mentions('marketing_campaign')}`, [marks], at('/marketing/campaigns'))
  await add('outreach', `SELECT NULL AS label, NULL AS ref ${mentions('outreach_sequence')}`, [marks], at('/marketing/outreach'))
  await add('mail', `SELECT DISTINCT NULL AS label, inquiry_id::text AS ref ${mentions('reply_draft')}`, [marks], (row) => `/inquiries/${row.ref}`)
  await add('mail', `SELECT NULL AS label, NULL AS ref ${mentions('outbound_message')}`, [marks], at('/inquiries'))
  await add('company_profile', `SELECT NULL AS label, NULL AS ref ${mentions('company_profile')}`, [marks], at('/settings/profile-brand'))
  await add(
    'video',
    `SELECT NULL AS label, NULL AS ref FROM video_job WHERE tenant_id = app_tenant_id() AND source_asset_id = ANY($1::uuid[]) AND finished_at IS NULL
     UNION ALL SELECT NULL, NULL FROM render_job WHERE tenant_id = app_tenant_id() AND finished_at IS NULL AND input::text ILIKE ANY($2::text[])`,
    [assetIds, marks],
    at('/marketing/plans'),
  )
  if (target.facts) {
    await add(
      'evidence',
      `SELECT DISTINCT f.attribute_key AS label, NULL AS ref FROM fact f WHERE f.tenant_id = app_tenant_id() AND (f.source_file_id = ANY($1::uuid[])
          OR EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.source_file_id = ANY($1::uuid[])))`,
      [target.sourceFileIds],
      at('/assets/originals'),
    )
  }
  return hideUnreadable(tx, uses)
}

/** what reading each of these needs; the others are open to whoever may delete files */
const READ_NEEDS: Partial<Record<AssetUseKind, string>> = { payment_code: 'psp.manage', quote: 'quote.create', mail: 'inquiry.view' }

/** A role that may not read a use is told only that there is one of that kind: no name, number or link. */
async function hideUnreadable(tx: Queryable, uses: readonly AssetUse[]): Promise<AssetUse[]> {
  const hidden = new Set<AssetUseKind>()
  for (const [kind, permission] of Object.entries(READ_NEEDS) as [AssetUseKind, string][]) {
    if (!uses.some((use) => use.kind === kind)) continue
    const may = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), $1, 'read') AS ok`, [permission])
    if (!may.rows[0]?.ok) hidden.add(kind)
  }
  return [...uses.filter((use) => !hidden.has(use.kind)), ...[...hidden].map((kind) => ({ kind, label: '', href: '' }))]
}
