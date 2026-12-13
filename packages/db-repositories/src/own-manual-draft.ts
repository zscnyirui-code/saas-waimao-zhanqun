// D3-01 / A2-02 / A2-06: create only, never approve, enqueue or send.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

interface ManualDraftInput {
  readonly inquiryId: string
  readonly language: string
  readonly subject?: string | null
  readonly body: string
  readonly idempotencyKey: string
}

type DraftReceipt = { id: string; status: 'DRAFT' }

// PostgreSQL length(text) counts code points. Do not silently replace invalid UTF-16 on the way to UTF-8.
function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= 2 * limit && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value) && [...value].length <= limit
}

const denied = () => new AppError('forbidden', 'manual reply draft access required')

/** Tenant and user come from the authenticated session. Preserve the author's literal text, including whitespace. */
export async function saveOwnManualDraftInDb(db: Db, tenantId: string, userId: string, input: ManualDraftInput): Promise<DraftReceipt> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(input?.inquiryId, 'inquiryId')
  const { language, subject = null, body, idempotencyKey } = input
  if (
    typeof language !== 'string' ||
    !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language) ||
    (subject !== null && !validText(subject, 500)) ||
    !validText(body, 20000) ||
    !body.trim() ||
    typeof idempotencyKey !== 'string' ||
    !/^[A-Za-z0-9_.:-]{16,128}$/.test(idempotencyKey)
  ) {
    throw new AppError('invalid_input', 'invalid manual reply draft')
  }

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
      // Stabilize the assignment and membership even on retries. Broader inbox visibility never authorizes writing for a colleague.
      const assigned = await tx.query(
        `SELECT 1 FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING') AND NOT i.is_test AND i.status <> 'SPAM'
          FOR SHARE OF t, m, i`,
        [tenant, user, inquiry],
      )
      if (!assigned.rows.length) throw denied()
      // Use a fresh snapshot after any wait for the member's current role.
      const permission = await tx.query<{ allowed: boolean }>(
        `SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AND app_member_can($1::uuid, 'inquiry.reply', 'write') AS allowed`,
        [tenant],
      )
      if (!permission.rows[0]?.allowed) throw denied()

      const values = [tenant, inquiry, user, language, subject, body, idempotencyKey]
      const inserted = await tx.query<DraftReceipt>(
        `INSERT INTO reply_draft (tenant_id, inquiry_id, created_by, language, subject, body, idempotency_key, author_type, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'USER', 'DRAFT')
         ON CONFLICT ON CONSTRAINT reply_draft_idempotency_uq DO NOTHING
         RETURNING id, status`,
        values,
      )
      const draft = inserted.rows[0]
      if (draft) {
        await insertAuditLog(tx, {
          tenantId: tenant,
          actor: { type: 'USER', id: user },
          action: 'reply_draft.create',
          targetType: 'REPLY_DRAFT',
          targetId: draft.id,
          metadata: {},
        })
        return draft
      }

      // A separate READ COMMITTED statement sees a concurrent winner without touching its row or returning private fields.
      const replay = await tx.query<DraftReceipt>(
        `SELECT id, status FROM reply_draft
          WHERE tenant_id = $1 AND inquiry_id = $2 AND created_by = $3 AND language = $4
            AND subject IS NOT DISTINCT FROM $5 AND body = $6 AND idempotency_key = $7
            AND author_type = 'USER' AND status = 'DRAFT' AND template_id IS NULL AND tone IS NULL
            AND translation IS NULL AND translation_locale IS NULL AND attachments = '[]'::jsonb AND pending_fields = '[]'::jsonb
            AND sent_via IS NULL AND sent_by IS NULL AND sent_at IS NULL
          FOR SHARE`,
        values,
      )
      if (!replay.rows[0]) throw new AppError('conflict', 'draft key already used')
      return replay.rows[0]
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
