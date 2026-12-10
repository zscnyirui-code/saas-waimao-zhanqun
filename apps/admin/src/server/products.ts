// ADM-PROD 产品信息的服务端仓库（规格 docs/engineering/adm-prod-spec.md 第 A 节）。
// 所有读写经 asMember（db.asTenant，非成员转 forbidden）；租户号、用户号只取会话；SQL 一律参数化。
// 规格参数都是事实（B4-02），这里只读；成本价、底价是内部数据，只给有写权限的人看（B4-05“永不公开”）。
import { randomBytes } from 'node:crypto'
import { AppError, can, type Member } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AttributeDef, createDefaultIndustryRegistry, resolveAttributesForCategory } from '@platform/industry-packs'
import { type AdminSessionLike, asMember, assertUuid, type CurrentMember, canWrite, loadMember, requireAccess } from './member'

export const PRODUCT_STATUSES = ['DRAFT', 'ACTIVE', 'DISCONTINUED'] as const
export type ProductStatus = (typeof PRODUCT_STATUSES)[number]
export const PRICE_KINDS = ['TIER', 'RANGE', 'COST', 'FLOOR'] as const
export type PriceKind = (typeof PRICE_KINDS)[number]
export const SITE_LOCALES = ['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko'] as const
export const ACTIVATE_THRESHOLD = 80

const SLUG_RE = /^[a-z0-9-]+$/
const KEY_RE = /^[a-z][a-z0-9_]{1,63}$/
const CURRENCY_RE = /^[A-Z]{3}$/
// 成本价、底价：内部数据，版本说明里也不写类型和币种（安全预审 F1）
const INTERNAL: readonly string[] = ['COST', 'FLOOR']

interface Scope {
  member: CurrentMember
  write: boolean
}

async function scopeOf(tx: Tx, session: AdminSessionLike, mode: 'read' | 'write'): Promise<Scope> {
  const member = await loadMember(tx, session)
  requireAccess(member, 'product.manage', mode)
  return { member, write: canWrite(member, 'product.manage') }
}

const num = (v: unknown): number => Number(v)
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v))
const dateOnly = (v: Date | string | null): string | null => {
  if (v === null) return null
  if (typeof v === 'string') return v.slice(0, 10)
  return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`
}

// ---------------------------------------------------------------- 输入规整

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

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new AppError('invalid_input', `unknown ${what}`)
  return v as T
}

function money(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new AppError('invalid_input', `${what} must be a non-negative integer`)
  return v
}

function textList(v: unknown, what: string): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new AppError('invalid_input', `${what} must be an array`)
  const out: string[] = []
  for (const x of v) {
    out.push(text(x, what, 1, 200))
  }
  if (out.length > 10) throw new AppError('invalid_input', `at most 10 ${what}`)
  return out
}

function optionValuesOf(v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw new AppError('invalid_input', 'optionValues must be an object')
  const out: Record<string, string> = {}
  const entries = Object.entries(v as Record<string, unknown>)
  if (entries.length > 10) throw new AppError('invalid_input', 'at most 10 option keys')
  for (const [k, val] of entries) {
    if (!KEY_RE.test(k)) throw new AppError('invalid_input', `option key ${k} is not valid`)
    out[k] = text(val, `option ${k}`, 1, 100)
  }
  return out
}

function slugBase(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

function explicitSlug(v: unknown): string {
  const s = text(v, 'slug', 1, 100)
  if (!SLUG_RE.test(s)) throw new AppError('invalid_input', 'slug must be lower-case letters, digits and -')
  return s
}

/** 生成不重复的 slug：base、base-2、base-3…… */
async function uniqueSlug(tx: Tx, table: 'product' | 'product_category', tenantId: string, base: string): Promise<string> {
  const root = base || `p-${randomBytes(4).toString('hex')}`
  const r = await tx.query<{ slug: string }>(`SELECT slug FROM ${table} WHERE tenant_id = $1::uuid AND (slug = $2::text OR slug LIKE $3::text)`, [
    tenantId,
    root,
    `${root}-%`,
  ])
  const taken = new Set(r.rows.map((x) => x.slug))
  if (!taken.has(root)) return root
  for (let i = 2; i < 10_000; i++) if (!taken.has(`${root}-${i}`)) return `${root}-${i}`
  return `${root}-${randomBytes(3).toString('hex')}`
}

function mapDbError(e: unknown): never {
  if (e instanceof AppError) throw e
  const code = (e as { code?: unknown })?.code
  const msg = e instanceof Error ? e.message : String(e)
  if (code === '42501') throw new AppError('forbidden', msg)
  if (code === '23505' || /duplicate key|unique constraint/i.test(msg)) throw new AppError('conflict', msg)
  if (code === '23503' || code === '23514' || code === '22P02' || code === '23502') throw new AppError('invalid_input', msg)
  throw e
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    mapDbError(e)
  }
}

async function visibleProduct(tx: Tx, tenantId: string, id: string): Promise<{ id: string; status: ProductStatus; name_zh: string; model_no: string | null }> {
  const r = await tx.query<{ id: string; status: ProductStatus; name_zh: string; model_no: string | null }>(
    `SELECT id, status, name_zh, model_no FROM product WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
    [tenantId, id],
  )
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'product not found')
  return row
}

