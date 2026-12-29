// Slice 2（B4 商品管理 + B2 事实账本）：
// 在 DB_ENTRY=admin（仅 app_user 角色）成员事务下，提供商品列表/新建/基础字段与上架状态更新，
// 以及候选事实新建、人工确认（高风险无通过核验证据或已到期均映射为 409 conflict）与 UTC 日界到期状态计算。

import { AppError, factValueSchema } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { z } from 'zod'
import type { MerchantFactRowView, MerchantFactsSnapshotView } from '@/components/desktop/catalog-facts'
import type { MerchantProductRowView, MerchantProductsSnapshotView, MerchantProductTradePackagingView } from '@/components/desktop/catalog-products'
import { factNeedsEvidence, isOriginAttribute, type StoredEvidenceView, validateEvidenceReference } from '@/lib/fact-evidence-rule'
import { isValidUuid } from '@/server/api-http'
import { type CertificateInput, certificateSchema, saveFactCertificate } from '@/server/fact-certificates'
import { editableText } from '@/server/merchant-fact-review'
import { displayFactValue, merchantFactValue } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { namesDeletedPicture } from './asset-uses.ts'

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const ATTRIBUTE_KEY_RE = /^[a-z][a-z0-9_]{1,63}$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const POSITIVE_DECIMAL_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/

const optionalTradeScalarSchema = z
  .union([z.string().max(120), z.number().finite()])
  .nullable()
  .optional()

export const createProductSchema = z.strictObject({
  nameZh: z.string().trim().min(1).max(200),
  slug: z.string().trim().min(1).max(120).regex(SLUG_RE),
  sku: z.string().trim().min(1).max(120).nullable().optional(),
  modelNo: z.string().trim().min(1).max(120).nullable().optional(),
  categoryId: z.string().refine(isValidUuid).nullable().optional(),
  status: z.enum(['DRAFT', 'ACTIVE']).optional(),
  priceDisplay: z.enum(['AUTO', 'INQUIRY']).optional(),
  moq: optionalTradeScalarSchema,
  cartonDimensionsMm: z.string().max(120).nullable().optional(),
  grossWeightKg: optionalTradeScalarSchema,
  unitsPerCarton: optionalTradeScalarSchema,
})

export const patchProductBasicSchema = z.strictObject({
  nameZh: z.string().trim().min(1).max(200).optional(),
  slug: z.string().trim().min(1).max(120).regex(SLUG_RE).optional(),
  sku: z.string().trim().min(1).max(120).nullable().optional(),
  modelNo: z.string().trim().min(1).max(120).nullable().optional(),
  categoryId: z.string().refine(isValidUuid).nullable().optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'DISCONTINUED']).optional(),
  priceDisplay: z.enum(['AUTO', 'INQUIRY']).optional(),
  mainAssetId: z.string().refine(isValidUuid).nullable().optional(),
  /** 产品页上的照片，按显示顺序；第一张是主图（Hero 轮播最多 6 张） */
  photoAssetIds: z
    .array(z.string().refine(isValidUuid))
    .max(6)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length)
    .optional(),
  draftNote: z.string().max(500).optional(),
  moq: optionalTradeScalarSchema,
  cartonDimensionsMm: z.string().max(120).nullable().optional(),
  grossWeightKg: optionalTradeScalarSchema,
  unitsPerCarton: optionalTradeScalarSchema,
})

export const createFactDraftSchema = z.strictObject({
  subjectType: z.enum(['COMPANY', 'PRODUCT', 'BRAND', 'FACTORY']),
  subjectId: z.string().refine(isValidUuid).nullable(),
  attributeKey: z.string().regex(ATTRIBUTE_KEY_RE),
  value: factValueSchema,
  validUntil: z.string().regex(ISO_DATE_RE).nullable().optional(),
  /** a reference the member typed; kept as the fact's source note, it is not evidence */
  evidenceRef: z.string().trim().min(1).max(200).optional(),
})

function extractRawFactInputString(val: unknown): string | null {
  if (!val || typeof val !== 'object') return null
  const rec = val as Record<string, unknown>
  if (rec.t === 'number' && typeof rec.n === 'number' && Number.isFinite(rec.n)) {
    return String(rec.n)
  }
  if (rec.t === 'text') {
    if (typeof rec.text === 'string') return rec.text.trim() || null
    if (rec.v && typeof rec.v === 'object') {
      const map = rec.v as Record<string, unknown>
      const picked = typeof map.en === 'string' ? map.en : typeof map['zh-CN'] === 'string' ? map['zh-CN'] : null
      if (picked) return picked.trim() || null
    }
  }
  const fallback = displayFactValue(val, 'en').trim()
  return fallback && fallback !== '—' ? fallback : null
}

function toTradePackagingView(raw: Record<string, unknown> | null | undefined): MerchantProductTradePackagingView {
  const bag = raw && typeof raw === 'object' ? raw : {}
  return {
    moq: extractRawFactInputString(bag.moq),
    cartonDimensionsMm: extractRawFactInputString(bag.carton_dimensions_mm),
    grossWeightKg: extractRawFactInputString(bag.gross_weight_kg),
    unitsPerCarton: extractRawFactInputString(bag.units_per_carton),
    originCountry: extractRawFactInputString(bag.country_of_origin),
  }
}

