// D1-DETAIL-PRODUCT-CONTEXT / D2-02: Authorized merchant readback of server-verified product context bound to an inquiry.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export type OwnInquiryProductContext = {
  readonly inquiryId: string
  readonly viewedProductIds: readonly string[]
}

type OwnInquiryProductContextRow =
  | { readonly id: null }
  | {
      readonly id: string
      readonly viewedProductIds: string[] | null
    }

const denied = () => new AppError('forbidden', 'inquiry view and reply access required')

/** Tenant and user must come from the authenticated member session. */
export async function getOwnInquiryProductContextInDb(db: Db, tenantId: string, userId: string, inquiryId: string): Promise<OwnInquiryProductContext | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // One snapshot: no row means permission denied; NULL inquiry means not assigned/visible.
      const { rows } = await tx.query<OwnInquiryProductContextRow>(
        `SELECT i.id, i.viewed_product_ids AS "viewedProductIds"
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
      if (row.id === null) return null
      return {
        inquiryId: row.id,
        viewedProductIds: Array.isArray(row.viewedProductIds) ? row.viewedProductIds.map((pid) => pid.toLowerCase()) : [],
      }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
