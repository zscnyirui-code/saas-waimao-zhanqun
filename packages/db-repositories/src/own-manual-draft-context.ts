// D2-02/09, D3-01/04, A2-02/06. Only the current assignee's selected manual draft and its original inquiry.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'
import type { OwnManualDraft } from './own-manual-draft-read.ts'

export interface OwnManualDraftContext {
  readonly inquiry: { readonly id: string; readonly message: string }
  readonly draft: OwnManualDraft
}

type ContextRow = { id: null } | (OwnManualDraft & { inquiry_id: string; message: string })
const denied = () => new AppError('forbidden', 'manual reply draft access required')

/** Tenant and user IDs come from the authenticated member session. Neither document is returned alone. */
export async function getOwnManualDraftContextInDb(
  db: Db,
  tenantId: string,
  userId: string,
  inquiryId: string,
  draftId: string,
): Promise<OwnManualDraftContext | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')
  const draft = assertUuidInput(draftId, 'draftId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Join the pair before the outer join: an authorized miss has no text even in the SQL result.
      const { rows } = await tx.query<ContextRow>(
        `SELECT i.id AS inquiry_id, i.message, d.id, d.language, d.subject, d.body
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN (
             inquiry i JOIN reply_draft d ON d.tenant_id = i.tenant_id AND d.inquiry_id = i.id AND d.id = $4
               AND d.author_type = 'USER' AND d.status = 'DRAFT'
               AND d.template_id IS NULL AND d.tone IS NULL AND d.translation IS NULL AND d.translation_locale IS NULL
               AND d.attachments = '[]'::jsonb AND d.pending_fields = '[]'::jsonb
               AND d.sent_via IS NULL AND d.sent_by IS NULL AND d.sent_at IS NULL
           ) ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id AND d.created_by = m.user_id
             AND NOT i.is_test AND i.status <> 'SPAM'
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
            AND app_member_can(t.id, 'inquiry.view', 'read') AND app_member_can(t.id, 'inquiry.reply', 'write')`,
        [tenant, user, inquiry, draft],
      )
      const row = rows[0]
      if (!row) throw denied()
      if (row.id === null) return null
      return {
        inquiry: { id: row.inquiry_id, message: row.message },
        draft: { id: row.id, language: row.language, subject: row.subject, body: row.body },
      }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
