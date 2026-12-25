import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

export type DeleteMerchantProductResult =
  | {
      readonly ok: true
      readonly deletedId: string
    }
  | {
      readonly ok: false
      readonly status: 403 | 404 | 409
      readonly code: 'forbidden' | 'not_found' | 'conflict'
      readonly reason?: 'product_active' | 'referenced_by_quote' | 'referenced_by_inquiry' | 'referenced_by_social_post'
    }

export async function deleteMerchantProductInPg(db: Db, session: AdminSession, productId: string): Promise<DeleteMerchantProductResult> {
  return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const permRes = await tx.query<{ can_write: boolean }>(
      `SELECT app_member_can(m.tenant_id, 'product.manage', 'write') AS can_write
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = $1::uuid
          AND m.user_id = $2::uuid
          AND m.status = 'ACTIVE'
          AND t.status IN ('ONBOARDING', 'ACTIVE')
        LIMIT 1`,
      [session.tenantId, session.userId],
    )
    if (permRes.rows[0]?.can_write !== true) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    const prodRes = await tx.query<{
      id: string
      sku: string | null
      slug: string
      name_zh: string
      status: 'DRAFT' | 'ACTIVE' | 'DISCONTINUED'
    }>(
      `SELECT id::text AS id, sku, slug, name_zh, status
         FROM product
        WHERE tenant_id = $1::uuid
          AND id = $2::uuid
        FOR UPDATE`,
      [session.tenantId, productId],
    )
    const prod = prodRes.rows[0]
    if (!prod) {
      return { ok: false, status: 404, code: 'not_found' }
    }

    if (prod.status === 'ACTIVE') {
      return { ok: false, status: 409, code: 'conflict', reason: 'product_active' }
    }

    const refRes = await tx.query<{
      has_quote: boolean
      has_inquiry: boolean
      has_social_post: boolean
    }>(
      `SELECT
         EXISTS (
           SELECT 1 FROM quote_line ql
            WHERE ql.tenant_id = $1::uuid
              AND ql.product_id = $2::uuid
         ) AS has_quote,
         EXISTS (
           SELECT 1 FROM inquiry i
            WHERE i.tenant_id = $1::uuid
              AND (
                $2::uuid = ANY(i.product_ids)
                OR EXISTS (
                  SELECT 1 FROM inquiry_item t
                   WHERE t.tenant_id = i.tenant_id
                     AND t.inquiry_id = i.id
                     AND t.product_id = $2::uuid
                )
              )
         ) AS has_inquiry,
         EXISTS (
           SELECT 1 FROM social_post sp
            WHERE sp.tenant_id = $1::uuid
              AND sp.product_id = $2::uuid
         ) AS has_social_post`,
      [session.tenantId, productId],
    )
    const refs = refRes.rows[0]
    if (refs?.has_quote) {
      return { ok: false, status: 409, code: 'conflict', reason: 'referenced_by_quote' }
    }
    if (refs?.has_inquiry) {
      return { ok: false, status: 409, code: 'conflict', reason: 'referenced_by_inquiry' }
    }
    if (refs?.has_social_post) {
      return { ok: false, status: 409, code: 'conflict', reason: 'referenced_by_social_post' }
    }

    await tx.query('DELETE FROM product WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, productId])

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, 'product.deleted', 'product', $3::uuid, $4::jsonb)`,
      [
        session.tenantId,
        session.userId,
        productId,
        JSON.stringify({
          slug: prod.slug,
          sku: prod.sku,
          previousStatus: prod.status,
        }),
      ],
    )

    return { ok: true, deletedId: prod.id }
  })
}