async function checkCategory(tx: Tx, tenantId: string, categoryId: string | null): Promise<void> {
  if (!categoryId) return
  const r = await tx.query(`SELECT 1 FROM product_category WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, categoryId])
  if (!r.rows[0]) throw new AppError('invalid_input', 'category not found')
}

// ---------------------------------------------------------------- 版本快照

async function snapshotOf(tx: Tx, tenantId: string, productId: string): Promise<Record<string, unknown>> {
  const p = await tx.query<Record<string, unknown>>(
    `SELECT name_zh, model_no, sku, slug, status, price_display, category_id FROM product WHERE tenant_id = $1::uuid AND id = $2::uuid`,
    [tenantId, productId],
  )
  const v = await tx.query<Record<string, unknown>>(
    `SELECT id, model_no, sku, option_values, sort_order FROM product_variant WHERE tenant_id = $1::uuid AND product_id = $2::uuid ORDER BY sort_order, model_no, id`,
    [tenantId, productId],
  )
  const pr = await tx.query<Record<string, unknown>>(
    `SELECT id, variant_id, kind, currency, min_qty, price_minor, price_max_minor, fact_id FROM price_tier WHERE tenant_id = $1::uuid AND product_id = $2::uuid ORDER BY kind, currency, min_qty NULLS FIRST, id`,
    [tenantId, productId],
  )
  const c = await tx.query<Record<string, unknown>>(
    `SELECT locale, title, description, selling_points, applications FROM product_copy WHERE tenant_id = $1::uuid AND product_id = $2::uuid ORDER BY locale`,
    [tenantId, productId],
  )
  const row = p.rows[0] ?? {}
  return {
    product: {
      nameZh: row.name_zh,
      modelNo: row.model_no,
      sku: row.sku,
      slug: row.slug,
      status: row.status,
      priceDisplay: row.price_display,
      categoryId: row.category_id,
    },
    variants: v.rows.map((x) => ({ id: x.id, modelNo: x.model_no, sku: x.sku, optionValues: x.option_values, sortOrder: num(x.sort_order) })),
    prices: pr.rows.map((x) => ({
      id: x.id,
      variantId: x.variant_id,
      kind: x.kind,
      currency: x.currency,
      minQty: numOrNull(x.min_qty),
      priceMinor: num(x.price_minor),
      priceMaxMinor: numOrNull(x.price_max_minor),
      factId: x.fact_id,
    })),
    copies: c.rows.map((x) => ({
      locale: x.locale,
      title: x.title,
      description: x.description,
      sellingPoints: x.selling_points ?? [],
      applications: x.applications ?? [],
    })),
  }
}

async function writeRevision(tx: Tx, session: AdminSessionLike, productId: string, note: string): Promise<void> {
  const snap = await snapshotOf(tx, session.tenantId, productId)
  await tx.query(
    `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id, change_note)
     VALUES ($1::uuid, $2::uuid, (SELECT coalesce(max(revision), 0) + 1 FROM product_revision WHERE tenant_id = $1::uuid AND product_id = $2::uuid),
             $3::jsonb, 'USER', $4::uuid, $5::text)`,
    [session.tenantId, productId, JSON.stringify(snap), session.userId, note],
  )
}

// ---------------------------------------------------------------- 完整度

const registry = createDefaultIndustryRegistry()

/** 行业包里这个分类的必填属性键；分类没对应品类时取通用层与品类族层；行业包不在注册表里时为空 */
function requiredAttributes(packCode: string | null, subcategory: string | null): string[] {
  if (!packCode) return []
  const pack = registry.get(packCode)
  if (!pack) return []
  let attrs: readonly AttributeDef[]
  if (subcategory && pack.subcategories.some((s) => s.code === subcategory)) {
    attrs = resolveAttributesForCategory(registry, packCode, subcategory)
  } else {
    attrs = [...registry.globalAttributes(), ...pack.attributes.filter((a) => a.layer === 'FAMILY')]
  }
  return [...new Set(attrs.filter((a) => a.required).map((a) => a.key))]
}

export interface Completeness {
  score: number
  items: { key: string; ok: boolean }[]
}

async function completenessOf(tx: Tx, tenantId: string, productIds: string[]): Promise<Map<string, Completeness>> {
  const out = new Map<string, Completeness>()
  if (productIds.length === 0) return out
  const t = await tx.query<{ industry_pack: string | null }>(`SELECT industry_pack FROM tenant WHERE id = $1::uuid`, [tenantId])
  const pack = t.rows[0]?.industry_pack ?? null
  const r = await tx.query<{
    id: string
    name_zh: string
    model_no: string | null
    category_id: string | null
    pack_category_code: string | null
    price_display: string
    has_main: boolean
    has_en: boolean
    has_price: boolean
    confirmed: string[] | null
  }>(
    `SELECT p.id, p.name_zh, p.model_no, p.category_id, c.pack_category_code, p.price_display,
            EXISTS (SELECT 1 FROM product_asset a WHERE a.tenant_id = p.tenant_id AND a.product_id = p.id AND a.role = 'MAIN') AS has_main,
            EXISTS (SELECT 1 FROM product_copy pc WHERE pc.tenant_id = p.tenant_id AND pc.product_id = p.id AND pc.locale = 'en') AS has_en,
            EXISTS (SELECT 1 FROM price_tier t WHERE t.tenant_id = p.tenant_id AND t.product_id = p.id AND t.kind IN ('TIER','RANGE')) AS has_price,
            (SELECT array_agg(DISTINCT f.attribute_key) FROM fact f
              WHERE f.tenant_id = p.tenant_id AND f.subject_type = 'PRODUCT' AND f.subject_id = p.id AND f.status = 'CONFIRMED'
                AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)) AS confirmed
       FROM product p LEFT JOIN product_category c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
      WHERE p.tenant_id = $1::uuid AND p.id = ANY($2::uuid[])`,
    [tenantId, productIds],
  )
  for (const row of r.rows) {
    const confirmed = new Set(row.confirmed ?? [])
    const items = [
      { key: 'basic', ok: Boolean(row.name_zh?.trim()) && Boolean(row.model_no?.trim()) },
      { key: 'category', ok: row.category_id !== null },
      { key: 'main_image', ok: row.has_main },
      { key: 'copy_en', ok: row.has_en },
      { key: 'price_or_inquiry', ok: row.has_price || row.price_display === 'INQUIRY' },
      ...requiredAttributes(pack, row.pack_category_code).map((k) => ({ key: `attr:${k}`, ok: confirmed.has(k) })),
    ]
    const passed = items.filter((i) => i.ok).length
    out.set(row.id, { score: Math.round((passed / items.length) * 100), items })
  }
  return out
}

// ---------------------------------------------------------------- 1. 列表

export interface ProductFilter {
  status?: string
  categoryId?: string
  q?: string
  page?: number
  pageSize?: number
}

export interface ProductListItem {
  id: string
  nameZh: string
  modelNo: string | null
  sku: string | null
  status: ProductStatus
  category: { id: string; nameZh: string; path: string } | null
  variantCount: number
  price: { currency: string; minMinor: number; maxMinor: number } | null
  completeness: number
  updatedAt: Date
}

const CATEGORY_PATHS = `
  WITH RECURSIVE cat(id, path) AS (
    SELECT id, name_zh::text FROM product_category WHERE tenant_id = $1::uuid AND parent_id IS NULL
    UNION ALL
    SELECT c.id, cat.path || ' / ' || c.name_zh FROM product_category c JOIN cat ON c.parent_id = cat.id WHERE c.tenant_id = $1::uuid
  )`

export async function listProducts(
  db: Db,
  session: AdminSessionLike,
  filter: ProductFilter = {},
): Promise<{ items: ProductListItem[]; total: number; page: number; pageSize: number; counts: Record<ProductStatus | 'all', number> }> {
  const status = filter.status === undefined || filter.status === '' ? null : oneOf(filter.status, PRODUCT_STATUSES, 'status')
  const categoryId = filter.categoryId === undefined || filter.categoryId === '' ? null : assertUuid(filter.categoryId, 'categoryId')
  if (filter.q !== undefined && typeof filter.q !== 'string') throw new AppError('invalid_input', 'q must be a string')
  const q = (filter.q ?? '').trim()
  if (q.length > 100) throw new AppError('invalid_input', 'query too long')
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 20
  if (!Number.isInteger(page) || page < 1) throw new AppError('invalid_input', 'page must be >= 1')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new AppError('invalid_input', 'pageSize must be 1..100')
  if ((page - 1) * pageSize > 2_147_483_647) throw new AppError('invalid_input', 'page is too large')

  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const params: unknown[] = [session.tenantId]
    const add = (v: unknown, type: string) => {
      params.push(v)
      return `$${params.length}::${type}`
    }
    const conds = ['p.tenant_id = $1::uuid']
    if (categoryId) {
      const c = add(categoryId, 'uuid')
      conds.push(`p.category_id IN (WITH RECURSIVE sub(id) AS (SELECT id FROM product_category WHERE tenant_id = $1::uuid AND id = ${c}
        UNION ALL SELECT pc.id FROM product_category pc JOIN sub ON pc.parent_id = sub.id WHERE pc.tenant_id = $1::uuid) SELECT id FROM sub)`)
    }
    if (q) {
      const like = add(`%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`, 'text')
      conds.push(`(p.name_zh ILIKE ${like} OR p.model_no ILIKE ${like} OR p.sku ILIKE ${like})`)
    }
    const baseWhere = conds.join(' AND ')
    const counted = await tx.query<{ status: ProductStatus; n: string | number }>(
      `SELECT p.status, count(*) AS n FROM product p WHERE ${baseWhere} GROUP BY p.status`,
      params,
    )
    const counts = { all: 0, DRAFT: 0, ACTIVE: 0, DISCONTINUED: 0 } as Record<ProductStatus | 'all', number>
    for (const r of counted.rows) {
      counts[r.status] = num(r.n)
      counts.all += num(r.n)
    }
    const where = status ? `${baseWhere} AND p.status = ${add(status, 'text')}` : baseWhere
    const total = status ? counts[status] : counts.all
    const limit = add(pageSize, 'int')
    const offset = add((page - 1) * pageSize, 'int')
    const rows = await tx.query<{
      id: string
      name_zh: string
      model_no: string | null
      sku: string | null
      status: ProductStatus
      category_id: string | null
      category_name: string | null
      category_path: string | null
      variant_count: string | number
      updated_at: Date | string
    }>(
      `${CATEGORY_PATHS}
       SELECT p.id, p.name_zh, p.model_no, p.sku, p.status, p.category_id, c.name_zh AS category_name, cat.path AS category_path,
              (SELECT count(*) FROM product_variant v WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id) AS variant_count, p.updated_at
         FROM product p
         LEFT JOIN product_category c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
         LEFT JOIN cat ON cat.id = p.category_id
        WHERE ${where}
        ORDER BY p.sort_order, p.updated_at DESC, p.id DESC LIMIT ${limit} OFFSET ${offset}`,
      params,
    )
    const ids = rows.rows.map((r) => r.id)
    const comp = await completenessOf(tx, session.tenantId, ids)
    const prices = new Map<string, { currency: string; minMinor: number; maxMinor: number }>()
    if (ids.length) {
      // 只汇总可公开的两类（阶梯价、区间），成本与底价不进任何汇总
      const pr = await tx.query<{ product_id: string; currency: string; mn: string | number; mx: string | number }>(
        `SELECT DISTINCT ON (product_id) product_id, currency, min(price_minor) AS mn, max(coalesce(price_max_minor, price_minor)) AS mx
           FROM price_tier WHERE tenant_id = $1::uuid AND product_id = ANY($2::uuid[]) AND kind IN ('TIER','RANGE')
          GROUP BY product_id, currency ORDER BY product_id, currency`,
        [session.tenantId, ids],
      )
      for (const r of pr.rows) prices.set(r.product_id, { currency: r.currency, minMinor: num(r.mn), maxMinor: num(r.mx) })
    }
    return {
      items: rows.rows.map((r) => ({
        id: r.id,
        nameZh: r.name_zh,
        modelNo: r.model_no,
        sku: r.sku,
        status: r.status,
        category: r.category_id ? { id: r.category_id, nameZh: r.category_name ?? '', path: r.category_path ?? r.category_name ?? '' } : null,
        variantCount: num(r.variant_count),
        price: prices.get(r.id) ?? null,
        completeness: comp.get(r.id)?.score ?? 0,
        updatedAt: toDate(r.updated_at),
      })),
      total,
      page,
      pageSize,
      counts,
    }
  })
}

// ---------------------------------------------------------------- 2. 详情

/** 产品读取不授予事实台账读取；当前没有单独授权给产品详情展示的事实绑定。 */
export function productFactLedgerProjection(member: Member) {
  const canReadFactLedger = can(member, 'fact.manage', 'read')
  return {
    canReadFactLedger,
    async factsForProduct<T>(readFacts: () => Promise<T[]>): Promise<T[]> {
      return canReadFactLedger ? readFacts() : []
    },
  }
}

export interface ProductDetail {
  id: string
  nameZh: string
  modelNo: string | null
  sku: string | null
  slug: string
  status: ProductStatus
  priceDisplay: 'AUTO' | 'INQUIRY'
  category: { id: string; nameZh: string; path: string } | null
  createdAt: Date
  updatedAt: Date
  variants: { id: string; modelNo: string; sku: string | null; optionValues: Record<string, string>; sortOrder: number }[]
  prices: {
    id: string
    variantId: string | null
    kind: PriceKind
    currency: string
    minQty: number | null
    priceMinor: number
    priceMaxMinor: number | null
    public: boolean
  }[]
  copies: { locale: string; title: string; description: string | null; sellingPoints: string[]; applications: string[]; authorType: string; updatedAt: Date }[]
  canReadFactLedger: boolean
  facts: { id: string; attributeKey: string; value: unknown; unit: string | null; status: string; validUntil: string | null }[]
  completeness: Completeness
  revisions: { revision: number; authorType: string; authorId: string | null; changeNote: string | null; createdAt: Date; snapshot?: unknown }[]
  assetCounts: Record<string, number>
  usage: { quoteLines: number }
  caps: { canWrite: boolean; canActivate: boolean; seesInternalPrices: boolean }
}

export async function getProduct(db: Db, session: AdminSessionLike, id: string): Promise<ProductDetail | null> {
  const productId = assertUuid(id, 'product id')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const t = session.tenantId
    const r = await tx.query<Record<string, unknown>>(
      `${CATEGORY_PATHS}
       SELECT p.*, c.name_zh AS category_name, cat.path AS category_path FROM product p
         LEFT JOIN product_category c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
         LEFT JOIN cat ON cat.id = p.category_id
        WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid`,
      [t, productId],
    )
    const p = r.rows[0]
    if (!p) return null
    const variants = await tx.query<Record<string, unknown>>(
      `SELECT id, model_no, sku, option_values, sort_order FROM product_variant WHERE tenant_id = $1::uuid AND product_id = $2::uuid ORDER BY sort_order, model_no, id`,
      [t, productId],
    )
    const prices = await tx.query<Record<string, unknown>>(
      `SELECT pt.id, pt.variant_id, pt.kind, pt.currency, pt.min_qty, pt.price_minor, pt.price_max_minor,
              (pt.fact_id IS NOT NULL AND EXISTS (SELECT 1 FROM fact f WHERE f.tenant_id = pt.tenant_id AND f.id = pt.fact_id AND f.status = 'CONFIRMED'
                 AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date))) AS is_public
         FROM price_tier pt WHERE pt.tenant_id = $1::uuid AND pt.product_id = $2::uuid AND ($3::boolean OR pt.kind IN ('TIER','RANGE'))
        ORDER BY array_position(ARRAY['TIER','RANGE','COST','FLOOR'], pt.kind), pt.currency, pt.min_qty NULLS FIRST, pt.id`,
      [t, productId, scope.write],
    )
    const copies = await tx.query<Record<string, unknown>>(
      `SELECT locale, title, description, selling_points, applications, author_type, updated_at FROM product_copy WHERE tenant_id = $1::uuid AND product_id = $2::uuid ORDER BY locale`,
      [t, productId],
    )
    const { canReadFactLedger, factsForProduct } = productFactLedgerProjection(scope.member)
    const facts = await factsForProduct(async () => {
      const result = await tx.query<Record<string, unknown>>(
        `SELECT id, attribute_key, value, unit, status, valid_until FROM fact
          WHERE tenant_id = $1::uuid AND subject_type = 'PRODUCT' AND subject_id = $2::uuid AND status IN ('DRAFT','CONFIRMED','EXPIRED')
          ORDER BY attribute_key, created_at, id`,
        [t, productId],
      )
      return result.rows
    })
    const revisions = await tx.query<Record<string, unknown>>(
      `SELECT revision, author_type, author_id, change_note, created_at, snapshot FROM product_revision WHERE tenant_id = $1::uuid AND product_id = $2::uuid ORDER BY revision DESC LIMIT 20`,
      [t, productId],
    )
    const assets = await tx.query<{ role: string; n: string | number }>(
      `SELECT role, count(*) AS n FROM product_asset WHERE tenant_id = $1::uuid AND product_id = $2::uuid GROUP BY role`,
      [t, productId],
    )
    const usage = await tx.query<{ n: string | number }>(`SELECT count(*) AS n FROM quote_line WHERE tenant_id = $1::uuid AND product_id = $2::uuid`, [
      t,
      productId,
    ])
    const comp = (await completenessOf(tx, t, [productId])).get(productId) ?? { score: 0, items: [] }
    return {
      id: productId,
      nameZh: p.name_zh as string,
      modelNo: (p.model_no as string | null) ?? null,
      sku: (p.sku as string | null) ?? null,
      slug: p.slug as string,
      status: p.status as ProductStatus,
      priceDisplay: p.price_display as 'AUTO' | 'INQUIRY',
      category: p.category_id
        ? { id: p.category_id as string, nameZh: (p.category_name as string) ?? '', path: (p.category_path as string) ?? (p.category_name as string) ?? '' }
        : null,
      createdAt: toDate(p.created_at as Date),
      updatedAt: toDate(p.updated_at as Date),
      variants: variants.rows.map((v) => ({
        id: v.id as string,
        modelNo: v.model_no as string,
        sku: (v.sku as string | null) ?? null,
        optionValues: (v.option_values as Record<string, string>) ?? {},
        sortOrder: num(v.sort_order),
      })),
      prices: prices.rows.map((x) => ({
        id: x.id as string,
        variantId: (x.variant_id as string | null) ?? null,
        kind: x.kind as PriceKind,
        currency: x.currency as string,
        minQty: numOrNull(x.min_qty),
        priceMinor: num(x.price_minor),
        priceMaxMinor: numOrNull(x.price_max_minor),
        public: x.is_public === true,
      })),
      copies: copies.rows.map((c) => ({
        locale: c.locale as string,
        title: c.title as string,
        description: (c.description as string | null) ?? null,
        sellingPoints: (c.selling_points as string[]) ?? [],
        applications: (c.applications as string[]) ?? [],
        authorType: c.author_type as string,
        updatedAt: toDate(c.updated_at as Date),
      })),
      canReadFactLedger,
      facts: facts.map((f) => ({
        id: f.id as string,
        attributeKey: f.attribute_key as string,
        value: f.value,
        unit: (f.unit as string | null) ?? null,
        status: f.status as string,
        validUntil: dateOnly((f.valid_until as Date | string | null) ?? null),
      })),
      completeness: comp,
      revisions: revisions.rows.map((v) => ({
        revision: num(v.revision),
        authorType: v.author_type as string,
        authorId: (v.author_id as string | null) ?? null,
        changeNote: (v.change_note as string | null) ?? null,
        createdAt: toDate(v.created_at as Date),
        ...(scope.write ? { snapshot: v.snapshot } : {}),
      })),
      assetCounts: Object.fromEntries(assets.rows.map((a) => [a.role, num(a.n)])),
      usage: { quoteLines: num(usage.rows[0]?.n ?? 0) },
      caps: { canWrite: scope.write, canActivate: comp.score >= ACTIVATE_THRESHOLD, seesInternalPrices: scope.write },
    }
  })
}

// ---------------------------------------------------------------- 3/4/5. 建、改、上下架

export async function createProduct(
  db: Db,
  session: AdminSessionLike,
  input: { nameZh: string; modelNo?: string | null; sku?: string | null; slug?: string | null; categoryId?: string | null },
): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const nameZh = text(input.nameZh, 'nameZh', 1, 200)
  const modelNo = optText(input.modelNo, 'modelNo', 100)
  const sku = optText(input.sku, 'sku', 100)
  const slug = input.slug === undefined || input.slug === null ? null : explicitSlug(input.slug)
  const categoryId = input.categoryId ? assertUuid(input.categoryId, 'categoryId') : null
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    await checkCategory(tx, session.tenantId, categoryId)
    const finalSlug = slug ?? (await uniqueSlug(tx, 'product', session.tenantId, slugBase(modelNo ?? '') || slugBase(nameZh)))
    const id = await guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO product (tenant_id, name_zh, model_no, sku, slug, category_id, status) VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::uuid, 'DRAFT') RETURNING id`,
        [session.tenantId, nameZh, modelNo, sku, finalSlug, categoryId],
      )
      return r.rows[0]?.id as string
    })
    await writeRevision(tx, session, id, 'created')
    return id
  })
}

