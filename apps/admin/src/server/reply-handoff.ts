// D3-04：复制回复，或在商户自己的邮件客户端里打开。走这条路的草稿同样算已发出（0540：定稿不改），平台不排任何代发邮件。
// D3-02：正文里还留着 [TBD] / [待确认] 的回复不能交给买家，平台代发和自带邮箱两条路都查。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import { isValidUuid } from '@/server/api-http'
import type { AdminSession } from '@/server/session'

export const replyHandoffSchema = z.strictObject({
  draftId: z.string().refine(isValidUuid),
  via: z.enum(['COPY', 'MAILTO']),
})

const OPEN_MARK_RE = /\[(TBD|待确认)\]/i
export const hasOpenMark = (subject: string | null, body: string) => OPEN_MARK_RE.test(`${subject ?? ''}\n${body}`)

/** The member may reply to this inquiry: the same rule as the platform send. */
const MAY_REPLY_SQL = `SELECT i.status, app_member_can(app_tenant_id(), 'inquiry.reply', 'write')
              AND (m.role <> 'SALES' OR NOT t.sales_sees_own_inquiries_only OR i.assignee_id = app_user_id()) AS may_reply
         FROM inquiry i
         JOIN tenant t ON t.id = i.tenant_id AND t.status IN ('ONBOARDING', 'ACTIVE')
         JOIN membership m ON m.tenant_id = i.tenant_id AND m.user_id = app_user_id() AND m.status = 'ACTIVE'
        WHERE i.tenant_id = app_tenant_id() AND i.id = $1::uuid AND i.is_test = false`

const DRAFT_SQL = `SELECT status, sent_via, subject, body, pending_fields
         FROM reply_draft
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND inquiry_id = $2::uuid`

interface DraftRow {
  status: string
  sent_via: string | null
  subject: string | null
  body: string
  pending_fields: unknown
}

export async function handOffMerchantInquiryReply(
  db: Db,
  session: AdminSession,
  inquiryId: string,
  input: z.infer<typeof replyHandoffSchema>,
): Promise<{ readonly draft: { readonly id: string; readonly status: 'SENT'; readonly sentVia: string } }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const inquiry = (await tx.query<{ status: string; may_reply: boolean }>(`${MAY_REPLY_SQL} FOR UPDATE OF i`, [inquiryId])).rows[0]
    if (!inquiry) throw new AppError('not_found', 'inquiry not found')
    if (!inquiry.may_reply) throw new AppError('forbidden', 'insufficient permission to send inquiry reply')

    const draft = (await tx.query<DraftRow>(`${DRAFT_SQL} FOR UPDATE`, [input.draftId, inquiryId])).rows[0]
    if (!draft) throw new AppError('not_found', 'reply draft not found')
    // pressing copy or the mail link again records nothing twice
    if (draft.status === 'SENT' && draft.sent_via !== 'PLATFORM') {
      return { draft: { id: input.draftId, status: 'SENT' as const, sentVia: draft.sent_via ?? input.via } }
    }
    if (draft.status !== 'DRAFT') throw new AppError('conflict', 'reply draft has already been sent or discarded')
    if ((Array.isArray(draft.pending_fields) && draft.pending_fields.length > 0) || hasOpenMark(draft.subject, draft.body)) {
      throw new AppError('conflict', 'unresolved pending commercial fields must be completed before sending')
    }

    await tx.query(
      `UPDATE reply_draft SET status = 'SENT', sent_via = $2, sent_by = app_user_id()
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [input.draftId, input.via],
    )
    await tx.query(
      `UPDATE inquiry
          SET status = CASE WHEN status = 'NEW' THEN 'IN_PROGRESS' ELSE status END,
              first_replied_at = coalesce(first_replied_at, now())
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [inquiryId],
    )
    await tx.query(
      `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
       VALUES (app_tenant_id(), $1::uuid, 'USER', app_user_id(), 'REPLY_SENT', jsonb_build_object('replyDraftId', $2::text, 'mode', $3::text))`,
      [inquiryId, input.draftId, input.via],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'inquiry.reply_handoff', 'REPLY_DRAFT', $1::uuid,
         jsonb_build_object('inquiryId', $2::text, 'via', $3::text))`,
      [input.draftId, inquiryId, input.via],
    )
    return { draft: { id: input.draftId, status: 'SENT' as const, sentVia: input.via } }
  })
}