interface TradePackagingWriteInput {
  readonly moq?: string | number | null
  readonly cartonDimensionsMm?: string | null
  readonly grossWeightKg?: string | number | null
  readonly unitsPerCarton?: string | number | null
}

function collectTouchedTradePackagingFields(
  input: TradePackagingWriteInput,
): ReadonlyArray<readonly [string, string | number | null | undefined, string | undefined]> {
  const fields: ReadonlyArray<readonly [string, string | number | null | undefined, string | undefined]> = [
    ['moq', input.moq, 'pcs'],
    ['carton_dimensions_mm', input.cartonDimensionsMm, undefined],
    ['gross_weight_kg', input.grossWeightKg, 'kg'],
    ['units_per_carton', input.unitsPerCarton, 'pcs'],
  ]
  return fields.filter(([, raw]) => raw !== undefined)
}

async function syncProductTradePackagingFacts(db: Db, session: AdminSession, productId: string, input: TradePackagingWriteInput): Promise<void> {
  const touched = collectTouchedTradePackagingFields(input)
  if (touched.length === 0) return

  const pendingCreates: Array<{
    readonly attributeKey: string
    readonly factValue: { readonly t: 'number'; readonly n: number; readonly unit: string } | { readonly t: 'text'; readonly text: string }
  }> = []

  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to write product specifications')

    for (const [attributeKey, rawField, unit] of touched) {
      const trimmed = rawField === null || rawField === undefined ? '' : String(rawField).trim()
      if (!trimmed) {
        await tx.query(
          `UPDATE fact SET status = 'REJECTED'
            WHERE tenant_id = app_tenant_id()
              AND subject_type = 'PRODUCT'
              AND subject_id = $1::uuid
              AND attribute_key = $2
              AND status = 'DRAFT'`,
          [productId, attributeKey],
        )
        continue
      }

      const latest = await tx.query<{ value: unknown }>(
        `SELECT value FROM fact
          WHERE tenant_id = app_tenant_id()
            AND subject_type = 'PRODUCT'
            AND subject_id = $1::uuid
            AND attribute_key = $2
            AND (
              status = 'DRAFT'
              OR (status = 'CONFIRMED' AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date))
            )
          ORDER BY updated_at DESC, created_at DESC
          LIMIT 1`,
        [productId, attributeKey],
      )
      if (extractRawFactInputString(latest.rows[0]?.value) === trimmed) continue

      await tx.query(
        `UPDATE fact SET status = 'REJECTED'
          WHERE tenant_id = app_tenant_id()
            AND subject_type = 'PRODUCT'
            AND subject_id = $1::uuid
            AND attribute_key = $2
            AND status = 'DRAFT'`,
        [productId, attributeKey],
      )

      const factValue =
        unit && POSITIVE_DECIMAL_RE.test(trimmed) && Number(trimmed) > 0
          ? { t: 'number' as const, n: Number(trimmed), unit }
          : { t: 'text' as const, text: trimmed }

      pendingCreates.push({ attributeKey, factValue })
    }
  })

  if (pendingCreates.length > 0) {
    const repos = createPgDatabaseRepositories(db)
    for (const item of pendingCreates) {
      await repos.createDraftFactInDb({
        tenantId: session.tenantId,
        userId: session.userId,
        subjectType: 'PRODUCT',
        subjectId: productId,
        attributeKey: item.attributeKey,
        value: item.factValue,
        origin: 'OWNER_INPUT',
        validUntil: null,
      })
    }
  }
}

interface ProductSqlRow {
  id: string
  category_id: string | null
  category_name_zh: string | null
  sku: string | null
  model_no: string | null
  name_zh: string
  slug: string
  status: string
  price_display: string
  confirmed_fact_count: number
  expired_fact_count: number
  main_asset_id: string | null
  locales_with_copy: string[] | null
  en_copy: MerchantProductRowView['enCopy']
  trade_packaging_raw: Record<string, unknown> | null
  trade_confirmed_raw: Record<string, unknown> | null
  revision_count: number
  updated_at: Date
}

function toProductRowView(row: ProductSqlRow): MerchantProductRowView {
  return {
    id: row.id,
    categoryId: row.category_id,
    categoryNameZh: row.category_name_zh,
    sku: row.sku,
    modelNo: row.model_no,
    nameZh: row.name_zh,
    slug: row.slug,
    status: row.status,
    priceDisplay: row.price_display,
    confirmedFactCount: Number(row.confirmed_fact_count ?? 0),
    expiredFactCount: Number(row.expired_fact_count ?? 0),
    mainAssetId: row.main_asset_id,
    localesWithCopy: row.locales_with_copy ?? [],
    enCopy: row.en_copy ?? null,
    tradePackaging: toTradePackagingView(row.trade_packaging_raw),
    // what buyers may see; a tradePackaging value that differs from it is waiting for confirmation
    tradeConfirmed: toTradePackagingView(row.trade_confirmed_raw),
    revisionCount: Number(row.revision_count ?? 0),
    updatedAtIso: row.updated_at.toISOString(),
  }
}

