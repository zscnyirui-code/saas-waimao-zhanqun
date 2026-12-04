// ADM-ASSET 素材库的服务端仓库（规格 docs/engineering/adm-asset-spec.md 第 A 节）。
// 所有读写经 asMember（db.asTenant，非成员转 forbidden）；租户号、用户号只取会话；SQL 一律参数化。
// “主图、证书图只能是实拍”“来源不能改回实拍”“确认人只能是本人”这些硬规则在数据库触发器里（0320、0330、0340），
// 这里不绕开，只把拒绝映射成错误码。
import { AppError, isoDateSchema, SITE_LOCALES } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AdminSessionLike, asMember, assertUuid, canWrite, loadMember, requireAccess } from './member'

export const ASSET_GROUPS = ['all', 'product', 'factory', 'certificate', 'video', 'ai', 'unused', 'rights'] as const
export type AssetGroup = (typeof ASSET_GROUPS)[number]
export const ASSET_KINDS = ['IMAGE', 'VIDEO', 'DOCUMENT'] as const
export const ASSET_ORIGINS = ['UPLOADED', 'AI_GENERATED', 'AI_EDITED', 'LICENSED_STOCK'] as const
export const ASSET_ROLES = ['MAIN', 'GALLERY', 'VIDEO', 'DATASHEET', 'MANUAL', 'PHOTOMETRIC', 'CERTIFICATE'] as const
export const GALLERY_GROUPS = ['WORKSHOP', 'EQUIPMENT', 'TESTING', 'WAREHOUSE', 'TEAM'] as const
export const RIGHTS_KINDS = ['STOCK_LICENSE', 'LOGO_PERMISSION', 'PORTRAIT_CONSENT'] as const
const RELABEL_TARGETS = ['AI_GENERATED', 'AI_EDITED', 'LICENSED_STOCK'] as const

const PERM = 'product.manage' as const

async function scopeOf(tx: Tx, session: AdminSessionLike, mode: 'read' | 'write'): Promise<{ write: boolean }> {
  const member = await loadMember(tx, session)
  requireAccess(member, PERM, mode)
  return { write: canWrite(member, PERM) }
}

/** 参数构造器：每条查询一个，参数都带类型（PGlite 推不出没被引用的参数类型） */
class P {
  values: unknown[] = []
  add(v: unknown, type: string): string {
    this.values.push(v)
    return `$${this.values.length}::${type}`
  }
}

type Row = Record<string, unknown>
const num = (v: unknown): number => Number(v)
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)))
const toDateOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : toDate(v))
const dateOnly = (v: unknown): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') return v.slice(0, 10)
  const d = v as Date
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

// ---------------------------------------------------------------- 输入规整

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new AppError('invalid_input', `unknown ${what}`)
  return v as T
}

function text(v: unknown, what: string, min: number, max: number): string {
  if (typeof v !== 'string') throw new AppError('invalid_input', `${what} must be a string`)
  const s = v.trim()
  if (s.length < min || s.length > max) throw new AppError('invalid_input', `${what} must be ${min}..${max} characters`)
  return s
}

function optText(v: unknown, what: string, max: number): string | null {
  if (v === undefined || v === null) return null
  const s = text(v, what, 0, max)
  return s === '' ? null : s
}

function dateOf(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !isoDateSchema.safeParse(v).success)
    throw new AppError('invalid_input', `${what} must be YYYY-MM-DD`)
  return v
}

function mapDbError(e: unknown): never {
  if (e instanceof AppError) throw e
  const code = (e as { code?: unknown })?.code
  const msg = e instanceof Error ? e.message : String(e)
  if (code === '42501') throw new AppError('forbidden', msg)
  if (code === '23505' || /duplicate key|unique constraint/i.test(msg)) throw new AppError('conflict', msg)
  if (code === '23514') {
    // 触发器的业务拒绝（实拍规则、来源规则）是前置条件没满足；表上的 CHECK 约束是入参不合法
    if (/violates check constraint/i.test(msg)) throw new AppError('invalid_input', msg)
    throw new AppError('precondition_failed', msg)
  }
  if (code === '23503' || code === '22P02' || code === '23502' || code === '22007' || code === '22008') throw new AppError('invalid_input', msg)
  throw e
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    mapDbError(e)
  }
}

