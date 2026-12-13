// D2-02 / D2-08 / A2-02 / A2-06. Tenant and user come from the authenticated member session.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

type OwnInquiryMessage = { readonly id: string; readonly message: string }
const denied = () => new AppError('forbidden', 'inquiry view and reply access required')

/** Original buyer text is for the current assignee preparing a reply, not everyone who can see a summary. */
export async function getOwnInquiryMessageInDb(db: Db, tenantId: string, userId: string, inquiryId: string): Promise<OwnInquiryMessage | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // One snapshot: no row means permission denied; a NULL inquiry means no matching assignment.
      const { rows } = await tx.query<OwnInquiryMessage | { id: null }>(
        `SELECT i.id, i.message
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
             AND NOT i.is_test AND i.status <> 'SPAM'
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
            AND app_member_can(t.id, 'inquiry.view', 'read')
            AND app_member_can(t.id, 'inquiry.reply', 'write')`,
        [tenant, user, inquiry],
      )
      const row = rows[0]
      if (!row) throw denied()
      return row.id === null ? null : { id: row.id, message: row.message }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