export async function updateProduct(
  db: Db,
  session: AdminSessionLike,
  id: string,
  patch: { nameZh?: string; modelNo?: string | null; sku?: string | null; slug?: string; categoryId?: string | null; priceDisplay?: string },
): Promise<void> {
  const productId = assertUuid(id, 'product id')
  if (!patch || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  const has = (k: string) => Object.hasOwn(patch, k) && (patch as Record<string, unknown>)[k] !== undefined
  const vals: Record<string, unknown> = {}
  if (has('nameZh')) vals.name_zh = text(patch.nameZh, 'nameZh', 1, 200)
  if (has('modelNo')) vals.model_no = optText(patch.modelNo, 'modelNo', 100)
  if (has('sku')) vals.sku = optText(patch.sku, 'sku', 100)
  if (has('slug')) {
    if (patch.slug === null) throw new AppError('invalid_input', 'slug cannot be cleared')
    vals.slug = explicitSlug(patch.slug)
  }
  if (has('categoryId')) vals.category_id = patch.categoryId ? assertUuid(patch.categoryId, 'categoryId') : null
  if (has('priceDisplay')) vals.price_display = oneOf(patch.priceDisplay, ['AUTO', 'INQUIRY'] as const, 'priceDisplay')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    await visibleProduct(tx, session.tenantId, productId)
    if ('category_id' in vals) await checkCategory(tx, session.tenantId, vals.category_id as string | null)
    const cur = await tx.query<Record<string, unknown>>(
      `SELECT name_zh, model_no, sku, slug, category_id, price_display FROM product WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, productId],
    )
    const row = cur.rows[0] ?? {}
    const changed = Object.keys(vals).filter((k) => (row[k] ?? null) !== (vals[k] ?? null))
    if (changed.length === 0) return
    const params: unknown[] = []
    const sets = changed.map((k) => {
      params.push(vals[k])
      return `${k} = $${params.length}::${k === 'category_id' ? 'uuid' : 'text'}`
    })
    params.push(session.tenantId, productId)
    await guard(() => tx.query(`UPDATE product SET ${sets.join(', ')} WHERE tenant_id = $${params.length - 1}::uuid AND id = $${params.length}::uuid`, params))
    await writeRevision(tx, session, productId, `updated: ${changed.join(', ')}`)
  })
}

export async function setProductStatus(db: Db, session: AdminSessionLike, id: string, status: string): Promise<void> {
  const productId = assertUuid(id, 'product id')
  const next = oneOf(status, PRODUCT_STATUSES, 'status')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const p = await visibleProduct(tx, session.tenantId, productId)
    if (p.status === next) throw new AppError('invalid_transition', `product is already ${next}`)
    if (next === 'ACTIVE') {
      const c = (await completenessOf(tx, session.tenantId, [productId])).get(productId)
      if (!c || c.score < ACTIVATE_THRESHOLD) throw new AppError('precondition_failed', `completeness ${c?.score ?? 0} is below ${ACTIVATE_THRESHOLD}`)
    }
    await guard(() => tx.query(`UPDATE product SET status = $3::text WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, productId, next]))
    await writeRevision(tx, session, productId, `status: ${p.status} → ${next}`)
  })
}