async function audit(tx: Tx, session: AdminSessionLike, action: string, targetId: string, metadata: Record<string, unknown>): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3::text, 'asset', $4::uuid, $5::jsonb)`,
    [session.tenantId, session.userId, action, targetId, JSON.stringify(metadata)],
  )
}

// ---------------------------------------------------------------- 共用的 SQL 片段

const FILE_NAME = `coalesce(sf.file_name, regexp_replace(a.storage_key, '^.*/', ''))`
const USAGE = `(
  (SELECT count(*) FROM product_asset pa WHERE pa.tenant_id = a.tenant_id AND pa.asset_id = a.id)
  + (SELECT count(*) FROM brand b WHERE b.tenant_id = a.tenant_id AND b.logo_asset_id = a.id)
  + (SELECT count(*) FROM certificate c WHERE c.tenant_id = a.tenant_id AND c.display_asset_id = a.id)
  + (SELECT count(*) FROM payment_link pl WHERE pl.tenant_id = a.tenant_id AND pl.qr_asset_id = a.id))::int`
const RIGHTS_PENDING = `(cardinality(a.rights_issues) > 0 AND a.rights_confirmed_at IS NULL)`

const GROUP_SQL: Record<AssetGroup, string> = {
  all: 'true',
  product: `EXISTS (SELECT 1 FROM product_asset pa WHERE pa.tenant_id = a.tenant_id AND pa.asset_id = a.id AND pa.role IN ('MAIN','GALLERY'))`,
  factory: 'a.gallery_group IS NOT NULL',
  certificate: `(EXISTS (SELECT 1 FROM product_asset pa WHERE pa.tenant_id = a.tenant_id AND pa.asset_id = a.id AND pa.role = 'CERTIFICATE')
    OR EXISTS (SELECT 1 FROM certificate c WHERE c.tenant_id = a.tenant_id AND c.display_asset_id = a.id))`,
  video: `a.kind = 'VIDEO'`,
  ai: `a.origin IN ('AI_GENERATED','AI_EDITED')`,
  unused: `${USAGE} = 0`,
  rights: RIGHTS_PENDING,
}

const FROM = `asset a LEFT JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id`

const LIST_COLUMNS = `a.id, ${FILE_NAME} AS file_name, a.kind, a.origin, a.mime_type, a.size_bytes, a.width, a.height, a.duration_sec, a.tags,
  a.gallery_group, a.is_factual_depiction, ${RIGHTS_PENDING} AS rights_pending, a.alt_text, ${USAGE} AS usage_count, a.created_at`

// ---------------------------------------------------------------- 2. 列表

export interface AssetListItem {
  id: string
  fileName: string
  kind: string
  origin: string
  mimeType: string
  sizeBytes: number
  width: number | null
  height: number | null
  durationSec: number | null
  tags: string[]
  galleryGroup: string | null
  isFactualDepiction: boolean
  rightsPending: boolean
  altLocales: string[]
  usageCount: number
  createdAt: Date
}

function altLocalesOf(v: unknown): string[] {
  if (!v || typeof v !== 'object') return []
  return Object.keys(v as Record<string, unknown>).sort()
}

function itemOf(r: Row): AssetListItem {
  return {
    id: r.id as string,
    fileName: r.file_name as string,
    kind: r.kind as string,
    origin: r.origin as string,
    mimeType: r.mime_type as string,
    sizeBytes: num(r.size_bytes),
    width: numOrNull(r.width),
    height: numOrNull(r.height),
    durationSec: numOrNull(r.duration_sec),
    tags: (r.tags as string[] | null) ?? [],
    galleryGroup: (r.gallery_group as string | null) ?? null,
    isFactualDepiction: r.is_factual_depiction === true,
    rightsPending: r.rights_pending === true,
    altLocales: altLocalesOf(r.alt_text),
    usageCount: num(r.usage_count),
    createdAt: toDate(r.created_at),
  }
}

export interface AssetFilter {
  group?: string
  kind?: string
  origin?: string
  productId?: string
  tag?: string
  q?: string
  page?: number
  pageSize?: number
}

interface ParsedFilter {
  group: AssetGroup
  kind: string | null
  origin: string | null
  productId: string | null
  tag: string | null
  q: string
}

const blank = (v: unknown) => v === undefined || v === null || v === ''

function parseFilter(filter: AssetFilter): ParsedFilter {
  if (!filter || typeof filter !== 'object') throw new AppError('invalid_input', 'filter must be an object')
  const group = blank(filter.group) ? 'all' : oneOf(filter.group, ASSET_GROUPS, 'group')
  const kind = blank(filter.kind) ? null : oneOf(filter.kind, ASSET_KINDS, 'kind')
  const origin = blank(filter.origin) ? null : oneOf(filter.origin, ASSET_ORIGINS, 'origin')
  const productId = blank(filter.productId) ? null : assertUuid(filter.productId, 'productId')
  const tag = filter.tag === undefined || filter.tag === null ? null : text(filter.tag, 'tag', 1, 40)
  if (filter.q !== undefined && typeof filter.q !== 'string') throw new AppError('invalid_input', 'q must be a string')
  const q = (filter.q ?? '').trim()
  if (q.length > 100) throw new AppError('invalid_input', 'query too long')
  return { group, kind, origin, productId, tag, q }
}

/** 除分组以外的筛选条件 */
function baseConds(f: ParsedFilter, p: P, tenantId: string): string {
  const conds = [`a.tenant_id = ${p.add(tenantId, 'uuid')}`]
  if (f.kind) conds.push(`a.kind = ${p.add(f.kind, 'text')}`)
  if (f.origin) conds.push(`a.origin = ${p.add(f.origin, 'text')}`)
  if (f.productId)
    conds.push(
      `EXISTS (SELECT 1 FROM product_asset pa WHERE pa.tenant_id = a.tenant_id AND pa.asset_id = a.id AND pa.product_id = ${p.add(f.productId, 'uuid')})`,
    )
  if (f.tag) conds.push(`EXISTS (SELECT 1 FROM unnest(a.tags) t(v) WHERE lower(t.v) = lower(${p.add(f.tag, 'text')}))`)
  if (f.q) {
    const like = p.add(`%${f.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`, 'text')
    conds.push(`(${FILE_NAME} ILIKE ${like} OR EXISTS (SELECT 1 FROM unnest(a.tags) t(v) WHERE t.v ILIKE ${like}))`)
  }
  return conds.join(' AND ')
}

export async function listAssets(
  db: Db,
  session: AdminSessionLike,
  filter: AssetFilter = {},
): Promise<{ items: AssetListItem[]; total: number; page: number; pageSize: number; counts: Record<AssetGroup, number> }> {
  const f = parseFilter(filter)
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 24
  if (!Number.isInteger(page) || page < 1) throw new AppError('invalid_input', 'page must be >= 1')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new AppError('invalid_input', 'pageSize must be 1..100')
  if ((page - 1) * pageSize > 2_147_483_647) throw new AppError('invalid_input', 'page is too large')
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const cp = new P()
    const filters = ASSET_GROUPS.map((g) => `count(*) FILTER (WHERE ${GROUP_SQL[g]}) AS "${g}"`).join(', ')
    const c = await tx.query<Row>(`SELECT ${filters} FROM ${FROM} WHERE ${baseConds(f, cp, session.tenantId)}`, cp.values)
    const counts = Object.fromEntries(ASSET_GROUPS.map((g) => [g, num(c.rows[0]?.[g] ?? 0)])) as Record<AssetGroup, number>
    const p = new P()
    const rows = await tx.query<Row>(
      `SELECT ${LIST_COLUMNS} FROM ${FROM}
        WHERE ${baseConds(f, p, session.tenantId)} AND ${GROUP_SQL[f.group]}
        ORDER BY a.created_at DESC, a.id LIMIT ${p.add(pageSize, 'int')} OFFSET ${p.add((page - 1) * pageSize, 'int')}`,
      p.values,
    )
    return { items: rows.rows.map(itemOf), total: counts[f.group], page, pageSize, counts }
  })
}

// ---------------------------------------------------------------- 3. 详情

export type AssetUsage =
  | { type: 'product'; productId: string; productName: string; variantModel: string | null; role: string }
  | { type: 'brand_logo' }
  | { type: 'certificate'; certificateId: string; label: string }
  | { type: 'payment_qr' }

export interface AssetDetail extends AssetListItem {
  aiModel: string | null
  aiProvider: string | null
  altText: Record<string, string>
  focal: { x: number; y: number } | null
  sha256: string
  qualityScore: number | null
  rightsIssues: string[]
  rightsConfirmedBy: { id: string; name: string } | null
  rightsConfirmedAt: Date | null
  rightsNote: string | null
  sourceFile: { id: string; fileName: string } | null
  derivedFrom: { id: string; fileName: string } | null
  renditions: {
    id: string
    purpose: string
    format: string
    width: number | null
    height: number | null
    locale: string | null
    sizeBytes: number
    confirmedAt: Date | null
  }[]
  rights: {
    id: string
    kind: string
    licensor: string | null
    licenseRef: string | null
    scope: string | null
    validUntil: string | null
    confirmedBy: { id: string; name: string }
    confirmedAt: Date
    note: string | null
  }[]
  usages: AssetUsage[]
  duplicates: { id: string; fileName: string; reason: 'same_file' | 'similar' }[]
  caps: { canWrite: boolean; canBeMain: boolean; canDelete: boolean }
}

async function usagesOf(tx: Tx, tenantId: string, assetId: string): Promise<AssetUsage[]> {
  const r = await tx.query<Row>(
    `SELECT * FROM (
       SELECT 'product' AS type, pa.product_id AS ref_id, p.name_zh || coalesce(' · ' || p.model_no, '') AS label, v.model_no AS variant_model, pa.role, 1 AS ord, pa.sort_order AS so
         FROM product_asset pa JOIN product p ON p.tenant_id = pa.tenant_id AND p.id = pa.product_id
         LEFT JOIN product_variant v ON v.tenant_id = pa.tenant_id AND v.id = pa.variant_id
        WHERE pa.tenant_id = $1::uuid AND pa.asset_id = $2::uuid
       UNION ALL
       SELECT 'brand_logo', NULL::uuid, NULL, NULL, NULL, 0, 0 FROM brand b WHERE b.tenant_id = $1::uuid AND b.logo_asset_id = $2::uuid
       UNION ALL
       SELECT 'certificate', c.id, c.scheme_code || ' ' || c.cert_number, NULL, NULL, 2, 0 FROM certificate c WHERE c.tenant_id = $1::uuid AND c.display_asset_id = $2::uuid
       UNION ALL
       SELECT 'payment_qr', NULL::uuid, NULL, NULL, NULL, 3, 0 FROM payment_link pl WHERE pl.tenant_id = $1::uuid AND pl.qr_asset_id = $2::uuid
     ) u ORDER BY ord, label, so LIMIT 50`,
    [tenantId, assetId],
  )
  return r.rows.map((x): AssetUsage => {
    if (x.type === 'brand_logo') return { type: 'brand_logo' }
    if (x.type === 'payment_qr') return { type: 'payment_qr' }
    if (x.type === 'certificate') return { type: 'certificate', certificateId: x.ref_id as string, label: x.label as string }
    return {
      type: 'product',
      productId: x.ref_id as string,
      productName: x.label as string,
      variantModel: (x.variant_model as string | null) ?? null,
      role: x.role as string,
    }
  })
}

export async function getAsset(db: Db, session: AdminSessionLike, id: string): Promise<AssetDetail | null> {
  const assetId = assertUuid(id)
  return asMember(db, session, async (tx) => {
    const s = await scopeOf(tx, session, 'read')
    const t = session.tenantId
    const r = await tx.query<Row>(
      `SELECT ${LIST_COLUMNS}, a.ai_model, a.ai_provider_code, a.focal_x, a.focal_y, a.sha256, a.quality_score, a.rights_issues,
              a.rights_confirmed_by, u.display_name AS rights_confirmed_name, a.rights_confirmed_at, a.rights_note, a.phash,
              a.source_file_id, sf.file_name AS source_file_name,
              a.derived_from_asset_id, (SELECT coalesce(dsf.file_name, regexp_replace(d.storage_key, '^.*/', ''))
                                          FROM asset d LEFT JOIN source_file dsf ON dsf.tenant_id = d.tenant_id AND dsf.id = d.source_file_id
                                         WHERE d.tenant_id = a.tenant_id AND d.id = a.derived_from_asset_id) AS derived_name
         FROM ${FROM} LEFT JOIN user_account u ON u.id = a.rights_confirmed_by
        WHERE a.tenant_id = $1::uuid AND a.id = $2::uuid`,
      [t, assetId],
    )
    const row = r.rows[0]
    if (!row) return null
    const rend = await tx.query<Row>(
      `SELECT id, purpose, format, width, height, locale, size_bytes, confirmed_at FROM asset_rendition
        WHERE tenant_id = $1::uuid AND asset_id = $2::uuid ORDER BY purpose, format, width NULLS FIRST, locale NULLS FIRST, id`,
      [t, assetId],
    )
    const rights = await tx.query<Row>(
      `SELECT r.id, r.kind, r.licensor, r.license_ref, r.scope, r.valid_until, r.confirmed_by, u.display_name, r.confirmed_at, r.note
         FROM asset_rights r LEFT JOIN user_account u ON u.id = r.confirmed_by
        WHERE r.tenant_id = $1::uuid AND r.asset_id = $2::uuid ORDER BY r.confirmed_at DESC, r.id`,
      [t, assetId],
    )
    const dup = await tx.query<Row>(
      `SELECT a.id, ${FILE_NAME} AS file_name, CASE WHEN a.sha256 = $3::text THEN 'same_file' ELSE 'similar' END AS reason
         FROM ${FROM}
        WHERE a.tenant_id = $1::uuid AND a.id <> $2::uuid AND (a.sha256 = $3::text OR ($4::bigint IS NOT NULL AND a.phash = $4::bigint))
        ORDER BY (a.sha256 = $3::text) DESC, a.created_at DESC, a.id LIMIT 20`,
      [t, assetId, row.sha256, row.phash ?? null],
    )
    const base = itemOf(row)
    return {
      ...base,
      aiModel: (row.ai_model as string | null) ?? null,
      aiProvider: (row.ai_provider_code as string | null) ?? null,
      altText: { ...((row.alt_text as Record<string, string> | null) ?? {}) },
      focal: row.focal_x === null || row.focal_x === undefined ? null : { x: num(row.focal_x), y: num(row.focal_y) },
      sha256: String(row.sha256).trim(),
      qualityScore: numOrNull(row.quality_score),
      rightsIssues: (row.rights_issues as string[] | null) ?? [],
      rightsConfirmedBy: row.rights_confirmed_by ? { id: row.rights_confirmed_by as string, name: (row.rights_confirmed_name as string | null) ?? '' } : null,
      rightsConfirmedAt: toDateOrNull(row.rights_confirmed_at),
      rightsNote: (row.rights_note as string | null) ?? null,
      sourceFile: row.source_file_id ? { id: row.source_file_id as string, fileName: (row.source_file_name as string | null) ?? '' } : null,
      derivedFrom: row.derived_from_asset_id ? { id: row.derived_from_asset_id as string, fileName: (row.derived_name as string | null) ?? '' } : null,
      renditions: rend.rows.map((x) => ({
        id: x.id as string,
        purpose: x.purpose as string,
        format: x.format as string,
        width: numOrNull(x.width),
        height: numOrNull(x.height),
        locale: (x.locale as string | null) ?? null,
        sizeBytes: num(x.size_bytes),
        confirmedAt: toDateOrNull(x.confirmed_at),
      })),
      rights: rights.rows.map((x) => ({
        id: x.id as string,
        kind: x.kind as string,
        // 授权方、编号、范围、备注可能含个人数据（肖像同意书），只给有写权限的人（安全预审 C5）
        licensor: s.write ? ((x.licensor as string | null) ?? null) : null,
        licenseRef: s.write ? ((x.license_ref as string | null) ?? null) : null,
        scope: s.write ? ((x.scope as string | null) ?? null) : null,
        validUntil: dateOnly(x.valid_until),
        confirmedBy: { id: x.confirmed_by as string, name: (x.display_name as string | null) ?? '' },
        confirmedAt: toDate(x.confirmed_at),
        note: s.write ? ((x.note as string | null) ?? null) : null,
      })),
      usages: await usagesOf(tx, t, assetId),
      duplicates: dup.rows.map((x) => ({ id: x.id as string, fileName: x.file_name as string, reason: x.reason as 'same_file' | 'similar' })),
      caps: {
        canWrite: s.write,
        canBeMain: base.origin === 'UPLOADED' && base.kind === 'IMAGE',
        canDelete: s.write && base.usageCount === 0,
      },
    }
  })
}

// ---------------------------------------------------------------- 写入共用

interface AssetCore {
  id: string
  origin: string
  kind: string
  tenant_id: string
  alt_text: Record<string, string> | null
  rights_issues: string[]
  rights_confirmed_at: Date | null
  sha256: string
  file_name: string
}

/** 本租户的素材，锁行；没有就 not_found（RLS 让别的租户的行不可见，也是 not_found） */
async function lockAsset(tx: Tx, tenantId: string, id: string): Promise<AssetCore> {
  const r = await tx.query<AssetCore>(
    `SELECT a.id, a.origin, a.kind, a.tenant_id, a.alt_text, a.rights_issues, a.rights_confirmed_at, a.sha256, ${FILE_NAME} AS file_name
       FROM asset a LEFT JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
      WHERE a.tenant_id = $1::uuid AND a.id = $2::uuid FOR UPDATE OF a`,
    [tenantId, id],
  )
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'asset not found')
  return row
}

// ---------------------------------------------------------------- 4. 改属性

export interface AssetPatch {
  tags?: unknown
  altText?: unknown
  focal?: unknown
  galleryGroup?: unknown
  rightsNote?: unknown
}

function normTags(v: unknown): string[] {
  if (!Array.isArray(v)) throw new AppError('invalid_input', 'tags must be an array')
  const out: string[] = []
  const seen = new Set<string>()
  for (const t of v) {
    const s = text(t, 'tag', 1, 40)
    const k = s.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(s)
  }
  if (out.length > 20) throw new AppError('invalid_input', 'at most 20 tags')
  return out
}

function altPatchOf(v: unknown): Record<string, string | null> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AppError('invalid_input', 'altText must be an object')
  const out: Record<string, string | null> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!(SITE_LOCALES as readonly string[]).includes(k)) throw new AppError('invalid_input', `unknown locale ${k}`)
    out[k] = val === null ? null : text(val, `altText.${k}`, 1, 250)
  }
  return out
}

function focalOf(v: unknown): { x: number; y: number } | null {
  if (v === null) return null
  if (!v || typeof v !== 'object') throw new AppError('invalid_input', 'focal must be {x,y} or null')
  const { x, y } = v as { x?: unknown; y?: unknown }
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1
  if (!ok(x) || !ok(y)) throw new AppError('invalid_input', 'focal x and y must be 0..1')
  return { x: Math.round((x as number) * 1000) / 1000, y: Math.round((y as number) * 1000) / 1000 }
}

export async function updateAsset(db: Db, session: AdminSessionLike, id: string, patch: AssetPatch): Promise<void> {
  const assetId = assertUuid(id)
  if (!patch || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  const sets: { col: string; field: string; build: (p: P) => string }[] = []
  if (patch.tags !== undefined) {
    const tags = normTags(patch.tags)
    sets.push({ col: 'tags', field: 'tags', build: (p) => p.add(tags, 'text[]') })
  }
  let altPatch: Record<string, string | null> | null = null
  if (patch.altText !== undefined) altPatch = altPatchOf(patch.altText)
  if (patch.focal !== undefined) {
    const f = focalOf(patch.focal)
    sets.push({ col: 'focal_x', field: 'focal', build: (p) => p.add(f?.x ?? null, 'numeric') })
    sets.push({ col: 'focal_y', field: 'focal', build: (p) => p.add(f?.y ?? null, 'numeric') })
  }
  if (patch.galleryGroup !== undefined) {
    const g = patch.galleryGroup === null ? null : oneOf(patch.galleryGroup, GALLERY_GROUPS, 'galleryGroup')
    sets.push({ col: 'gallery_group', field: 'galleryGroup', build: (p) => p.add(g, 'text') })
  }
  if (patch.rightsNote !== undefined) {
    const n = optText(patch.rightsNote, 'rightsNote', 500)
    sets.push({ col: 'rights_note', field: 'rightsNote', build: (p) => p.add(n, 'text') })
  }
  if (sets.length === 0 && altPatch === null) throw new AppError('invalid_input', 'nothing to update')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const a = await lockAsset(tx, session.tenantId, assetId)
    if (altPatch) {
      const merged: Record<string, string> = { ...(a.alt_text ?? {}) }
      for (const [k, v] of Object.entries(altPatch)) {
        if (v === null) delete merged[k]
        else merged[k] = v
      }
      sets.push({ col: 'alt_text', field: 'altText', build: (p) => p.add(JSON.stringify(merged), 'jsonb') })
    }
    const p = new P()
    const assigns = sets.map((s) => `${s.col} = ${s.build(p)}`).join(', ')
    await guard(() => tx.query(`UPDATE asset SET ${assigns} WHERE tenant_id = ${p.add(session.tenantId, 'uuid')} AND id = ${p.add(assetId, 'uuid')}`, p.values))
    await audit(tx, session, 'asset.update', assetId, { fields: [...new Set(sets.map((s) => s.field))] })
  })
}

// ---------------------------------------------------------------- 5. 改标来源

export async function setAssetOrigin(db: Db, session: AdminSessionLike, id: string, input: { origin: unknown; aiModel?: unknown }): Promise<void> {
  const assetId = assertUuid(id)
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  if (input.origin === 'UPLOADED') throw new AppError('invalid_transition', 'an asset cannot be relabelled as uploaded')
  const origin = oneOf(input.origin, RELABEL_TARGETS, 'origin')
  const isAi = origin === 'AI_GENERATED' || origin === 'AI_EDITED'
  const aiModel = isAi ? text(input.aiModel, 'aiModel', 1, 100) : optText(input.aiModel, 'aiModel', 100)
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const a = await lockAsset(tx, session.tenantId, assetId)
    if (a.origin === origin) throw new AppError('invalid_transition', 'origin unchanged')
    // 只有实拍上传的素材能改标；AI 与图库素材之间不互改（数据库只拦改回实拍，这里按规格收紧）
    if (a.origin !== 'UPLOADED') throw new AppError('precondition_failed', 'only an uploaded asset can be relabelled')
    const qr = await tx.query(`SELECT 1 FROM payment_link WHERE tenant_id = $1::uuid AND qr_asset_id = $2::uuid LIMIT 1`, [session.tenantId, assetId])
    if ((qr.rowCount ?? 0) > 0) throw new AppError('precondition_failed', 'a payment QR code cannot be relabelled')
    await guard(() =>
      tx.query(
        `UPDATE asset SET origin = $3::text, ai_model = coalesce($4::text, ai_model), is_factual_depiction = false
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, assetId, origin, aiModel],
      ),
    )
    await audit(tx, session, 'asset.origin', assetId, { from: a.origin, to: origin })
  })
}

