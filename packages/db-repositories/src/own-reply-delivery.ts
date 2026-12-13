// D3-05/06/10, A2-06. Tenant and user IDs come from the authenticated member session.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface OwnReplyDelivery {
  readonly replyDraftId: string
  readonly status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'BOUNCED' | 'COMPLAINED' | 'FAILED' | 'SUPPRESSED'
  /** Handoff to the provider, not the time of approval or confirmed delivery. */
  readonly sentAtIso: string | null
}

type DeliveryRow = { reply_draft_id: null } | { reply_draft_id: string; status: OwnReplyDelivery['status']; sent_at: Date | string | null }

export async function getLatestOwnReplyDeliveryInDb(db: Db, tenantId: string, userId: string, inquiryId: string): Promise<OwnReplyDelivery | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // One snapshot for current access and the latest approval. Only authorized
      // readers get a null row for a hidden inquiry or no personally approved reply.
      const { rows } = await tx.query<DeliveryRow>(
        `SELECT o.reply_draft_id, o.status, o.sent_at
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND NOT i.is_test AND i.status <> 'SPAM'
             AND (m.role <> 'SALES' OR NOT t.sales_sees_own_inquiries_only OR i.assignee_id = m.user_id)
           LEFT JOIN outbound_message o ON o.tenant_id = i.tenant_id AND o.inquiry_id = i.id
             AND o.kind = 'REPLY' AND o.approved_by = m.user_id
          WHERE t.id = $1 AND app_member_can(t.id, 'inquiry.view', 'read')
            AND app_member_can(t.id, 'inquiry.reply', 'write')
          ORDER BY o.approved_at DESC, o.id ASC
          LIMIT 1`,
        [tenant, user, inquiry],
      )
      const row = rows[0]
      if (!row) throw new AppError('forbidden', 'reply delivery access required')
      if (row.reply_draft_id === null) return null
      return {
        replyDraftId: row.reply_draft_id,
        status: row.status,
        sentAtIso: row.sent_at === null ? null : new Date(row.sent_at).toISOString(),
      }
    })
  } catch (error) {
    // asTenant also checks active membership before entering the callback.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'reply delivery access required')
    }
    throw error
  }
}
