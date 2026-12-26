import { AppError, OPEN_SITE_LOCALES } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'
import type { MerchantProductCopy } from './merchant-product-copy.ts'

function validText(value: unknown): value is string {
  return typeof value === 'string' && !/[\0\uD800-\uDFFF]/u.test(value)
}

function textList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new AppError('invalid_input', '产品文案需要字符串列表')
  const items = [...value]
  if (!items.every(validText)) throw new AppError('invalid_input', '产品文案列表含无效文本')
  return items
}

// 在第一次 await 前保留完整快照；不得整理顺序、去重或用空字符串替换 null。
function snapshot(copy: MerchantProductCopy): MerchantProductCopy {
  if (!copy || !OPEN_SITE_LOCALES.includes(copy.locale)) throw new AppError('invalid_input', '产品文案语言尚未开放')
  const { locale, title, description, sellingPoints, applications } = copy
  if (!validText(title) || !title.trim() || (description !== null && !validText(description))) {
    throw new AppError('invalid_input', '产品文案标题或描述无效')
  }
  return { locale, title, description, sellingPoints: textList(sellingPoints), applications: textList(applications) }
}

function sameCopy(a: MerchantProductCopy | null, b: MerchantProductCopy | null): boolean {
  if (!a || !b) return a === b
  return (
    a.locale === b.locale &&
    a.title === b.title &&
    a.description === b.description &&
    JSON.stringify(a.sellingPoints) === JSON.stringify(b.sellingPoints) &&
    JSON.stringify(a.applications) === JSON.stringify(b.applications)
  )
}

// B4-13：在已锁定商品的事务中记录修改后的版本。各集合按同一语句快照读取，避免联表乘积。
// 含成本和底价的快照只在库内写入；bigint 用十进制文本保留精度，不把金额放进审计或响应。
const appendRevisionSql = `
  INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id, restored_from_revision)
  SELECT p.tenant_id, p.id,
    (SELECT coalesce(max(r.revision), 0) + 1 FROM product_revision r
     WHERE r.tenant_id = p.tenant_id AND r.product_id = p.id),
    jsonb_build_object(
      'schema', 1,
      'product', jsonb_build_object(
        'id', p.id, 'categoryId', p.category_id, 'sku', p.sku, 'modelNo', p.model_no, 'nameZh', p.name_zh,
        'slug', p.slug, 'status', p.status, 'sortOrder', p.sort_order, 'priceDisplay', p.price_display),
      'copies', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'locale', c.locale, 'title', c.title, 'description', c.description,
          'sellingPoints', c.selling_points, 'applications', c.applications) ORDER BY c.locale COLLATE "C")
        FROM product_copy c WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id
      ), '[]'::jsonb),
      'variants', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', v.id, 'modelNo', v.model_no, 'sku', v.sku, 'optionValues', v.option_values, 'sortOrder', v.sort_order)
          ORDER BY v.sort_order, v.id)
        FROM product_variant v WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id
      ), '[]'::jsonb),
      'prices', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', t.id, 'variantId', t.variant_id, 'kind', t.kind, 'currency', t.currency,
          'minQty', t.min_qty::text, 'priceMinor', t.price_minor::text, 'priceMaxMinor', t.price_max_minor::text,
          'factId', t.fact_id) ORDER BY t.id)
        FROM price_tier t WHERE t.tenant_id = p.tenant_id AND t.product_id = p.id
      ), '[]'::jsonb)
    ), 'USER', $3, $4::int
  FROM product p
  WHERE p.tenant_id = $1 AND p.id = $2`

/**
 * B4-07：按该语言的已读内容保存文案。null 表示首次创建；相同内容重放不改作者和审计。
 * 默认只写草稿商品；keepListed 在同一事务里直接写已上架/停售商品，上架状态不动。
 */