// ---------------------------------------------------------------- 6. 变体

async function variantOf(tx: Tx, tenantId: string, variantId: string): Promise<{ product_id: string }> {
  const r = await tx.query<{ product_id: string }>(`SELECT product_id FROM product_variant WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, variantId])
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'variant not found')
  return row
}

export async function addVariant(
  db: Db,
  session: AdminSessionLike,
  productId: string,
  input: { modelNo: string; sku?: string | null; optionValues?: Record<string, string> | null },
): Promise<string> {
  const pid = assertUuid(productId, 'product id')
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const modelNo = text(input.modelNo, 'modelNo', 1, 100)
  const sku = optText(input.sku, 'sku', 100)
  const options = optionValuesOf(input.optionValues)
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    await visibleProduct(tx, session.tenantId, pid)
    const id = await guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO product_variant (tenant_id, product_id, model_no, sku, option_values, sort_order)
         VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb, (SELECT coalesce(max(sort_order), -1) + 1 FROM product_variant WHERE tenant_id = $1::uuid AND product_id = $2::uuid))
         RETURNING id`,
        [session.tenantId, pid, modelNo, sku, JSON.stringify(options)],
      )
      return r.rows[0]?.id as string
    })
    await writeRevision(tx, session, pid, `variant added: ${modelNo}`)
    return id
  })
}

