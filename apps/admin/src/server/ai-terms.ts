// What a merchant page says about AI before money is sent: whether it is switched on here, the price a call would be
// charged at (the same rule as charging) and the recorded exchange rate of the wallet currency.

import { readTextPrice, type TextPrice } from '@/server/ai-credits'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { callableKeys, modelConfigured } from '@/server/platform-model-routing'
import type { AdminSession } from '@/server/session'

export interface AiTerms {
  readonly configured: boolean
  readonly price: TextPrice | null
  /** null while the workspace has no wallet yet */
  readonly currency: string | null
  /** 1 USD in the wallet currency, as recorded for today; null for USD or while none is recorded */
  readonly rate: { readonly value: string; readonly date: string } | null
}

export async function readAiTerms(session: AdminSession): Promise<AiTerms | null> {
  if (!process.env.DATABASE_URL || !isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return null
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const price = await readTextPrice(tx, [...(await callableKeys(tx))])
      const wallet = await tx.query<{ currency: string }>('SELECT currency FROM wallet WHERE tenant_id = $1::uuid LIMIT 1', [session.tenantId])
      const currency = wallet.rows[0]?.currency ?? null
      const rate =
        currency && currency !== 'USD'
          ? await tx.query<{ value: string; date: string }>(
              `SELECT trim_scale(rate)::text AS value, to_char(effective_date, 'YYYY-MM-DD') AS date FROM fx_rate
                WHERE quote_currency = $1 AND effective_date <= current_date ORDER BY effective_date DESC LIMIT 1`,
              [currency],
            )
          : null
      return { configured: modelConfigured(), price, currency, rate: rate?.rows[0] ?? null }
    })
  } catch {
    // The page still works without this note; it names no price it could not read
    return null
  }
}
