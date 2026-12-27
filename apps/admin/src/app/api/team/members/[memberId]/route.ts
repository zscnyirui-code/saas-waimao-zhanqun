import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { hasTwoFactor } from '@/server/members-audit-pg'
import { refusedStepUp } from '@/server/step-up-if-enrolled'
import { readOptionalJsonObject, removeTeamMemberInDb, verifySameOriginMutationRequest } from '@/server/team-members-pg'
import { stepUpFailure } from '@/server/two-factor-http'

export const dynamic = 'force-dynamic'

function extractStepUpCode(request: Request, body: Record<string, unknown> | null): { readonly provided: boolean; readonly code: string } {
  const headerRaw = request.headers.get('x-step-up-code')
  if (headerRaw !== null) {
    return { provided: true, code: headerRaw.trim() }
  }
  if (body) {
    for (const key of ['stepUpCode', 'verificationCode', 'totpCode', 'code'] as const) {
      if (Object.hasOwn(body, key) && body[key] !== undefined && body[key] !== null) {
        return { provided: true, code: String(body[key]).trim() }
      }
    }
  }
  return { provided: false, code: '' }
}

export async function DELETE(request: Request, context: { readonly params: Promise<{ readonly memberId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const body = await readOptionalJsonObject(request)
    if (body instanceof Response) return body

    const { memberId } = await context.params
    const db = await getDb()
    const stepUp = extractStepUpCode(request, body)
    if (await hasTwoFactor(db, session)) {
      const refusal = await refusedStepUp(db, session, { stepUpCode: stepUp.code })
      if (refusal) return refusal
    } else if (stepUp.provided && stepUp.code !== '') {
      return stepUpFailure('invalid_code')
    }

    const outcome = await removeTeamMemberInDb(db, session, memberId, body)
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

    return jsonOk({ removed: true, id: outcome.removedId })
  } catch (error) {
    return mapRouteError(error)
  }
}
