import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { loadRefundPayoutOverview } from '@/server/refund-payout-api'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await loadRefundPayoutOverview(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}
