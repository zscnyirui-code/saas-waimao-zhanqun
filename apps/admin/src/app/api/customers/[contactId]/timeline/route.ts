import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { readCustomerTimeline } from '@/server/customer-timeline'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ contactId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { contactId } = await params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const timeline = await readCustomerTimeline(await getDb(), session, contactId)
    return timeline ? jsonOk(timeline) : jsonFailure('not_found')
  } catch (error) {
    return mapRouteError(error)
  }
}