export async function saveMerchantDraftProductCopy(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
  productId: string,
  expected: MerchantProductCopy | null,
  next: MerchantProductCopy,
  { keepListed = false }: { readonly keepListed?: boolean } = {},
): Promise<boolean> {
  const tenantId = assertUuidInput(member?.tenantId, 'tenantId')
  const userId = assertUuidInput(member?.userId, 'userId')
  const product = assertUuidInput(productId, 'productId')
  const baseline = expected === null ? null : snapshot(expected)
  const desired = snapshot(next)
  if (baseline && baseline.locale !== desired.locale) throw new AppError('invalid_input', '产品文案基线语言不一致')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const membership = await tx.query(
        `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id=t.id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
         FOR SHARE OF t,m`,
        [tenantId, userId],
      )
      if (!membership.rows.length) throw new AppError('forbidden', '不能编辑产品文案')
      // 在取得成员行锁后以新语句复核权限，避免使用等待前的角色。
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1, 'product.manage', 'write') AS allowed", [tenantId])
      if (!permission.rows[0]?.allowed) throw new AppError('forbidden', '不能编辑产品文案')

      // 锁住商品，令首次创建也有共同锁点，且保存中途上架状态不会被别人改掉。
      const products = await tx.query<{ status: string }>('SELECT status FROM product WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenantId, product])
      if (!products.rows.length) throw new AppError('not_found', '产品不存在')
      if (!keepListed && products.rows[0]?.status !== 'DRAFT') throw new AppError('invalid_state', '只能编辑草稿产品文案')

      const key = [tenantId, product, desired.locale]
      const copies = await tx.query<MerchantProductCopy>(
        `SELECT locale, title, description, selling_points AS "sellingPoints", applications FROM product_copy
         WHERE tenant_id=$1 AND product_id=$2 AND locale=$3 FOR UPDATE`,
        key,
      )
      const current = copies.rows[0] ?? null
      if (sameCopy(current, desired)) return false
      if (!sameCopy(current, baseline)) throw new AppError('conflict', '产品文案已变更，请重新读取')

      const sql = current
        ? `UPDATE product_copy SET title=$4, description=$5, selling_points=$6, applications=$7, author_type='USER', edited_by=$8
           WHERE tenant_id=$1 AND product_id=$2 AND locale=$3 RETURNING id`
        : `INSERT INTO product_copy (tenant_id,product_id,locale,title,description,selling_points,applications,author_type,edited_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'USER',$8)
           ON CONFLICT (tenant_id,product_id,locale) DO NOTHING RETURNING id`
      const saved = await tx.query<{ id: string }>(sql, [...key, desired.title, desired.description, desired.sellingPoints, desired.applications, userId])
      const copyId = saved.rows[0]?.id
      if (!copyId) throw new AppError('conflict', '产品文案已变更，请重新读取')

      const version = await tx.query(appendRevisionSql, [tenantId, product, userId, null])
      if (version.rowCount !== 1) throw new AppError('conflict', '商品版本未能保存，请重新读取')

      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'product_copy.save',
        targetType: 'PRODUCT_COPY',
        targetId: copyId,
        metadata: { locale: desired.locale },
      })
      return true
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw new AppError('forbidden', '不能编辑产品文案')
    throw error
  }
}

// B4-13 恢复的范围只有内容：中文名称、型号、各语言文案。上架状态、网址、价格、变体、图片与事实账本都不回退。
export type ProductRevisionSnapshot = {
  readonly product?: { readonly nameZh?: string; readonly modelNo?: string | null; readonly status?: string }
  readonly nameZh?: string
  readonly modelNo?: string | null
  readonly status?: string
  readonly copies?: readonly MerchantProductCopy[]
}

export interface ProductRevisionContent {
  readonly nameZh?: string
  /** undefined 表示那一版没记型号，恢复时保持现值。 */
  readonly modelNo?: string | null
  readonly copies: readonly MerchantProductCopy[]
}

/** 两种快照形状（整份与只记主数据）合成某一版的内容；没记文案的版本沿用它之前最近一次记录的文案。 */
export function productContentAtRevision(
  revisions: readonly { readonly revision: number; readonly snapshot: ProductRevisionSnapshot }[],
  revision: number,
): ProductRevisionContent | null {
  const target = revisions.find((r) => r.revision === revision)?.snapshot
  if (!target) return null
  const earlier = [...revisions].filter((r) => r.revision <= revision && r.snapshot.copies).sort((a, b) => b.revision - a.revision)
  const { nameZh, modelNo } = target.product ?? target
  return { nameZh, modelNo, copies: earlier[0]?.snapshot.copies ?? [] }
}

