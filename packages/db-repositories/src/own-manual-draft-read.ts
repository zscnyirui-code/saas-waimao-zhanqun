// D3-01/04, A2-02/06. Tenant and user IDs come from the authenticated member session.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface OwnManualDraft {
  readonly id: string
  readonly language: string
  readonly subject: string | null
  readonly body: string
}

const denied = () => new AppError('forbidden', 'manual reply draft access required')

/** Reopen one known draft. Team visibility does not grant access to a colleague's unsent text. */
export async function getOwnManualDraftInDb(db: Db, tenantId: string, userId: string, inquiryId: string, draftId: string): Promise<OwnManualDraft | null> {
  return readOwnManualDraft(db, tenantId, userId, inquiryId, { draftId })
}

/** Resume by inquiry after reconnecting, without requiring a cached draft ID. */
export async function getLatestOwnManualDraftInDb(db: Db, tenantId: string, userId: string, inquiryId: string): Promise<OwnManualDraft | null> {
  return readOwnManualDraft(db, tenantId, userId, inquiryId, 'latest')
}

async function readOwnManualDraft(
  db: Db,
  tenantId: string,
  userId: string,
  inquiryId: string,
  selection: 'latest' | { draftId: string },
): Promise<OwnManualDraft | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')
  const draft = selection === 'latest' ? null : assertUuidInput(selection.draftId, 'draftId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // A single snapshot distinguishes denied access (no member row) from an unavailable draft (null id).
      const { rows } = await tx.query<OwnManualDraft | { id: null }>(
        `SELECT d.id, d.language, d.subject, d.body
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
             AND NOT i.is_test AND i.status <> 'SPAM'
           LEFT JOIN reply_draft d ON d.tenant_id = i.tenant_id AND d.inquiry_id = i.id
             AND ($4::uuid IS NULL OR d.id = $4)
             AND d.created_by = m.user_id AND d.author_type = 'USER' AND d.status = 'DRAFT'
             AND d.template_id IS NULL AND d.tone IS NULL AND d.translation IS NULL AND d.translation_locale IS NULL
             AND d.attachments = '[]'::jsonb AND d.pending_fields = '[]'::jsonb
             AND d.sent_via IS NULL AND d.sent_by IS NULL AND d.sent_at IS NULL
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
            AND app_member_can(t.id, 'inquiry.view', 'read') AND app_member_can(t.id, 'inquiry.reply', 'write')
          ORDER BY d.created_at DESC, d.id ASC
          LIMIT 1`,
        [tenant, user, inquiry, draft],
      )
      const row = rows[0]
      if (!row) throw denied()
      return row.id === null ? null : row
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
