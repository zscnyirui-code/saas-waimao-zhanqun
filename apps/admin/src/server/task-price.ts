// The published price of each metered task, for the model that would answer it now: the same route resolution and price
// rule as the call that is charged.
import type { Db, Tx } from '@platform/db'
import { readTextPrice, type TextPrice } from '@/server/ai-credits'
import { METERED_TASKS, type MeteredTask } from '@/server/metered-tasks'
import { resolveModels } from '@/server/platform-model-routing'
import type { AdminSession } from '@/server/session'

export interface TaskPrice {
  readonly task: MeteredTask
  readonly price: TextPrice | null
  /** the merchant's model setting does not let the task run, so there is no model to price */
  readonly blocked: boolean
}

/** The price of the first of these models that has one: as when charging, a candidate without a price is not tried.
 *  With no model configured only the default price applies. */
export async function readCandidatePrice(tx: Tx, endpointKeys: readonly string[]): Promise<TextPrice | null> {
  for (const key of endpointKeys) {
    const found = await readTextPrice(tx, [key])
    if (found) return found
  }
  return endpointKeys.length > 0 ? null : readTextPrice(tx, [])
}

export async function readTaskPrices(db: Db, session: AdminSession): Promise<readonly TaskPrice[]> {
  const prices: TaskPrice[] = []
  for (const task of METERED_TASKS) {
    const resolved = await resolveModels(db, session, task.route, undefined, task.dataLevel)
    if (!resolved.ok && resolved.reason !== 'no_credentials') {
      prices.push({ task, price: null, blocked: true })
      continue
    }
    const price = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) =>
      readCandidatePrice(tx, resolved.ok ? resolved.candidates.map((c) => c.endpointKey) : []),
    )
    prices.push({ task, price, blocked: false })
  }
  return prices
}
