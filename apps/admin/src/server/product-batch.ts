import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from './session'

const title = z.string().trim().min(1).max(200)

/** The qualified rows of the batch preflight panel (B4-09). The pack code and score stay on the client. */
export const batchPublishSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        sku: z.string().trim().min(1).max(120),
        modelNo: z.string().trim().min(1).max(120).nullable(),
        nameZh: title,
        slug: z
          .string()
          .max(120)
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        packCode: z.string().max(60),
        status: z.literal('ACTIVE'),
        score: z.number(),
        copyPreview: z.strictObject({ en: title, 'zh-CN': title.nullable(), 'zh-TW': title.nullable() }),
      }),
    )
    .min(1)
    .max(200),
})

/** All rows or none: an existing SKU or slug refuses the whole batch. */
export function publishProductBatch(db: Db, session: AdminSession, input: z.infer<typeof batchPublishSchema>) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to publish products')
    for (const item of input.items) {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status)
         VALUES (app_tenant_id(), $1, $2, $3, $4, 'ACTIVE') ON CONFLICT DO NOTHING RETURNING id`,
        [item.sku, item.modelNo, item.nameZh, item.slug],
      )
      const id = inserted.rows[0]?.id
      if (!id) throw new AppError('conflict', 'product slug or sku already exists')
      for (const [locale, text] of Object.entries(item.copyPreview)) {
        if (!text) continue
        await tx.query(
          `INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type, edited_by)
           VALUES (app_tenant_id(), $1::uuid, $2, $3, 'USER', app_user_id())`,
          [id, locale, text],
        )
      }
      await tx.query(
        `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id)
         VALUES (app_tenant_id(), $1::uuid, 1, jsonb_build_object('nameZh', $2::text, 'slug', $3::text, 'status', 'ACTIVE'), 'USER', app_user_id())`,
        [id, item.nameZh, item.slug],
      )
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES (app_tenant_id(), 'USER', app_user_id(), 'product.create', 'PRODUCT', $1::uuid, jsonb_build_object('slug', $2::text, 'source', 'batch'))`,
        [id, item.slug],
      )
    }
    return { publishedCount: input.items.length }
  })
}
