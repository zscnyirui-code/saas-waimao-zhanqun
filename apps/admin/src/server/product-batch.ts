import { AppError, factValueSchema } from '@platform/core'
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
        facts: z
          .array(z.strictObject({ attributeKey: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/), value: factValueSchema }))
          .max(30)
          .optional(),
        evidenceRef: z.string().trim().min(1).max(200).optional(),
      }),
    )
    .min(1)
    .max(200),
  categoryId: z.uuid().optional(),
})

/** All rows or none: an existing SKU or slug refuses the whole batch. Rows are stored as drafts: their specs are not confirmed yet. */
export function publishProductBatch(db: Db, session: AdminSession, input: z.infer<typeof batchPublishSchema>) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to publish products')
    if (input.items.some((item) => item.facts?.length)) {
      const ledger = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
      if (!ledger.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to write the fact ledger')
    }
    if (input.categoryId) {
      const cat = await tx.query(`SELECT 1 FROM product_category WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [input.categoryId])
      if (!cat.rows.length) throw new AppError('not_found', 'category not found')
    }
    // name the rows that are already there, so that the others can still be saved
    const taken = await tx.query<{ sku: string | null; slug: string }>(
      `SELECT sku, slug FROM product WHERE tenant_id = app_tenant_id() AND (sku = ANY($1::text[]) OR slug = ANY($2::text[]))`,
      [input.items.map((item) => item.sku), input.items.map((item) => item.slug)],
    )
    if (taken.rows.length > 0) {
      const skus = new Set(taken.rows.map((row) => row.sku))
      const slugs = new Set(taken.rows.map((row) => row.slug))
      const existing = input.items.flatMap((item) =>
        skus.has(item.sku) || slugs.has(item.slug) ? [{ sku: item.sku, ...(skus.has(item.sku) ? {} : { slug: item.slug }) }] : [],
      )
      throw new AppError('conflict', 'product slug or sku already exists', { existing })
    }
    for (const item of input.items) {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status, category_id)
         VALUES (app_tenant_id(), $1, $2, $3, $4, 'DRAFT', $5::uuid) ON CONFLICT DO NOTHING RETURNING id`,
        [item.sku, item.modelNo, item.nameZh, item.slug, input.categoryId ?? null],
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
      // 与单品建档一样：规格只进事实账本的草稿，人确认后才对外展示
      for (const { attributeKey, value } of item.facts ?? []) {
        await tx.query(
          `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, status, source_quote)
           VALUES (app_tenant_id(), 'PRODUCT', $1::uuid, $2, $3::jsonb, $4, 'OWNER_INPUT', 'DRAFT', $5)`,
          [id, attributeKey, JSON.stringify(value), 'unit' in value ? (value.unit ?? null) : null, item.evidenceRef ?? null],
        )
      }
      await tx.query(
        `INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id)
         VALUES (app_tenant_id(), $1::uuid, 1, jsonb_build_object('nameZh', $2::text, 'slug', $3::text, 'status', 'DRAFT'), 'USER', app_user_id())`,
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
