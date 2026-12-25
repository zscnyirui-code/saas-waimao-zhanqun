import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { refusedStepUp } from '@/server/step-up-if-enrolled'
import { offboardMemberInDb, readOptionalJsonObject, verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ readonly memberId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const body = await readOptionalJsonObject(request)
    if (body instanceof Response) return body
    if (!body) return jsonFailure('invalid_input')

    const { memberId } = await context.params
    const db = await getDb()
    const refusal = await refusedStepUp(db, session, { stepUpCode: body.verificationCode })
    if (refusal) return refusal
    const outcome = await offboardMemberInDb(db, session, memberId, body)
    if (!outcome.ok) {
      return Response.json(
        {
          code: outcome.code,
          error: outcome.code,
          ...(outcome.currentVersion !== undefined ? { currentVersion: outcome.currentVersion } : {}),
        },
        { status: outcome.status, headers: NO_STORE_HEADERS },
      )
    }

    return jsonOk(outcome.result)
  } catch (error) {
    return mapRouteError(error)
  }
}