/**
 * B4-13：把较早一版的内容写回当前商品，并记成一个新版本；旧版本不改不删。
 * expectedRevision 是页面读到的最新版本号，期间有人改过就报 conflict。
 */
export async function restoreMerchantProductRevision(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
  productId: string,
  { revision, expectedRevision }: { readonly revision: number; readonly expectedRevision: number },
): Promise<{ readonly changed: boolean; readonly revision: number }> {
  const tenantId = assertUuidInput(member?.tenantId, 'tenantId')
  const userId = assertUuidInput(member?.userId, 'userId')
  const product = assertUuidInput(productId, 'productId')
  if (!Number.isSafeInteger(revision) || !Number.isSafeInteger(expectedRevision) || revision < 1 || revision >= expectedRevision) {
    throw new AppError('invalid_input', '只能恢复到更早的版本')
  }

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const membership = await tx.query(
        `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id=t.id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
         FOR SHARE OF t,m`,
        [tenantId, userId],
      )
      if (!membership.rows.length) throw new AppError('forbidden', '不能恢复产品版本')
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1, 'product.manage', 'write') AS allowed", [tenantId])
      if (!permission.rows[0]?.allowed) throw new AppError('forbidden', '不能恢复产品版本')

      const products = await tx.query<{ nameZh: string; modelNo: string | null }>(
        'SELECT name_zh AS "nameZh", model_no AS "modelNo" FROM product WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
        [tenantId, product],
      )
      const current = products.rows[0]
      if (!current) throw new AppError('not_found', '产品不存在')

      const history = await tx.query<{ revision: number; snapshot: ProductRevisionSnapshot }>(
        'SELECT revision, snapshot FROM product_revision WHERE tenant_id=$1 AND product_id=$2 ORDER BY revision DESC',
        [tenantId, product],
      )
      const latest = history.rows[0]?.revision ?? 0
      if (latest !== expectedRevision) throw new AppError('conflict', '产品已有更新的版本，请重新读取')
      const target = productContentAtRevision(history.rows, revision)
      if (!target) throw new AppError('not_found', '版本不存在')

      let changed = false
      const nameZh = target.nameZh?.trim() ? target.nameZh : current.nameZh
      const modelNo = target.modelNo === undefined ? current.modelNo : target.modelNo
      if (nameZh !== current.nameZh || modelNo !== current.modelNo) {
        await tx.query('UPDATE product SET name_zh=$3, model_no=$4 WHERE tenant_id=$1 AND id=$2', [tenantId, product, nameZh, modelNo])
        changed = true
      }
      for (const saved of target.copies) {
        const copy = snapshot(saved)
        const key = [tenantId, product, copy.locale]
        const rows = await tx.query<MerchantProductCopy>(
          `SELECT locale, title, description, selling_points AS "sellingPoints", applications FROM product_copy
           WHERE tenant_id=$1 AND product_id=$2 AND locale=$3 FOR UPDATE`,
          key,
        )
        if (sameCopy(rows.rows[0] ?? null, copy)) continue
        await tx.query(
          `INSERT INTO product_copy (tenant_id,product_id,locale,title,description,selling_points,applications,author_type,edited_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'USER',$8)
           ON CONFLICT (tenant_id,product_id,locale) DO UPDATE SET title=excluded.title, description=excluded.description,
             selling_points=excluded.selling_points, applications=excluded.applications, author_type='USER', edited_by=excluded.edited_by`,
          [...key, copy.title, copy.description, copy.sellingPoints, copy.applications, userId],
        )
        changed = true
      }
      if (!changed) return { changed, revision: latest }

      const version = await tx.query(appendRevisionSql, [tenantId, product, userId, revision])
      if (version.rowCount !== 1) throw new AppError('conflict', '商品版本未能保存，请重新读取')
      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'product.restore',
        targetType: 'PRODUCT',
        targetId: product,
        metadata: { fromRevision: revision, revision: latest + 1 },
      })
      return { changed, revision: latest + 1 }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw new AppError('forbidden', '不能恢复产品版本')
    throw error
  }
}
