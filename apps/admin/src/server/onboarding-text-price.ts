// ADMIN #67: the merchant price of the text model in the published price list that applies now, by the same rule as
// charging.
import type { Db } from '@platform/db'
import { readTextPrice, type TextPrice } from '@/server/ai-credits'
import { callableKeys } from '@/server/platform-model-routing'
import type { AdminSession } from '@/server/session'

export type { TextPrice }

export async function readPublishedTextPrice(db: Db, session: AdminSession): Promise<TextPrice | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) =>
    readTextPrice(tx, [...(await callableKeys(tx))]),
  )
}
