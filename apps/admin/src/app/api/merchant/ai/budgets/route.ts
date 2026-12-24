// GET /api/merchant/ai/budgets: per-task monthly cap and usage, in minor units of the wallet currency.
import { readRoutingBudgets } from '@/server/ai-routing-prefs-pg'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await readRoutingBudgets(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}