// ---------------------------------------------------------------- 6. 权利确认

export interface RightsInput {
  kind: unknown
  licensor?: unknown
  licenseRef?: unknown
  scope?: unknown
  validUntil?: unknown
  note?: unknown
}

export async function confirmRights(db: Db, session: AdminSessionLike, id: string, input: RightsInput): Promise<string> {
  const assetId = assertUuid(id)
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const kind = oneOf(input.kind, RIGHTS_KINDS, 'kind')
  const licensor = optText(input.licensor, 'licensor', 200)
  const licenseRef = optText(input.licenseRef, 'licenseRef', 200)
  const scope = optText(input.scope, 'scope', 500)
  const validUntil = dateOf(input.validUntil, 'validUntil')
  // 已过期的授权不能用来确认（安全预审 C1）：有效期必须晚于今天（UTC）
  if (validUntil !== null && validUntil <= new Date().toISOString().slice(0, 10)) throw new AppError('invalid_input', 'validUntil must be after today')
  const note = optText(input.note, 'note', 500)
  if (kind === 'STOCK_LICENSE' && (!licensor || !licenseRef)) throw new AppError('invalid_input', 'stock license needs licensor and licenseRef')
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const a = await lockAsset(tx, session.tenantId, assetId)
    const rid = await guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO asset_rights (tenant_id, asset_id, kind, licensor, license_ref, scope, valid_until, confirmed_by, note)
         VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text, $7::date, $8::uuid, $9::text) RETURNING id`,
        [session.tenantId, assetId, kind, licensor, licenseRef, scope, validUntil, session.userId, note],
      )
      return r.rows[0]?.id as string
    })
    if ((a.rights_issues ?? []).length > 0 && a.rights_confirmed_at === null) {
      await guard(() =>
        tx.query(`UPDATE asset SET rights_confirmed_by = $3::uuid, rights_confirmed_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
          session.tenantId,
          assetId,
          session.userId,
        ]),
      )
    }
    await audit(tx, session, 'asset.rights_confirm', assetId, { kind })
    return rid
  })
}