export async function updateVariant(
  db: Db,
  session: AdminSessionLike,
  variantId: string,
  patch: { modelNo?: string; sku?: string | null; optionValues?: Record<string, string> | null },
): Promise<void> {
  const vid = assertUuid(variantId, 'variant id')
  if (!patch || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  const vals: Record<string, unknown> = {}
  if (patch.modelNo !== undefined) vals.model_no = text(patch.modelNo, 'modelNo', 1, 100)
  if (patch.sku !== undefined) vals.sku = optText(patch.sku, 'sku', 100)
  if (patch.optionValues !== undefined) vals.option_values = JSON.stringify(optionValuesOf(patch.optionValues))
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const v = await variantOf(tx, session.tenantId, vid)
    await visibleProduct(tx, session.tenantId, v.product_id)
    const keys = Object.keys(vals)
    if (keys.length === 0) return
    const params: unknown[] = []
    const sets = keys.map((k) => {
      params.push(vals[k])
      return `${k} = $${params.length}::${k === 'option_values' ? 'jsonb' : 'text'}`
    })
    params.push(session.tenantId, vid)
    await guard(() =>
      tx.query(`UPDATE product_variant SET ${sets.join(', ')} WHERE tenant_id = $${params.length - 1}::uuid AND id = $${params.length}::uuid`, params),
    )
    await writeRevision(tx, session, v.product_id, 'variant updated')
  })
}

