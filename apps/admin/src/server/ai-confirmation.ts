// A model-written text is used only after a member says they checked it. The program knows a text may be model-written from
// the audit entry of the drafting call, so a request that leaves out the confirmation is refused, not trusted.
import type { Tx } from '@platform/db'

export const AI_CHECK_KEY = 'ai_check'

export function aiCheckItem(locale: string | null | undefined) {
  return {
    key: AI_CHECK_KEY,
    kind: 'OTHER' as const,
    label: locale === 'zh-CN' ? '我已核对价格、条款和证书' : 'I have checked prices, terms and certificates',
  }
}

/** A reply was drafted by a model for this inquiry since the last reply that was sent */
export async function replyNeedsAiCheck(tx: Tx, inquiryId: string): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM audit_log a
        WHERE a.tenant_id = app_tenant_id() AND a.action = 'inquiry.ai_reply_drafted' AND a.target_id = $1::uuid
          AND a.created_at > coalesce((SELECT max(d.sent_at) FROM reply_draft d WHERE d.tenant_id = a.tenant_id AND d.inquiry_id = $1::uuid), '-infinity')
     ) AS ok`,
    [inquiryId],
  )
  return rows[0]?.ok === true
}

/** A model drafted or translated this language of the product after the saved text last changed */
export async function productCopyNeedsAiCheck(tx: Tx, productId: string, locale: string): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>(
    // a member who may not save gets the save's own refusal, not this one
    `SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AND EXISTS (
       SELECT 1 FROM audit_log a
        WHERE a.tenant_id = app_tenant_id() AND a.action IN ('product.ai_copy_drafted', 'product.ai_copy_translated')
          AND a.target_id = $1::uuid AND a.metadata->>'locale' = $2
          AND a.created_at > coalesce(
            (SELECT c.updated_at FROM product_copy c WHERE c.tenant_id = a.tenant_id AND c.product_id = $1::uuid AND c.locale = $2), '-infinity')
     ) AS ok`,
    [productId, locale],
  )
  return rows[0]?.ok === true
}
