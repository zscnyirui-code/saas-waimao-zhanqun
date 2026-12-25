import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readMerchantEnforcements } from '@/server/merchant-enforcements'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const enforcements = await readMerchantEnforcements(await getDb(), session)
    return enforcements ? jsonOk({ enforcements }) : jsonFailure('forbidden')
  } catch (error) {
    return mapRouteError(error)
  }
}