export async function removeVariant(db: Db, session: AdminSessionLike, variantId: string): Promise<void> {
  const vid = assertUuid(variantId, 'variant id')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const v = await variantOf(tx, session.tenantId, vid)
    await visibleProduct(tx, session.tenantId, v.product_id)
    await guard(() => tx.query(`DELETE FROM product_variant WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, vid]))
    await writeRevision(tx, session, v.product_id, 'variant removed')
  })
}

// ---------------------------------------------------------------- 7. 价格

export async function addPrice(
  db: Db,
  session: AdminSessionLike,
  productId: string,
  input: { kind: string; currency: string; priceMinor: number; minQty?: number | null; priceMaxMinor?: number | null; variantId?: string | null },
): Promise<string> {
  const pid = assertUuid(productId, 'product id')
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const kind = oneOf(input.kind, PRICE_KINDS, 'price kind')
  if (typeof input.currency !== 'string' || !CURRENCY_RE.test(input.currency)) throw new AppError('invalid_input', 'currency must be three upper-case letters')
  const priceMinor = money(input.priceMinor, 'priceMinor')
  const minQty = input.minQty === undefined || input.minQty === null ? null : input.minQty
  const maxMinor = input.priceMaxMinor === undefined || input.priceMaxMinor === null ? null : money(input.priceMaxMinor, 'priceMaxMinor')
  if (kind === 'TIER') {
    if (typeof minQty !== 'number' || !Number.isSafeInteger(minQty) || minQty < 1) throw new AppError('invalid_input', 'a tier price needs minQty >= 1')
  } else if (minQty !== null) throw new AppError('invalid_input', 'only a tier price has minQty')
  if (kind === 'RANGE') {
    if (maxMinor === null || maxMinor < priceMinor) throw new AppError('invalid_input', 'a range needs priceMaxMinor >= priceMinor')
  } else if (maxMinor !== null) throw new AppError('invalid_input', 'only a range has priceMaxMinor')
  const variantId = input.variantId ? assertUuid(input.variantId, 'variantId') : null
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    await visibleProduct(tx, session.tenantId, pid)
    if (variantId) {
      const v = await tx.query(`SELECT 1 FROM product_variant WHERE tenant_id = $1::uuid AND product_id = $2::uuid AND id = $3::uuid`, [
        session.tenantId,
        pid,
        variantId,
      ])
      if (!v.rows[0]) throw new AppError('invalid_input', 'variant does not belong to this product')
    }
    const id = await guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO price_tier (tenant_id, product_id, variant_id, kind, currency, min_qty, price_minor, price_max_minor)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::bigint, $7::bigint, $8::bigint) RETURNING id`,
        [session.tenantId, pid, variantId, kind, input.currency, minQty, priceMinor, maxMinor],
      )
      return r.rows[0]?.id as string
    })
    await writeRevision(tx, session, pid, INTERNAL.includes(kind) ? 'internal price changed' : `price added: ${kind} ${input.currency}`)
    return id
  })
}

