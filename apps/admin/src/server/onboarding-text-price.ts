// ADMIN #67: the merchant price of the platform's text model in the published price list that applies now.
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

export interface TextPrice {
  readonly version: number
  readonly inputUsdMicrosPerMtok: number
  readonly outputUsdMicrosPerMtok: number
}

export async function readPublishedTextPrice(db: Db, session: AdminSession): Promise<TextPrice | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ version: number; input: string; output: string }>(
      `SELECT l.version, i.input_price_per_mtok_micros::text AS input, i.output_price_per_mtok_micros::text AS output
         FROM price_list l JOIN price_item i ON i.price_list_id = l.id
        WHERE l.id = a5_price_list_in_effect(now()) AND i.code = 'platform-text-v1' AND i.unit = 'TOKEN'`,
    )
    const row = res.rows[0]
    return row ? { version: row.version, inputUsdMicrosPerMtok: Number(row.input), outputUsdMicrosPerMtok: Number(row.output) } : null
  })
}
