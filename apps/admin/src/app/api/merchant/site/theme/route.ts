import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { loadTemplateSnapshot } from '@/server/site-template-switch'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await loadTemplateSnapshot(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}
