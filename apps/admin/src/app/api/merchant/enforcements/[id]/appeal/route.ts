import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { submitEnforcementAppeal } from '@/server/merchant-enforcements'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { id } = await params
    if (!isValidUuid(id)) return jsonFailure('not_found')
    await submitEnforcementAppeal(await getDb(), auth.session, id, (auth.body as { appealText?: unknown }).appealText)
    return jsonOk({ ok: true }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
