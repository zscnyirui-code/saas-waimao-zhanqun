// D4-02 / A2-02 / A2-05. The caller supplies tenant and user from the authenticated session.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface OwnDealEditBaseline {
  readonly id: string
  readonly expectedNextFollowUpOn: string | null
  readonly expected: { readonly amountMinor: string; readonly currency: string } | null
}

// deal_amount_has_currency guarantees that both fields are present or both NULL.
type BaselineRow = { id: string | null; day: string | null } & ({ amount: string; currency: string } | { amount: null; currency: null })

export async function listOwnDealEditBaselinesInDb(
  db: Db,
  tenantId: string,
  userId: string,
  options: { after?: string | null; limit?: number } = {},
): Promise<{ readonly items: readonly OwnDealEditBaseline[]; readonly nextCursor: string | null }> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new AppError('invalid_input', 'page options required')
  const { limit = 50, after = null } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new AppError('invalid_input', 'limit must be an integer between 1 and 50')
  const cursor = after === null ? null : assertUuidInput(after, 'after')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Match the follow-up and forecast PUT permissions in the same snapshot as the page.
      // A permitted member with no matching deals gets one NULL row; denial gets no rows.
      const { rows } = await tx.query<BaselineRow>(
        `SELECT d.id, to_char(d.next_follow_up_on::timestamp, 'YYYY-MM-DD') AS day, d.amount_minor::text AS amount, d.currency
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN deal d ON d.tenant_id = t.id AND d.owner_membership_id = m.id
             AND d.stage NOT IN ('WON', 'LOST') AND ($3::uuid IS NULL OR d.id > $3::uuid)
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING') AND app_member_can(t.id, 'inquiry.reply', 'write')
          ORDER BY d.id ASC LIMIT $4::integer`,
        [tenant, user, cursor, limit + 1],
      )
      if (!rows.length) throw new AppError('forbidden', 'deal edit access required')
      const items: OwnDealEditBaseline[] = []
      for (const row of rows.slice(0, limit)) {
        if (row.id === null) continue
        items.push({
          id: row.id,
          expectedNextFollowUpOn: row.day,
          expected: row.amount === null ? null : { amountMinor: row.amount, currency: row.currency },
        })
      }
      return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null }
    })
  } catch (error) {
    // asTenant checks membership before entering the callback.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'deal edit access required')
    }
    throw error
  }
}