// ---------------------------------------------------------------- 7、8. 挂到产品、取下

export async function attachToProduct(
  db: Db,
  session: AdminSessionLike,
  assetId: string,
  input: { productId: unknown; role: unknown; variantId?: unknown },
): Promise<void> {
  const aid = assertUuid(assetId, 'assetId')
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const productId = assertUuid(input.productId, 'productId')
  const role = oneOf(input.role, ASSET_ROLES, 'role')
  const variantId = blank(input.variantId) ? null : assertUuid(input.variantId, 'variantId')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const t = session.tenantId
    const a = await lockAsset(tx, t, aid)
    const prod = await tx.query(`SELECT 1 FROM product WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, [t, productId])
    if (prod.rowCount === 0) throw new AppError('invalid_input', 'product not found')
    if (variantId) {
      const v = await tx.query(`SELECT 1 FROM product_variant WHERE tenant_id = $1::uuid AND product_id = $2::uuid AND id = $3::uuid`, [
        t,
        productId,
        variantId,
      ])
      if (v.rowCount === 0) throw new AppError('invalid_input', 'variant not found')
    }
    if ((a.rights_issues ?? []).length > 0 && a.rights_confirmed_at === null)
      throw new AppError('precondition_failed', 'rights must be confirmed before public use')
    const existing = await tx.query<{ role: string; variant_id: string | null }>(
      `SELECT role, variant_id FROM product_asset WHERE tenant_id = $1::uuid AND product_id = $2::uuid AND asset_id = $3::uuid`,
      [t, productId, aid],
    )
    const cur = existing.rows[0]
    // 同角色同变体才算重复；换变体（例如把主图从产品级移到某个变体）照常改
    if (cur && cur.role === role && (cur.variant_id ?? null) === variantId) throw new AppError('conflict', 'already attached with this role')
    if (role === 'MAIN') {
      // 同一产品（同一变体，或都不挂变体）的旧主图降为图集
      await guard(() =>
        tx.query(
          `UPDATE product_asset SET role = 'GALLERY'
            WHERE tenant_id = $1::uuid AND product_id = $2::uuid AND role = 'MAIN' AND asset_id <> $3::uuid AND variant_id IS NOT DISTINCT FROM $4::uuid`,
          [t, productId, aid, variantId],
        ),
      )
    }
    if (cur) {
      await guard(() =>
        tx.query(
          `UPDATE product_asset SET role = $4::text, variant_id = $5::uuid, confirmed_by = $6::uuid, confirmed_at = now(), match_method = 'MANUAL'
            WHERE tenant_id = $1::uuid AND product_id = $2::uuid AND asset_id = $3::uuid`,
          [t, productId, aid, role, variantId, session.userId],
        ),
      )
    } else {
      await guard(() =>
        tx.query(
          `INSERT INTO product_asset (tenant_id, product_id, asset_id, role, variant_id, sort_order, match_method, confirmed_by, confirmed_at)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::uuid,
                   (SELECT coalesce(max(sort_order), 0) + 1 FROM product_asset WHERE tenant_id = $1::uuid AND product_id = $2::uuid),
                   'MANUAL', $6::uuid, now())`,
          [t, productId, aid, role, variantId, session.userId],
        ),
      )
    }
    await audit(tx, session, 'asset.attach', aid, { productId, role, variantId })
  })
}

export async function detachFromProduct(db: Db, session: AdminSessionLike, assetId: string, productId: string): Promise<void> {
  const aid = assertUuid(assetId, 'assetId')
  const pid = assertUuid(productId, 'productId')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const r = await guard(() =>
      tx.query<{ role: string }>(`DELETE FROM product_asset WHERE tenant_id = $1::uuid AND product_id = $2::uuid AND asset_id = $3::uuid RETURNING role`, [
        session.tenantId,
        pid,
        aid,
      ]),
    )
    if (r.rowCount === 0) throw new AppError('not_found', 'asset is not attached to this product')
    await audit(tx, session, 'asset.detach', aid, { productId: pid, role: r.rows[0]?.role })
  })
}

// ---------------------------------------------------------------- 9. 字幕确认

export async function confirmSubtitle(db: Db, session: AdminSessionLike, renditionId: string): Promise<void> {
  const rid = assertUuid(renditionId, 'renditionId')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const r = await tx.query<{ asset_id: string; purpose: string; confirmed_at: Date | null }>(
      `SELECT asset_id, purpose, confirmed_at FROM asset_rendition WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
      [session.tenantId, rid],
    )
    const row = r.rows[0]
    if (!row) throw new AppError('not_found', 'rendition not found')
    if (row.purpose !== 'SUBTITLE') throw new AppError('invalid_input', 'only subtitles need confirmation')
    if (row.confirmed_at !== null) throw new AppError('invalid_transition', 'subtitle already confirmed')
    await guard(() =>
      tx.query(`UPDATE asset_rendition SET confirmed_by = $3::uuid, confirmed_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        session.tenantId,
        rid,
        session.userId,
      ]),
    )
    await audit(tx, session, 'asset.subtitle_confirm', row.asset_id, { renditionId: rid })
  })
}

// ---------------------------------------------------------------- 10. 删除

export async function deleteAsset(db: Db, session: AdminSessionLike, id: string): Promise<void> {
  const assetId = assertUuid(id)
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const a = await lockAsset(tx, session.tenantId, assetId)
    const u = await tx.query<{ n: number }>(`SELECT ${USAGE} AS n FROM asset a WHERE a.tenant_id = $1::uuid AND a.id = $2::uuid`, [session.tenantId, assetId])
    if (num(u.rows[0]?.n ?? 0) > 0) throw new AppError('precondition_failed', 'asset is in use')
    try {
      await tx.query(`SAVEPOINT asset_delete`)
      await tx.query(`DELETE FROM asset WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, assetId])
      await tx.query(`RELEASE SAVEPOINT asset_delete`)
    } catch (e) {
      if ((e as { code?: unknown })?.code === '23503') {
        await tx.query(`ROLLBACK TO SAVEPOINT asset_delete`)
        throw new AppError('precondition_failed', 'asset is referenced elsewhere')
      }
      mapDbError(e)
    }
    await audit(tx, session, 'asset.delete', assetId, { fileName: a.file_name, sha256: String(a.sha256).trim() })
  })
}