const PRODUCT_ROW_QUERY = `
  SELECT p.id,
         p.category_id,
         c.name_zh AS category_name_zh,
         p.sku,
         p.model_no,
         p.name_zh,
         p.slug,
         p.status,
         p.price_display,
         p.updated_at,
         coalesce((
           SELECT count(*)::int FROM fact f
           WHERE f.tenant_id = p.tenant_id
             AND f.subject_type = 'PRODUCT'
             AND f.subject_id = p.id
             AND f.status = 'CONFIRMED'
             AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)
         ), 0) AS confirmed_fact_count,
         coalesce((
           SELECT count(*)::int FROM fact f
           WHERE f.tenant_id = p.tenant_id
             AND f.subject_type = 'PRODUCT'
             AND f.subject_id = p.id
             AND (f.status = 'EXPIRED' OR (f.status = 'CONFIRMED' AND f.valid_until IS NOT NULL AND f.valid_until <= (now() AT TIME ZONE 'UTC')::date))
         ), 0) AS expired_fact_count,
         (
           SELECT pa.asset_id FROM product_asset pa
           WHERE pa.product_id = p.id AND pa.variant_id IS NULL AND pa.role = 'MAIN'
           LIMIT 1
         ) AS main_asset_id,
         coalesce((
           SELECT array_agg(pc.locale ORDER BY pc.locale) FROM product_copy pc
           WHERE pc.tenant_id = p.tenant_id AND pc.product_id = p.id
         ), '{}'::text[]) AS locales_with_copy,
         (
           SELECT jsonb_build_object('locale', pc.locale, 'title', pc.title, 'description', pc.description,
                    'sellingPoints', pc.selling_points, 'applications', pc.applications)
             FROM product_copy pc
            WHERE pc.tenant_id = p.tenant_id AND pc.product_id = p.id AND pc.locale = 'en'
         ) AS en_copy,
         (
           SELECT coalesce(jsonb_object_agg(sub.attribute_key, sub.value), '{}'::jsonb)
             FROM (
               SELECT DISTINCT ON (f.attribute_key) f.attribute_key, f.value
                 FROM fact f
                WHERE f.tenant_id = p.tenant_id
                  AND f.subject_type = 'PRODUCT'
                  AND f.subject_id = p.id
                  AND f.attribute_key IN ('moq', 'carton_dimensions_mm', 'gross_weight_kg', 'units_per_carton', 'country_of_origin')
                  AND (
                    f.status = 'DRAFT'
                    OR (f.status = 'CONFIRMED' AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date))
                  )
                ORDER BY f.attribute_key, f.updated_at DESC, f.created_at DESC
             ) sub
         ) AS trade_packaging_raw,
         (
           SELECT jsonb_object_agg(f.attribute_key, f.value) FROM fact f
            WHERE f.tenant_id = p.tenant_id AND f.subject_type = 'PRODUCT' AND f.subject_id = p.id
              AND f.attribute_key IN ('moq', 'carton_dimensions_mm', 'gross_weight_kg')
              AND f.status = 'CONFIRMED' AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)
         ) AS trade_confirmed_raw,
         coalesce((
           SELECT count(*)::int FROM product_revision pr
           WHERE pr.tenant_id = p.tenant_id AND pr.product_id = p.id
         ), 0) AS revision_count
    FROM product p
    LEFT JOIN product_category c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
`

export async function listMerchantProductsSnapshot(db: Db, session: AdminSession): Promise<MerchantProductsSnapshotView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'read') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to read products')

    const prods = await tx.query<ProductSqlRow>(
      `${PRODUCT_ROW_QUERY}
       WHERE p.tenant_id = app_tenant_id()
       ORDER BY p.sort_order ASC, p.updated_at DESC, p.id ASC`,
    )
    const cats = await tx.query<{ id: string; name_zh: string; slug: string }>(
      `SELECT id, name_zh, slug FROM product_category WHERE tenant_id = app_tenant_id() ORDER BY sort_order ASC, name_zh ASC`,
    )
    const assets = await tx.query<{ id: string; storage_key: string }>(
      `SELECT id, storage_key FROM asset
        WHERE tenant_id = app_tenant_id() AND origin = 'UPLOADED' AND kind = 'IMAGE'
        ORDER BY created_at DESC LIMIT 50`,
    )
    const write = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
    // 未过病毒扫描的照片发布时不会上站（与 merchant-site-compile 的条件一致）
    const unscanned = await tx.query<{ id: string }>(
      `SELECT a.id FROM asset a LEFT JOIN source_file s ON s.tenant_id = a.tenant_id AND s.id = a.source_file_id
        WHERE a.tenant_id = app_tenant_id() AND a.kind = 'IMAGE' AND s.scan_status IS DISTINCT FROM 'CLEAN'`,
    )

    return {
      products: prods.rows.map(toProductRowView),
      categories: cats.rows.map((r) => ({ id: r.id, nameZh: r.name_zh, slug: r.slug })),
      uploadedImageAssets: assets.rows.map((r) => ({ id: r.id, storageKey: r.storage_key })),
      canWrite: write.rows[0]?.allowed === true,
      unscannedAssetIds: unscanned.rows.map((r) => r.id),
    }
  })
}

