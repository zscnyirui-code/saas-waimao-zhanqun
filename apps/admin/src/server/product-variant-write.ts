// /products/variants 的型号新增、修改、删除（B4-03）。价格不在这里。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from '@/server/session'

export const variantSchema = z.strictObject({
  modelNo: z.string().trim().min(1).max(100),
  sku: z.string().trim().min(1).max(100).nullable(),
  optionValues: z.record(z.string().regex(/^[a-z][a-z0-9_]{1,63}$/), z.string().trim().min(1).max(200)),
})
export type VariantInput = z.infer<typeof variantSchema>

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

/** 有产品写权限，且产品属于本租户（锁住，避免序号并发撞车） */
async function requireWritableProduct(tx: Tx, productId: string): Promise<void> {
  const allowed = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
  if (allowed.rows[0]?.allowed !== true) throw new AppError('forbidden', 'insufficient permission to change variants')
  const product = await tx.query(`SELECT 1 FROM product WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [productId])
  if (!product.rows.length) throw new AppError('not_found', 'product not found')
}

const audit = (tx: Tx, action: 'create' | 'update' | 'delete', productId: string, variantId: string) =>
  tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'PRODUCT', $2::uuid, jsonb_build_object('variantId', $3::text))`,
    [`product.variant.${action}`, productId, variantId],
  )

export async function createMerchantProductVariant(db: Db, session: AdminSession, productId: string, input: VariantInput) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requireWritableProduct(tx, productId)
    const res = await tx.query<{ id: string }>(
      `INSERT INTO product_variant (tenant_id, product_id, model_no, sku, option_values, sort_order)
       SELECT app_tenant_id(), $1::uuid, $2, $3, $4::jsonb, coalesce(max(sort_order) + 1, 0)
         FROM product_variant WHERE tenant_id = app_tenant_id() AND product_id = $1::uuid
       RETURNING id`,
      [productId, input.modelNo, input.sku, JSON.stringify(input.optionValues)],
    )
    const id = res.rows[0]?.id ?? ''
    await audit(tx, 'create', productId, id)
    return { id }
  })
}

export async function updateMerchantProductVariant(db: Db, session: AdminSession, productId: string, variantId: string, input: VariantInput) {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requireWritableProduct(tx, productId)
    const res = await tx.query(
      `UPDATE product_variant SET model_no = $3, sku = $4, option_values = $5::jsonb
        WHERE tenant_id = app_tenant_id() AND product_id = $1::uuid AND id = $2::uuid RETURNING id`,
      [productId, variantId, input.modelNo, input.sku, JSON.stringify(input.optionValues)],
    )
    if (!res.rows.length) throw new AppError('not_found', 'variant not found')
    await audit(tx, 'update', productId, variantId)
  })
}

export async function deleteMerchantProductVariant(db: Db, session: AdminSession, productId: string, variantId: string): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requireWritableProduct(tx, productId)
    const res = await tx.query(`DELETE FROM product_variant WHERE tenant_id = app_tenant_id() AND product_id = $1::uuid AND id = $2::uuid RETURNING id`, [
      productId,
      variantId,
    ])
    if (!res.rows.length) throw new AppError('not_found', 'variant not found')
    await audit(tx, 'delete', productId, variantId)
  })
}
