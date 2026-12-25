import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { readWeeklySuggestions } from '@/server/weekly-suggestions'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ suggestions: await readWeeklySuggestions(session) })
  } catch (error) {
    return mapRouteError(error)
  }
}
