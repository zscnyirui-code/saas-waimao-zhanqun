// D2-02 / D2-08 / A2-02 / A2-06. Tenant and user come from the authenticated member session.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export type OwnInquiryFormQuantity = {
  readonly entryKind: 'CONTACT_FORM'
  readonly quantity: number
}

export type OwnInquiryMessage = {
  readonly id: string
  readonly message: string
  readonly formQuantity?: OwnInquiryFormQuantity
}

type OwnInquiryMessageRow =
  | { readonly id: null }
  | {
      readonly id: string
      readonly message: string
      readonly channel: string
      readonly intakeEntryKind: string | null
      readonly intakeRequestedQuantityText: string | null
      readonly isUnbound: boolean
    }

const denied = () => new AppError('forbidden', 'inquiry view and reply access required')

/**
 * Extract whitelisted procurement quantity and form source strictly for normal,
 * non-test, non-spam, unbound WEB_FORM + CONTACT_FORM inquiries.
 * Returns null when any condition fails or when the saved JSON number is not finite and > 0.
 */
export function extractUnboundContactFormQuantity(row: {
  readonly channel: string
  readonly status?: string
  readonly isTest?: boolean
  readonly intakeEntryKind: string | null
  readonly intakeRequestedQuantityText: string | null
  readonly isUnbound: boolean
}): OwnInquiryFormQuantity | null {
  if (row.isTest === true) return null
  if (row.status === 'SPAM') return null
  if (row.channel !== 'WEB_FORM') return null
  if (row.intakeEntryKind !== 'CONTACT_FORM') return null
  if (!row.isUnbound) return null
  if (typeof row.intakeRequestedQuantityText !== 'string' || row.intakeRequestedQuantityText.length === 0) return null
  const quantity = Number(row.intakeRequestedQuantityText)
  if (!Number.isFinite(quantity) || quantity <= 0) return null
  return { entryKind: 'CONTACT_FORM', quantity }
}

/** Original buyer text is for the current assignee preparing a reply, not everyone who can see a summary. */
export async function getOwnInquiryMessageInDb(db: Db, tenantId: string, userId: string, inquiryId: string): Promise<OwnInquiryMessage | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // One snapshot: no row means permission denied; a NULL inquiry means no matching assignment.
      const { rows } = await tx.query<OwnInquiryMessageRow>(
        `SELECT i.id,
                i.message,
                i.channel,
                i.intake_signals->>'entryKind' AS "intakeEntryKind",
                CASE
                  WHEN jsonb_typeof(i.intake_signals->'requestedQuantity') = 'number'
                  THEN i.intake_signals->>'requestedQuantity'
                  ELSE NULL
                END AS "intakeRequestedQuantityText",
                (
                  COALESCE(cardinality(i.viewed_product_ids), 0) = 0
                  AND COALESCE(cardinality(i.product_ids), 0) = 0
                  AND NOT EXISTS (
                    SELECT 1
                      FROM inquiry_item it
                     WHERE it.tenant_id = i.tenant_id
                       AND it.inquiry_id = i.id
                  )
                ) AS "isUnbound"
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
      const formQuantity = extractUnboundContactFormQuantity(row)
      return formQuantity ? { id: row.id, message: row.message, formQuantity } : { id: row.id, message: row.message }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