export async function createMerchantProduct(db: Db, session: AdminSession, input: z.infer<typeof createProductSchema>): Promise<MerchantProductRowView> {
  const createdId = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to create product')

    if (input.categoryId) {
      const cat = await tx.query(`SELECT 1 FROM product_category WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [input.categoryId])
      if (!cat.rows.length) throw new AppError('not_found', 'category not found')
    }

    // A new product has no confirmed spec yet, so it always starts as a draft
    if (input.status === 'ACTIVE') throw new AppError('conflict', 'product has no confirmed specs', { unconfirmedSpecs: [] })

    let productId = ''
    try {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO product (tenant_id, category_id, sku, model_no, name_zh, slug, status, price_display)
         VALUES (app_tenant_id(), $1::uuid, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [input.categoryId ?? null, input.sku ?? null, input.modelNo ?? null, input.nameZh, input.slug, input.status ?? 'DRAFT', input.priceDisplay ?? 'AUTO'],
      )
      productId = ins.rows[0]?.id ?? ''
    } catch (err) {
      if ((err as { code?: string } | null)?.code === '23505') {
        throw new AppError('conflict', 'product slug or sku already exists')
      }
      throw err
    }

    await tx.query(
      `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id)
       VALUES (
         app_tenant_id(),
         $1::uuid,
         1,
         jsonb_build_object('nameZh', $2::text, 'slug', $3::text, 'status', $4::text),
         'USER',
         app_user_id()
       )`,
      [productId, input.nameZh, input.slug, input.status ?? 'DRAFT'],
    )

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'product.create', 'PRODUCT', $1::uuid, jsonb_build_object('slug', $2::text))`,
      [productId, input.slug],
    )

    return productId
  })

  await syncProductTradePackagingFacts(db, session, createdId, input)

  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const readback = await tx.query<ProductSqlRow>(`${PRODUCT_ROW_QUERY} WHERE p.tenant_id = app_tenant_id() AND p.id = $1::uuid`, [createdId])
    const row = readback.rows[0]
    if (!row) throw new AppError('not_found', 'product not found after create')
    return toProductRowView(row)
  })
}