// ---------------------------------------------------------------- 11. 统计

export interface AssetStats {
  total: number
  storageBytes: number
  byKind: { IMAGE: number; VIDEO: number; DOCUMENT: number }
  aiCount: number
  unusedCount: number
  rightsPending: number
  publicMissingAlt: number
  duplicateGroups: number
}

export async function assetStats(db: Db, session: AdminSessionLike): Promise<AssetStats> {
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const t = session.tenantId
    const r = await tx.query<Row>(
      `SELECT count(*) AS total,
              coalesce(sum(a.size_bytes), 0) AS asset_bytes,
              count(*) FILTER (WHERE a.kind = 'IMAGE') AS image,
              count(*) FILTER (WHERE a.kind = 'VIDEO') AS video,
              count(*) FILTER (WHERE a.kind = 'DOCUMENT') AS document,
              count(*) FILTER (WHERE ${GROUP_SQL.ai}) AS ai,
              count(*) FILTER (WHERE ${GROUP_SQL.unused}) AS unused,
              count(*) FILTER (WHERE ${RIGHTS_PENDING}) AS rights,
              count(*) FILTER (WHERE a.kind = 'IMAGE' AND NOT (a.alt_text ? 'en') AND ${GROUP_SQL.product}) AS missing_alt,
              (SELECT coalesce(sum(size_bytes), 0) FROM asset_rendition WHERE tenant_id = $1::uuid) AS rendition_bytes,
              (SELECT count(*) FROM (SELECT 1 FROM asset WHERE tenant_id = $1::uuid GROUP BY sha256 HAVING count(*) > 1) d) AS dup
         FROM asset a WHERE a.tenant_id = $1::uuid`,
      [t],
    )
    const x = r.rows[0] ?? {}
    return {
      total: num(x.total ?? 0),
      storageBytes: num(x.asset_bytes ?? 0) + num(x.rendition_bytes ?? 0),
      byKind: { IMAGE: num(x.image ?? 0), VIDEO: num(x.video ?? 0), DOCUMENT: num(x.document ?? 0) },
      aiCount: num(x.ai ?? 0),
      unusedCount: num(x.unused ?? 0),
      rightsPending: num(x.rights ?? 0),
      publicMissingAlt: num(x.missing_alt ?? 0),
      duplicateGroups: num(x.dup ?? 0),
    }
  })
}

// ---------------------------------------------------------------- 12. 页面用

export async function assetCapabilities(db: Db, session: AdminSessionLike): Promise<{ canWrite: boolean }> {
  return asMember(db, session, async (tx) => {
    const s = await scopeOf(tx, session, 'read')
    return { canWrite: s.write }
  })
}

export async function listAssetProducts(
  db: Db,
  session: AdminSessionLike,
): Promise<{ id: string; name: string; variants: { id: string; modelNo: string }[] }[]> {
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const r = await tx.query<Row>(
      `SELECT p.id, p.name_zh || coalesce(' · ' || p.model_no, '') AS name,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id', v.id, 'modelNo', v.model_no) ORDER BY v.sort_order, v.model_no)
                          FROM product_variant v WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id), '[]'::jsonb) AS variants
         FROM product p WHERE p.tenant_id = $1::uuid ORDER BY p.sort_order, p.name_zh, p.id LIMIT 200`,
      [session.tenantId],
    )
    return r.rows.map((x) => ({ id: x.id as string, name: x.name as string, variants: (x.variants as { id: string; modelNo: string }[]) ?? [] }))
  })
}