export async function removePrice(db: Db, session: AdminSessionLike, priceId: string): Promise<void> {
  const id = assertUuid(priceId, 'price id')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const r = await tx.query<{ product_id: string; kind: string }>(`SELECT product_id, kind FROM price_tier WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
      session.tenantId,
      id,
    ])
    const row = r.rows[0]
    if (!row) throw new AppError('not_found', 'price not found')
    await visibleProduct(tx, session.tenantId, row.product_id)
    await guard(() => tx.query(`DELETE FROM price_tier WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, id]))
    await writeRevision(tx, session, row.product_id, INTERNAL.includes(row.kind) ? 'internal price changed' : `price removed: ${row.kind}`)
  })
}

// ---------------------------------------------------------------- 8. 文案

export async function saveCopy(
  db: Db,
  session: AdminSessionLike,
  productId: string,
  locale: string,
  input: { title: string; description?: string | null; sellingPoints?: string[] | null; applications?: string[] | null },
): Promise<void> {
  const pid = assertUuid(productId, 'product id')
  const loc = oneOf(locale, SITE_LOCALES, 'locale')
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const title = text(input.title, 'title', 1, 200)
  const description = optText(input.description, 'description', 10000)
  const sellingPoints = textList(input.sellingPoints, 'sellingPoints')
  const applications = textList(input.applications, 'applications')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    await visibleProduct(tx, session.tenantId, pid)
    await guard(() =>
      tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text[], $7::text[], 'USER', $8::uuid)
         ON CONFLICT (tenant_id, product_id, locale) DO UPDATE SET title = EXCLUDED.title, description = EXCLUDED.description,
           selling_points = EXCLUDED.selling_points, applications = EXCLUDED.applications, author_type = 'USER', edited_by = EXCLUDED.edited_by`,
        [session.tenantId, pid, loc, title, description, sellingPoints, applications, session.userId],
      ),
    )
    await writeRevision(tx, session, pid, `copy saved: ${loc}`)
  })
}

// ---------------------------------------------------------------- 9. 分类

export interface CategoryView {
  id: string
  parentId: string | null
  nameZh: string
  slug: string
  depth: number
  path: string
  productCount: number
}

export async function listCategories(db: Db, session: AdminSessionLike): Promise<CategoryView[]> {
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const r = await tx.query<{
      id: string
      parent_id: string | null
      name_zh: string
      slug: string
      sort_order: number
      product_count: string | number
    }>(
      `SELECT c.id, c.parent_id, c.name_zh, c.slug, c.sort_order,
              (SELECT count(*) FROM product p WHERE p.tenant_id = c.tenant_id AND p.category_id = c.id) AS product_count
         FROM product_category c WHERE c.tenant_id = $1::uuid`,
      [session.tenantId],
    )
    const byParent = new Map<string | null, typeof r.rows>()
    for (const row of r.rows) {
      const k = row.parent_id
      byParent.set(k, [...(byParent.get(k) ?? []), row])
    }
    const out: CategoryView[] = []
    const walk = (parent: string | null, depth: number, prefix: string) => {
      const kids = (byParent.get(parent) ?? []).sort((a, b) => num(a.sort_order) - num(b.sort_order) || a.name_zh.localeCompare(b.name_zh, 'zh-CN'))
      for (const k of kids) {
        const path = prefix ? `${prefix} / ${k.name_zh}` : k.name_zh
        out.push({ id: k.id, parentId: k.parent_id, nameZh: k.name_zh, slug: k.slug, depth, path, productCount: num(k.product_count) })
        if (depth < 3) walk(k.id, depth + 1, path)
      }
    }
    walk(null, 1, '')
    return out
  })
}

export async function createCategory(
  db: Db,
  session: AdminSessionLike,
  input: { nameZh: string; slug?: string | null; parentId?: string | null },
): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const nameZh = text(input.nameZh, 'nameZh', 1, 100)
  const slug = input.slug === undefined || input.slug === null ? null : explicitSlug(input.slug)
  const parentId = input.parentId ? assertUuid(input.parentId, 'parentId') : null
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    await checkCategory(tx, session.tenantId, parentId)
    const finalSlug = slug ?? (await uniqueSlug(tx, 'product_category', session.tenantId, slugBase(nameZh) || `c-${randomBytes(4).toString('hex')}`))
    return guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO product_category (tenant_id, parent_id, name_zh, slug) VALUES ($1::uuid, $2::uuid, $3::text, $4::text) RETURNING id`,
        [session.tenantId, parentId, nameZh, finalSlug],
      )
      return r.rows[0]?.id as string
    })
  })
}