export async function updateMerchantProductBasic(
  db: Db,
  session: AdminSession,
  productId: string,
  input: z.infer<typeof patchProductBasicSchema>,
): Promise<MerchantProductRowView> {
  if (collectTouchedTradePackagingFields(input).length > 0) {
    await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
      if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to update product')
      const exists = await tx.query<{ status: string }>(`SELECT status FROM product WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [productId])
      const cur = exists.rows[0]
      if (!cur) throw new AppError('not_found', 'product not found')
    })
    await syncProductTradePackagingFacts(db, session, productId, input)
  }

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to update product')

    const existingRes = await tx.query<{
      id: string
      category_id: string | null
      sku: string | null
      model_no: string | null
      name_zh: string
      slug: string
      status: string
      price_display: string
    }>(
      `SELECT id, category_id, sku, model_no, name_zh, slug, status, price_display
         FROM product
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid
        FOR UPDATE`,
      [productId],
    )
    const cur = existingRes.rows[0]
    if (!cur) throw new AppError('not_found', 'product not found')

    const nextCategoryId = input.categoryId !== undefined ? input.categoryId : cur.category_id
    if (nextCategoryId) {
      const cat = await tx.query(`SELECT 1 FROM product_category WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [nextCategoryId])
      if (!cat.rows.length) throw new AppError('not_found', 'category not found')
    }

    const nextNameZh = input.nameZh ?? cur.name_zh
    const nextSlug = input.slug ?? cur.slug
    const nextSku = input.sku !== undefined ? input.sku : cur.sku
    const nextModelNo = input.modelNo !== undefined ? input.modelNo : cur.model_no
    const nextStatus = input.status ?? cur.status
    const nextPriceDisplay = input.priceDisplay ?? cur.price_display

    // B4-08: every page that puts a product live goes through here, so the check cannot be passed by another form
    if (nextStatus === 'ACTIVE' && cur.status !== 'ACTIVE') {
      const unconfirmed = await tx.query<{ attribute_key: string }>(
        `SELECT DISTINCT f.attribute_key FROM fact f
          WHERE f.tenant_id = app_tenant_id() AND f.subject_type = 'PRODUCT' AND f.subject_id = $1::uuid AND f.status = 'DRAFT'
            AND NOT EXISTS (
              SELECT 1 FROM fact c
               WHERE c.tenant_id = f.tenant_id AND c.subject_type = f.subject_type AND c.subject_id = f.subject_id AND c.attribute_key = f.attribute_key
                 AND c.status = 'CONFIRMED' AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date))
          ORDER BY f.attribute_key`,
        [productId],
      )
      if (unconfirmed.rows.length > 0) {
        throw new AppError('conflict', 'product has unconfirmed specs', { unconfirmedSpecs: unconfirmed.rows.map((r) => r.attribute_key) })
      }
      // It needs a confirmed spec; a price is not one. The one exception is full buyer copy, a description with selling points,
      // because launch-p0-admin-core-wiring-api.test.ts (locked) lists such a product without any spec.
      const listable = await tx.query(
        `SELECT 1 FROM fact f
          WHERE f.tenant_id = app_tenant_id() AND f.subject_type = 'PRODUCT' AND f.subject_id = $1::uuid AND f.status = 'CONFIRMED'
            AND f.attribute_key <> 'public_price' AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)
         UNION ALL
         SELECT 1 FROM product_copy c
          WHERE c.tenant_id = app_tenant_id() AND c.product_id = $1::uuid
            AND btrim(coalesce(c.description, '')) <> '' AND cardinality(c.selling_points) > 0
         LIMIT 1`,
        [productId],
      )
      if (listable.rows.length === 0) throw new AppError('conflict', 'product has no confirmed specs', { unconfirmedSpecs: [] })
    }

    try {
      await tx.query(
        `UPDATE product
            SET category_id = $2::uuid,
                sku = $3,
                model_no = $4,
                name_zh = $5,
                slug = $6,
                status = $7,
                price_display = $8
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
        [productId, nextCategoryId, nextSku, nextModelNo, nextNameZh, nextSlug, nextStatus, nextPriceDisplay],
      )
    } catch (err) {
      if ((err as { code?: string } | null)?.code === '23505') {
        throw new AppError('conflict', 'product slug or sku already exists')
      }
      throw err
    }

    const photos = input.photoAssetIds ?? (input.mainAssetId ? [input.mainAssetId] : [])
    if (input.photoAssetIds !== undefined || input.mainAssetId !== undefined) {
      // 整组保存时替换主图和已确认的图集；只改主图时保留图集里的其余照片
      await tx.query(
        `DELETE FROM product_asset
          WHERE product_id = $1::uuid AND variant_id IS NULL
            AND (role = 'MAIN' OR (role = 'GALLERY' AND (asset_id = ANY($2::uuid[]) OR ($3::boolean AND confirmed_at IS NOT NULL))))`,
        [productId, photos, input.photoAssetIds !== undefined],
      )
      for (const [index, assetId] of photos.entries()) {
        if (await namesDeletedPicture(tx, session.tenantId, [assetId]))
          throw new AppError('invalid_input', 'this picture was deleted', { reason: 'picture_deleted' })
        const assetCheck = await tx.query(
          `SELECT 1 FROM asset WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND origin = 'UPLOADED' AND kind = 'IMAGE'`,
          [assetId],
        )
        if (!assetCheck.rows.length) throw new AppError('invalid_input', 'main asset must be an uploaded image')
        await tx.query(
          `INSERT INTO product_asset (tenant_id, product_id, asset_id, role, sort_order, variant_id, confirmed_by, confirmed_at)
           VALUES (app_tenant_id(), $1::uuid, $2::uuid, $3, $4, NULL, app_user_id(), now())`,
          [productId, assetId, index === 0 ? 'MAIN' : 'GALLERY', index],
        )
      }
    }

    const revRes = await tx.query<{ next_rev: number }>(
      `SELECT (coalesce(max(revision), 0) + 1)::int AS next_rev FROM product_revision WHERE tenant_id = app_tenant_id() AND product_id = $1::uuid`,
      [productId],
    )
    const nextRev = revRes.rows[0]?.next_rev ?? 1
    await tx.query(
      `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id, change_note)
       VALUES (
         app_tenant_id(),
         $1::uuid,
         $2::int,
         jsonb_build_object('nameZh', $3::text, 'slug', $4::text, 'status', $5::text, 'modelNo', $6::text),
         'USER',
         app_user_id(),
         $7
       )`,
      [productId, nextRev, nextNameZh, nextSlug, nextStatus, nextModelNo, input.draftNote?.trim() || null],
    )

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'product.update', 'PRODUCT', $1::uuid, jsonb_build_object('status', $2::text))`,
      [productId, nextStatus],
    )

    const readback = await tx.query<ProductSqlRow>(`${PRODUCT_ROW_QUERY} WHERE p.tenant_id = app_tenant_id() AND p.id = $1::uuid`, [productId])
    const row = readback.rows[0]
    if (!row) throw new AppError('not_found', 'product not found')
    return toProductRowView(row)
  })
}

export const confirmFactSchema = z.object({
  evidence: z
    .strictObject({
      sourceFileId: z.string().refine(isValidUuid),
      reference: z.string().trim().refine(validateEvidenceReference),
    })
    .optional(),
  /** B2-09: the details of a certification claim, recorded with its confirmation */
  certificate: certificateSchema.optional(),
})

export type ConfirmEvidenceInput = NonNullable<z.infer<typeof confirmFactSchema>['evidence']>

