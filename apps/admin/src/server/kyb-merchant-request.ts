// A4-12: what the reviewer asked the merchant for with "more information needed": the items and the note written for
// the merchant. decision_reason is internal to the reviewers and is never read here. RLS shows the case to the owner only.
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export interface KybMerchantRequest {
  readonly items: readonly string[]
  readonly note: string | null
}

export function readKybMerchantRequest(db: Db, session: AdminSession): Promise<KybMerchantRequest | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ merchant_request: { items?: unknown; note?: unknown } | null }>(
      `SELECT merchant_request FROM kyb_case WHERE tenant_id = $1::uuid AND status IN ('NEEDS_INFO', 'REJECTED')`,
      [session.tenantId],
    )
    const request = rows[0]?.merchant_request
    if (!request) return null
    return {
      items: Array.isArray(request.items) ? request.items.filter((item): item is string => typeof item === 'string') : [],
      note: typeof request.note === 'string' && request.note ? request.note : null,
    }
  })
}
