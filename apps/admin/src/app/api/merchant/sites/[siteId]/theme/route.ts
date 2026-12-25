import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { saveSiteTemplate, templateSwitchSchema } from '@/server/site-template-switch'

export const dynamic = 'force-dynamic'

export async function PUT(request: Request, context: { params: Promise<{ siteId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const { siteId } = await context.params
    const parsed = templateSwitchSchema.safeParse(gated.body)
    if (!isValidUuid(siteId) || !parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await saveSiteTemplate(await getDb(), gated.session, siteId, parsed.data))
  } catch (error) {
    return mapRouteError(error)
  }
}