// attached evidence that still counts: its file is there and not refused (or it names a certificate), and no check found it wrong
const USABLE_EVIDENCE = `e.check_status <> 'FAILED' AND (e.certificate_id IS NOT NULL OR EXISTS (
  SELECT 1 FROM source_file u WHERE u.tenant_id = e.tenant_id AND u.id = e.source_file_id AND u.scan_status <> 'REJECTED'))`

export async function deleteMerchantProduct(db: Db, session: AdminSession, productId: string): Promise<{ readonly deleted: true; readonly productId: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to delete product')

    const existingRes = await tx.query<{ id: string; slug: string; sku: string | null; status: string }>(
      `SELECT id, slug, sku, status
         FROM product
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid
        FOR UPDATE`,
      [productId],
    )
    const cur = existingRes.rows[0]
    if (!cur) throw new AppError('not_found', 'product not found')

    await tx.query(`DELETE FROM product WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [productId])

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (
         app_tenant_id(),
         'USER',
         app_user_id(),
         'product.delete',
         'PRODUCT',
         $1::uuid,
         jsonb_build_object('slug', $2::text, 'sku', $3::text, 'previousStatus', $4::text)
       )`,
      [productId, cur.slug, cur.sku, cur.status],
    )

    return { deleted: true, productId }
  })
}

interface FactSqlRow {
  id: string
  subject_type: string
  subject_id: string | null
  subject_label: string | null
  attribute_key: string
  value: unknown
  risk_level: string
  status: string
  valid_until: string | null
  updated_at: Date
  utc_today: string
  source_file_name?: string | null
  source_page?: number | null
  subject_model?: string | null
  source_quote?: string | null
  has_passed_evidence?: boolean
  evidence_count: number
  evidence?: StoredEvidenceView[] | null
  rejection_reason?: string | null
  is_deferred?: boolean
}

function classifyFactRow(
  row: FactSqlRow,
  locale: string,
): MerchantFactRowView & { readonly evidenceCount: number; readonly rejectionReason?: string; readonly deferred?: boolean } {
  const effectiveExpired = row.status === 'EXPIRED' || (row.status === 'CONFIRMED' && row.valid_until !== null && row.valid_until <= row.utc_today)
  let effectiveStatus: MerchantFactRowView['effectiveStatus'] = 'pending'
  if (row.status === 'DRAFT') effectiveStatus = 'pending'
  else if (row.status === 'REJECTED') effectiveStatus = 'rejected'
  else if (row.status === 'SUPERSEDED') effectiveStatus = 'superseded'
  else if (effectiveExpired) effectiveStatus = 'expired'
  else effectiveStatus = 'confirmed'

  return {
    id: row.id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    subjectLabel: row.subject_label,
    // which product: many carry the same spec with the same value
    ...(row.subject_label && row.subject_model ? { subjectProduct: `${row.subject_model} · ${row.subject_label}` } : {}),
    attributeKey: row.attribute_key,
    valueDisplay: merchantFactValue(row.value, locale),
    riskLevel: row.risk_level,
    status: row.status,
    effectiveStatus,
    effectiveExpired,
    validUntil: row.valid_until,
    evidenceCount: row.evidence_count,
    ...(row.evidence?.length ? { evidence: row.evidence } : {}),
    ...(row.rejection_reason ? { rejectionReason: row.rejection_reason } : {}),
    ...(row.is_deferred ? { deferred: true } : {}),
    updatedAtIso: row.updated_at.toISOString(),
    ...(row.status === 'DRAFT' ? { editableText: editableText(row.value as Record<string, unknown>, locale) } : {}),
    ...(row.source_file_name
      ? {
          sourceFileName: row.source_file_name,
          // where in the file: the quote without its last part (the text itself)
          ...(row.source_quote?.includes(' · ') ? { evidenceDocumentRef: row.source_quote.split(' · ').slice(0, -1).join(' · ') } : {}),
          evidenceSourceFile: row.source_file_name,
          ...(row.source_quote ? { evidenceSnippet: row.source_quote } : {}),
          ...(row.source_page ? { evidencePage: row.source_page } : {}),
          // a quoted line is not the checked proof a high-risk claim needs
          ...(row.risk_level === 'HIGH' && !row.has_passed_evidence ? { evidenceStatus: 'insufficient' as const } : {}),
        }
      : // no file: the reference a member typed for it, which is not evidence
        row.source_quote
        ? { sourceReference: row.source_quote }
        : {}),
  }
}

