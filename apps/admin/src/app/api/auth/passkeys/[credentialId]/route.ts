import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { deletePasskey } from '@/server/passkeys-pg'
import { readOptionalJsonObject, verifySameOriginMutationRequest } from '@/server/team-members-pg'
import { stepUpFailure } from '@/server/two-factor-http'

export const dynamic = 'force-dynamic'

export async function DELETE(request: Request, context: { readonly params: Promise<{ readonly credentialId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const body = await readOptionalJsonObject(request)
    if (body instanceof Response) return body
    const result = await deletePasskey(await getDb(), session, (await context.params).credentialId, body?.code)
    if (result === 'not_found') return jsonFailure('not_found')
    return result === 'ok' ? jsonOk({ deleted: true }) : stepUpFailure(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
