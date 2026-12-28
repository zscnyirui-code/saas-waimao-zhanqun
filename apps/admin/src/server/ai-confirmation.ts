// A model-written text is used only after a member says they checked it. The program knows a text may be model-written from
// the audit entry of the drafting call, so a request that leaves out the confirmation is refused, not trusted.
import type { Tx } from '@platform/db'

export const AI_CHECK_KEY = 'ai_check'

export function aiCheckItem(locale: string | null | undefined) {
  return {
    key: AI_CHECK_KEY,
    kind: 'OTHER' as const,
    label: locale === 'zh-CN' ? '请逐句核对 AI 写的内容' : 'Read every sentence the AI wrote',
  }
}

/**
 * A model drafted a reply for this inquiry and no tick has covered that call. A tick ("inquiry.ai_reply_checked") covers
 * the calls before it, except another member's later one: one's own draft takes one's own tick.
 */
export async function replyNeedsAiCheck(tx: Tx, inquiryId: string): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM audit_log a
        WHERE a.tenant_id = app_tenant_id() AND a.action = 'inquiry.ai_reply_drafted' AND a.target_id = $1::uuid
          AND NOT EXISTS (SELECT 1 FROM audit_log k
                WHERE k.tenant_id = a.tenant_id AND k.target_id = a.target_id AND k.created_at >= a.created_at
                  -- my own call needs my tick (or my word that I did not take the text); a colleague's may be covered by
                  -- whoever read the text
                  AND ((k.action = 'inquiry.ai_reply_checked' AND (k.actor_id = a.actor_id OR a.actor_id IS DISTINCT FROM app_user_id()))
                    OR (k.action = 'inquiry.ai_reply_discarded' AND k.metadata->>'call' = a.id::text)))
     ) AS ok`,
    [inquiryId],
  )
  return rows[0]?.ok === true
}

/** The member saved a reply of this inquiry saying they read every sentence */
export async function recordReplyCheck(tx: Tx, userId: string, inquiryId: string) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES (app_tenant_id(), 'USER', $1::uuid, 'inquiry.ai_reply_checked', 'INQUIRY', $2::uuid)`,
    [userId, inquiryId],
  )
}

/** A model drafted or translated this language of the product after the saved text last changed */
export async function productCopyNeedsAiCheck(tx: Tx, productId: string, locale: string): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>(
    // a member who may not save gets the save's own refusal, not this one
    `SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AND EXISTS (
       SELECT 1 FROM audit_log a
        WHERE a.tenant_id = app_tenant_id() AND a.action IN ('product.ai_copy_drafted', 'product.ai_copy_translated')
          AND a.target_id = $1::uuid AND a.metadata->>'locale' = $2
          AND NOT EXISTS (SELECT 1 FROM audit_log k
                WHERE k.tenant_id = a.tenant_id AND k.target_id = a.target_id AND k.metadata->>'locale' = $2 AND k.created_at >= a.created_at
                  AND ((k.action = 'product.ai_copy_checked' AND (k.actor_id = a.actor_id OR a.actor_id IS DISTINCT FROM app_user_id()))
                    OR (k.action = 'product.ai_copy_discarded' AND k.metadata->>'call' = a.id::text)))
          -- restoring an old revision rewrites the saved text without anyone having checked the model's
          AND (a.created_at > coalesce(
              (SELECT c.updated_at FROM product_copy c WHERE c.tenant_id = a.tenant_id AND c.product_id = $1::uuid AND c.locale = $2), '-infinity')
            OR EXISTS (SELECT 1 FROM product_revision r
              WHERE r.tenant_id = a.tenant_id AND r.product_id = $1::uuid AND r.restored_from_revision IS NOT NULL AND r.created_at > a.created_at))
     ) AS ok`,
    [productId, locale],
  )
  return rows[0]?.ok === true
}

/** The member saved this language saying they checked it */
export async function recordProductCopyCheck(tx: Tx, session: { tenantId: string; userId: string }, productId: string, locale: string) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', $1::uuid, 'product.ai_copy_checked', 'PRODUCT', $2::uuid, jsonb_build_object('locale', $3::text))`,
    [session.userId, productId, locale],
  )
}

/** The member turned the model's reply down and keeps their own text: their latest call, and only that one, asks for no tick */
export async function recordReplyDiscard(tx: Tx, userId: string, inquiryId: string) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     SELECT app_tenant_id(), 'USER', $1::uuid, 'inquiry.ai_reply_discarded', 'INQUIRY', $2::uuid, jsonb_build_object('call', a.id::text)
       FROM audit_log a
      WHERE a.tenant_id = app_tenant_id() AND a.action = 'inquiry.ai_reply_drafted' AND a.target_id = $2::uuid AND a.actor_id = $1::uuid
      ORDER BY a.created_at DESC LIMIT 1`,
    [userId, inquiryId],
  )
}

/** The same for one language of a product's text */
export async function recordProductCopyDiscard(tx: Tx, userId: string, productId: string, locale: string) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     SELECT app_tenant_id(), 'USER', $1::uuid, 'product.ai_copy_discarded', 'PRODUCT', $2::uuid,
            jsonb_build_object('locale', $3::text, 'call', a.id::text)
       FROM audit_log a
      WHERE a.tenant_id = app_tenant_id() AND a.action IN ('product.ai_copy_drafted', 'product.ai_copy_translated')
        AND a.target_id = $2::uuid AND a.actor_id = $1::uuid AND a.metadata->>'locale' = $3
      ORDER BY a.created_at DESC LIMIT 1`,
    [userId, productId, locale],
  )
}
