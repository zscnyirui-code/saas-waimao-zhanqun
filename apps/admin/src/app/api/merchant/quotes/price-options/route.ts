import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listStoredQuotePrices } from '@/server/quote-price-link'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ prices: await listStoredQuotePrices(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}
