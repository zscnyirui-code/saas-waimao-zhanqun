// D3-01 / D3-06: discard a reviewed snapshot, never approve, send or delete.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

interface DiscardInput {
  readonly inquiryId: string
  readonly draftId: string
  readonly expectedLanguage: string
  readonly expectedSubject: string | null
  readonly expectedBody: string
}

type DiscardReceipt = { id: string; status: 'DISCARDED' }
const denied = () => new AppError('forbidden', 'manual reply draft access required')

// Match the creation limits in PostgreSQL code points, without normalizing the text.
function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= 2 * limit && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value) && [...value].length <= limit
}

/** Tenant and user come from the authenticated session. Even retries require the current assignment and original author. */
export async function discardOwnManualDraftInDb(db: Db, tenantId: string, userId: string, input: DiscardInput): Promise<DiscardReceipt> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(input?.inquiryId, 'inquiryId')
  const draft = assertUuidInput(input.draftId, 'draftId')
  const { expectedLanguage: language, expectedSubject: subject, expectedBody: body } = input
  if (
    typeof language !== 'string' ||
    !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language) ||
    (subject !== null && !validText(subject, 500)) ||
    !validText(body, 20000) ||
    !body.trim()
  ) {
    throw new AppError('invalid_input', 'invalid manual draft snapshot')
  }

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
      const assigned = await tx.query(
        `SELECT 1 FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING') AND NOT i.is_test AND i.status <> 'SPAM'
          FOR SHARE OF t, m, i`,
        [tenant, user, inquiry],
      )
      if (!assigned.rows.length) throw denied()

      // Recheck permissions after any membership lock wait. Compare literally in SQL without returning draft text.
      const ids = [tenant, user, inquiry, draft]
      const { rows } = await tx.query<{ status: 'DRAFT' | 'DISCARDED'; matches: boolean }>(
        `SELECT status, (language COLLATE "C" = $5 AND subject COLLATE "C" IS NOT DISTINCT FROM $6 AND body COLLATE "C" = $7) AS matches
           FROM reply_draft
          WHERE tenant_id = $1 AND created_by = $2 AND inquiry_id = $3 AND id = $4
            AND app_member_can($1, 'inquiry.view', 'read') AND app_member_can($1, 'inquiry.reply', 'write')
            AND author_type = 'USER' AND status IN ('DRAFT', 'DISCARDED') AND template_id IS NULL AND tone IS NULL
            AND translation IS NULL AND translation_locale IS NULL AND attachments = '[]'::jsonb AND pending_fields = '[]'::jsonb
            AND sent_via IS NULL AND sent_by IS NULL AND sent_at IS NULL
          FOR NO KEY UPDATE`,
        [...ids, language, subject, body],
      )
      const current = rows[0]
      if (!current) throw denied()
      if (!current.matches) throw new AppError('conflict', 'manual draft changed')
      if (current.status === 'DISCARDED') return { id: draft, status: 'DISCARDED' }

      const updated = await tx.query<DiscardReceipt>(
        `UPDATE reply_draft SET status = 'DISCARDED'
          WHERE tenant_id = $1 AND created_by = $2 AND inquiry_id = $3 AND id = $4 AND status = 'DRAFT'
          RETURNING id, status`,
        ids,
      )
      const receipt = updated.rows[0]
      if (!receipt) throw new AppError('internal', 'manual draft not discarded')
      await insertAuditLog(tx, {
        tenantId: tenant,
        actor: { type: 'USER', id: user },
        action: 'reply_draft.discard',
        targetType: 'REPLY_DRAFT',
        targetId: draft,
        metadata: {},
      })
      return receipt
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
