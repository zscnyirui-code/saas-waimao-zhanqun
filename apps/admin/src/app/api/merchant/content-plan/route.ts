// GET/PUT /api/merchant/content-plan: the workspace's posting plan rules.
import { jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { loadContentPlan, parseContentPlanSetting, saveContentPlan } from '@/server/content-plan-setting-pg'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await loadContentPlan(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const mutation = await requireJsonMutationSession(request)
    if (mutation instanceof Response) return mutation
    await saveContentPlan(await getDb(), mutation.session, parseContentPlanSetting(mutation.body))
    return jsonOk({})
  } catch (error) {
    return mapRouteError(error)
  }
}
