import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readSiteAnalyticsSettings } from '@/server/site-analytics-settings'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { siteId } = await params
    if (!isValidUuid(siteId)) return jsonFailure('invalid_input')
    return jsonOk(await readSiteAnalyticsSettings(await getDb(), session, siteId))
  } catch (error) {
    return mapRouteError(error)
  }
}
