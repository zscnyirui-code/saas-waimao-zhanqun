// 商品内容状态页的真实数据：本租户的产品、参数事实、版本快照。成员只读事务，RLS 隔离。
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'
import { resolveIndustryPackRule } from '../new-sku/new-sku-model'
import type { ProductContentSkuRecord, ProductPackagingSpecs, ProductSpecItem, ProductVersionSnapshot, SpecClaimCategory } from './product-content-model'

interface ProductRow {
  id: string
  sku: string | null
  model_no: string | null
  name_zh: string
  name_en: string | null
  category_zh: string | null
  status: string
  price_display: string
  updated_at: Date
  note: string | null
}

interface FactRow {
  subject_id: string
  attribute_key: string
  value: { n?: number; text?: string; code?: string; unit?: string }
  status: string
  valid_until: string | null
}

interface RevisionRow {
  product_id: string
  revision: number
  snapshot: { nameZh?: string; modelNo?: string | null; status?: string }
  created_at: Date
}

const PACKAGING_KEYS = ['carton_dimensions_mm', 'gross_weight_kg', 'net_weight_kg', 'units_per_carton', 'container_20gp_units', 'container_40hq_units']

const claimCategory = (key: string): SpecClaimCategory =>
  /cert/.test(key) ? 'CERTIFICATION' : /origin/.test(key) ? 'ORIGIN' : /warranty/.test(key) ? 'WARRANTY_YEARS' : 'GENERAL'

const factText = (value: FactRow['value']): string =>
  value.text ?? value.code ?? (value.n === undefined ? JSON.stringify(value) : `${value.n}${value.unit ? ` ${value.unit}` : ''}`)

function packaging(facts: readonly FactRow[]): ProductPackagingSpecs {
  const text = (key: string) => {
    const fact = facts.find((f) => f.attribute_key === key)
    return fact ? factText(fact.value) : ''
  }
  const num = (key: string) => Number.parseFloat(text(key)) || null
  const [lengthMm, widthMm, heightMm] = text('carton_dimensions_mm')
    .split(/[xX×*]/)
    .map((part) => Number.parseFloat(part))
  return {
    outerCartonDimensionsMm: lengthMm && widthMm && heightMm ? { lengthMm, widthMm, heightMm } : null,
    grossWeightKg: num('gross_weight_kg'),
    netWeightKg: num('net_weight_kg'),
    unitsPerCarton: num('units_per_carton'),
    container20gpUnits: num('container_20gp_units'),
    container40hqUnits: num('container_40hq_units'),
  }
}

function version(tag: number, at: Date, nameZh: string, modelNo: string, status: string): ProductVersionSnapshot {
  return {
    versionTag: `v${tag}`,
    updatedAtIso: at.toISOString().slice(0, 10),
    fields: [
      { fieldKey: 'nameZh', labelZh: '产品名称', labelEn: 'Product name', valueZh: nameZh, valueEn: nameZh },
      { fieldKey: 'modelNo', labelZh: '型号', labelEn: 'Model number', valueZh: modelNo || null, valueEn: modelNo || null },
      { fieldKey: 'status', labelZh: '上架状态', labelEn: 'Listing status', valueZh: status, valueEn: status },
    ],
  }
}

export async function loadContentSkus(db: Db, session: AdminSession): Promise<{ skus: ProductContentSkuRecord[]; canWrite: boolean }> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
    const products = await tx.query<ProductRow>(
      `SELECT p.id, p.sku, p.model_no, p.name_zh, p.status, p.price_display, p.updated_at, c.name_zh AS category_zh,
              (SELECT pc.title FROM product_copy pc WHERE pc.product_id = p.id AND pc.locale = 'en') AS name_en,
              (SELECT r.change_note FROM product_revision r WHERE r.product_id = p.id ORDER BY r.revision DESC LIMIT 1) AS note
         FROM product p
         LEFT JOIN product_category c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
        WHERE p.tenant_id = app_tenant_id()
        ORDER BY p.sort_order, p.updated_at DESC, p.id`,
    )
    const facts = await tx.query<FactRow>(
      `SELECT subject_id, attribute_key, value, status, valid_until::text AS valid_until
         FROM fact
        WHERE tenant_id = app_tenant_id() AND subject_type = 'PRODUCT' AND status IN ('DRAFT', 'CONFIRMED')
        ORDER BY (status = 'CONFIRMED') DESC, updated_at DESC`,
    )
    const revisions = await tx.query<RevisionRow>(
      `SELECT product_id, revision, snapshot, created_at FROM product_revision
        WHERE tenant_id = app_tenant_id() ORDER BY revision DESC`,
    )
    const packRules = resolveIndustryPackRule('lighting').requiredSpecs

    const skus = products.rows.map((p): ProductContentSkuRecord => {
      // 已确认的排在前面，同一属性只取第一条
      const own = facts.rows.filter(
        (f, i, all) => f.subject_id === p.id && all.findIndex((x) => x.subject_id === p.id && x.attribute_key === f.attribute_key) === i,
      )
      const specs = own
        .filter((f) => !PACKAGING_KEYS.includes(f.attribute_key))
        .map((f): ProductSpecItem => {
          const rule = packRules.find((r) => r.key === f.attribute_key)
          return {
            key: f.attribute_key,
            labelZh: rule?.labelZh ?? f.attribute_key,
            labelEn: rule?.labelEn ?? f.attribute_key,
            valueZh: factText(f.value),
            valueEn: factText(f.value),
            category: claimCategory(f.attribute_key),
            sourceStatus: f.status === 'CONFIRMED' ? 'VERIFIED_FACT' : 'MANUAL_PENDING_EVIDENCE',
            sourceReference: null,
          }
        })
      const validUntil =
        own
          .map((f) => f.valid_until)
          .filter((d): d is string => d !== null)
          .sort()[0] ?? null
      const history = revisions.rows.filter((r) => r.product_id === p.id)
      const latest = history[0]?.revision ?? 0
      const draftVersion = version(latest, p.updated_at, p.name_zh, p.model_no ?? '', p.status)
      // “线上版本”是最近一次以上架状态保存的那一版；从没上架过标为 —，不做对比
      const live = history.find((r) => r.snapshot.status === 'ACTIVE')
      const publishedVersion = live
        ? version(live.revision, live.created_at, live.snapshot.nameZh ?? p.name_zh, live.snapshot.modelNo ?? p.model_no ?? '', 'ACTIVE')
        : { versionTag: '—', updatedAtIso: '—', fields: draftVersion.fields }
      const pack = packaging(own)
      const visibilityScope = p.price_display === 'INQUIRY' ? 'INTERNAL_QUOTE_ONLY' : 'PUBLIC_STOREFRONT'
      const lifecycleState = p.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT_OFFLINE'
      return {
        skuRef: p.id,
        apiTargetId: p.id,
        sku: p.sku ?? p.model_no ?? p.name_zh,
        modelNo: p.model_no ?? '',
        nameZh: p.name_zh,
        nameEn: p.name_en ?? p.name_zh,
        categoryZh: p.category_zh ?? '未分类',
        categoryEn: p.category_zh ?? 'Uncategorised',
        specs,
        packaging: pack,
        validUntil,
        visibilityScope,
        lifecycleState,
        draftNote: p.note ?? '',
        draftVersion,
        publishedVersion,
        publishedBaseline: { specs, packaging: pack, validUntil, visibilityScope, lifecycleState, draftNote: '' },
      }
    })
    return { skus, canWrite: Boolean(perm.rows[0]?.allowed) }
  })
}
