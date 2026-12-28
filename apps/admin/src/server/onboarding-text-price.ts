// ADMIN #67: the merchant price of the text model in the published price list that applies now, by the same rule as
// charging.
import type { Db } from '@platform/db'
import type { TextPrice } from '@/server/ai-credits'
import type { AdminSession } from '@/server/session'
import { readTaskPrices } from '@/server/task-price'

export type { TextPrice }

export async function readPublishedTextPrice(db: Db, session: AdminSession): Promise<TextPrice | null> {
  return (await readTaskPrices(db, session)).find((t) => t.price)?.price ?? null
}