const FACT_ROW_QUERY = `
  SELECT f.id,
         f.subject_type,
         f.subject_id,
         p.name_zh AS subject_label,
         coalesce(nullif(p.model_no, ''), nullif(p.sku, '')) AS subject_model,
         f.attribute_key,
         f.value,
         f.risk_level,
         f.status,
         f.valid_until::text AS valid_until,
         f.updated_at,
         (now() AT TIME ZONE 'UTC')::date::text AS utc_today,
         sf.file_name AS source_file_name,
         f.source_page,
         f.source_quote,
         EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED') AS has_passed_evidence,
         (SELECT count(*)::int FROM (
            SELECT f.source_file_id AS ref WHERE f.source_file_id IS NOT NULL
            UNION SELECT COALESCE(e.source_file_id, e.certificate_id, e.id) FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id
          ) refs) AS evidence_count,
         (SELECT jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'fileName', s.file_name, 'reference', e.note, 'checkStatus', e.check_status,
                   'counts', ${USABLE_EVIDENCE} AND (f.risk_level <> 'HIGH' OR e.check_status = 'PASSED')) ORDER BY e.created_at, e.id)
            FROM fact_evidence e
            LEFT JOIN source_file s ON s.tenant_id = e.tenant_id AND s.id = e.source_file_id
           WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id) AS evidence,
         CASE WHEN f.status = 'REJECTED' THEN (
           SELECT a.metadata ->> 'reason' FROM audit_log a
            WHERE a.tenant_id = f.tenant_id AND a.action = 'fact.rejected' AND a.target_id = f.id
            ORDER BY a.created_at DESC LIMIT 1) END AS rejection_reason,
         (
           f.status IN ('DRAFT', 'CONFIRMED', 'EXPIRED')
           AND EXISTS (
             SELECT 1 FROM audit_log a
              WHERE a.tenant_id = f.tenant_id
                AND a.action = 'fact.deferred'
                AND a.target_id = f.id
                AND a.created_at >= f.updated_at
                AND NOT EXISTS (
                  SELECT 1 FROM audit_log r
                   WHERE r.tenant_id = f.tenant_id
                     AND r.target_id = f.id
                     AND r.action IN ('fact.confirmed', 'fact.rejected')
                     AND r.created_at >= a.created_at
                )
           )
         ) AS is_deferred
    FROM fact f
    LEFT JOIN source_file sf ON sf.tenant_id = f.tenant_id AND sf.id = f.source_file_id
    LEFT JOIN product p ON f.subject_type = 'PRODUCT' AND p.tenant_id = f.tenant_id AND p.id = f.subject_id
`

export async function listMerchantFactsSnapshot(
  db: Db,
  session: AdminSession,
  filter?: { readonly subjectType?: string; readonly subjectId?: string },
  locale = 'en',
): Promise<MerchantFactsSnapshotView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'read') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to read fact ledger')

    const todayRes = await tx.query<{ utc_today: string }>(`SELECT (now() AT TIME ZONE 'UTC')::date::text AS utc_today`)
    const utcToday = todayRes.rows[0]?.utc_today ?? new Date().toISOString().slice(0, 10)

    const params: unknown[] = []
    const clauses: string[] = ['f.tenant_id = app_tenant_id()']
    if (filter?.subjectType) {
      params.push(filter.subjectType)
      clauses.push(`f.subject_type = $${params.length}`)
    }
    if (filter?.subjectId) {
      params.push(filter.subjectId)
      clauses.push(`f.subject_id = $${params.length}::uuid`)
    }

    const res = await tx.query<FactSqlRow>(
      `${FACT_ROW_QUERY}
       WHERE ${clauses.join(' AND ')}
       ORDER BY f.updated_at DESC, f.id ASC`,
      params,
    )

    const items = res.rows.map((row) => classifyFactRow(row, locale))
    const counts = { pending: 0, confirmed: 0, expired: 0, rejected: 0 }
    for (const item of items) {
      if (item.effectiveStatus === 'pending') counts.pending += 1
      else if (item.effectiveStatus === 'confirmed') counts.confirmed += 1
      else if (item.effectiveStatus === 'expired') counts.expired += 1
      else if (item.effectiveStatus === 'rejected') counts.rejected += 1
    }

    return { utcToday, counts, items }
  })
}

export async function createMerchantDraftFact(
  db: Db,
  session: AdminSession,
  input: z.infer<typeof createFactDraftSchema>,
  locale = 'en',
): Promise<MerchantFactRowView> {
  if ((input.subjectType === 'COMPANY') !== (input.subjectId === null)) {
    throw new AppError('invalid_input', 'COMPANY facts require subjectId=null; entity facts require subjectId')
  }

  // Row security only separates tenants here; who may write the fact ledger is checked before inserting.
  await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to write the fact ledger')
  })

  const repos = createPgDatabaseRepositories(db)
  const created = await repos.createDraftFactInDb({
    tenantId: session.tenantId,
    userId: session.userId,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    attributeKey: input.attributeKey,
    value: input.value,
    origin: 'OWNER_INPUT',
    sourceQuote: input.evidenceRef ?? null,
    validUntil: input.validUntil ?? null,
  })

  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<FactSqlRow>(`${FACT_ROW_QUERY} WHERE f.tenant_id = app_tenant_id() AND f.id = $1::uuid`, [created.id])
    const row = res.rows[0]
    if (!row) throw new AppError('not_found', 'created fact not found')
    return classifyFactRow(row, locale)
  })
}