// ---------------------------------------------------------------- 10. 删除

export async function deleteProduct(db: Db, session: AdminSessionLike, id: string): Promise<void> {
  const productId = assertUuid(id, 'product id')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const p = await visibleProduct(tx, session.tenantId, productId)
    if (p.status === 'ACTIVE') throw new AppError('invalid_transition', 'take the product off sale before deleting it')
    await guard(() => tx.query(`DELETE FROM product WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, productId]))
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, 'product.delete', 'product', $3::uuid, $4::jsonb)`,
      [session.tenantId, session.userId, productId, JSON.stringify({ nameZh: p.name_zh, modelNo: p.model_no })],
    )
  })
}

/** 页面用：当前成员对产品的能力 */
export async function productCapabilities(db: Db, session: AdminSessionLike): Promise<{ canWrite: boolean }> {
  return asMember(db, session, async (tx) => {
    const member = await loadMember(tx, session)
    requireAccess(member, 'product.manage', 'read')
    return { canWrite: canWrite(member, 'product.manage') }
  })
}

/** 属性键的中文或英文名（行业包字典），找不到就原样返回 */
export function attributeLabel(key: string, locale: string, packCode = 'lighting'): string {
  const pack = registry.get(packCode)
  const all = [...registry.globalAttributes(), ...(pack?.attributes ?? [])]
  const a = all.find((x) => x.key === key)
  if (!a) return key
  const labels = a.labels as unknown as Record<string, string>
  return labels[locale] ?? labels.en ?? key
}