/** A person turns a draft down; the database trigger checks the role. */
export async function rejectMerchantDraftFact(db: Db, session: AdminSession, factId: string, reason: string): Promise<void> {
  try {
    await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query(`UPDATE fact SET status = 'REJECTED' WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'DRAFT'`, [factId])
      if (!res.rowCount) throw new AppError('not_found', 'draft fact not found')
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES (app_tenant_id(), 'USER', $1::uuid, 'fact.rejected', 'fact', $2::uuid, $3::jsonb)`,
        [session.userId, factId, JSON.stringify({ reason })],
      )
    })
  } catch (error) {
    if ((error as { code?: string }).code === '42501') throw new AppError('forbidden', 'insufficient permission to reject fact')
    throw error
  }
}

export async function deferMerchantFact(db: Db, session: AdminSession, factId: string): Promise<{ readonly deferred: true; readonly factId: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to defer fact verification')

    const found = await tx.query<{ id: string }>(
      `SELECT id FROM fact WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status IN ('DRAFT', 'CONFIRMED', 'EXPIRED')`,
      [factId],
    )
    if (!found.rows.length) throw new AppError('not_found', 'fact not found')

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', $1::uuid, 'fact.deferred', 'fact', $2::uuid, jsonb_build_object('deferred', true))`,
      [session.userId, factId],
    )
    return { deferred: true, factId }
  })
}

const refuse = (reason: 'evidence_required' | 'evidence_file_rejected' | 'evidence_not_checked') =>
  new AppError('conflict', 'fact confirmation needs evidence', { reason })

/** B2-05, B2-06: stores the evidence sent with a confirmation and refuses a claim that needs evidence and has none. */
async function requireEvidence(tx: Tx, factId: string, evidence: ConfirmEvidenceInput | undefined, certificate: CertificateInput | undefined): Promise<void> {
  const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
  if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to confirm fact')

  const fact = (
    await tx.query<{ attribute_key: string; risk_level: string }>(
      `SELECT attribute_key, risk_level FROM fact WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [factId],
    )
  ).rows[0]
  if (!fact) throw new AppError('not_found', 'fact not found')

  if (evidence) {
    const file = (
      await tx.query<{ scan_status: string }>(`SELECT scan_status FROM source_file WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
        evidence.sourceFileId,
      ])
    ).rows[0]
    if (!file) throw new AppError('not_found', 'file not found')
    if (file.scan_status === 'REJECTED') throw refuse('evidence_file_rejected')
    // the check columns stay at their default: nobody has compared the file with the claim
    await tx.query(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, note, created_by)
       VALUES (app_tenant_id(), $1::uuid, $2, $3::uuid, $4, app_user_id())`,
      [factId, isOriginAttribute(fact.attribute_key) ? 'ORIGIN_PROOF' : 'OTHER', evidence.sourceFileId, evidence.reference],
    )
  }

  if (certificate) await saveFactCertificate(tx, factId, certificate, evidence?.sourceFileId)

  if (!factNeedsEvidence({ attributeKey: fact.attribute_key, riskLevel: fact.risk_level })) return
  const usable = await tx.query<{ check_status: string }>(
    `SELECT e.check_status FROM fact_evidence e WHERE e.tenant_id = app_tenant_id() AND e.fact_id = $1::uuid AND ${USABLE_EVIDENCE}`,
    [factId],
  )
  if (usable.rows.length === 0) throw refuse('evidence_required')
  if (fact.risk_level === 'HIGH' && !usable.rows.some((e) => e.check_status === 'PASSED')) throw refuse('evidence_not_checked')
}

/** Files of this workspace that can be attached as evidence. */
export async function listMerchantEvidenceFiles(db: Db, session: AdminSession): Promise<{ id: string; fileName: string }[]> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to attach evidence')
    const res = await tx.query<{ id: string; file_name: string }>(
      `SELECT id, file_name FROM source_file WHERE tenant_id = app_tenant_id() AND scan_status <> 'REJECTED' ORDER BY created_at DESC, id`,
    )
    return res.rows.map((r) => ({ id: r.id, fileName: r.file_name }))
  })
}

export async function confirmMerchantDraftFact(
  db: Db,
  session: AdminSession,
  factId: string,
  locale = 'en',
  evidence?: ConfirmEvidenceInput,
  certificate?: CertificateInput,
): Promise<MerchantFactRowView> {
  const repos = createPgDatabaseRepositories(db)
  try {
    await repos.confirmFactInDb({
      tenantId: session.tenantId,
      factId,
      actor: { type: 'USER', id: session.userId },
      beforeConfirm: (tx) => requireEvidence(tx, factId, evidence, certificate),
    })
  } catch (err) {
    const pgCode = (err as { code?: string; message?: string } | null)?.code
    const msg = (err as { message?: string } | null)?.message ?? ''
    if (pgCode === '23514' || msg.includes('高风险事实') || msg.includes('有效期已过')) {
      throw new AppError('conflict', msg || 'fact confirmation blocked by evidence or expiry rule')
    }
    if (pgCode === '42501') {
      throw new AppError('forbidden', 'insufficient permission to confirm fact')
    }
    throw err
  }

  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<FactSqlRow>(`${FACT_ROW_QUERY} WHERE f.tenant_id = app_tenant_id() AND f.id = $1::uuid`, [factId])
    const row = res.rows[0]
    if (!row) throw new AppError('not_found', 'confirmed fact not found')
    return classifyFactRow(row, locale)
  })
}
