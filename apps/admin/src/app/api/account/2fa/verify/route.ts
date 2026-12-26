import { cookies } from 'next/headers'
import { jsonFailure, jsonOk, mapRouteError } from '@/server/api-http'
import { completeAdminSecondFactor, SESSION_COOKIE } from '@/server/auth'
import { readOptionalJsonObject, verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

/** Second step of sign-in: the cookie holds a session that opens nothing until this accepts the code. */
export async function POST(request: Request): Promise<Response> {
  try {
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    const body = await readOptionalJsonObject(request)
    if (body instanceof Response) return body
    const mode = body?.method
    const code = body?.code
    if ((mode !== 'totp' && mode !== 'recovery_code') || typeof code !== 'string' || code.length > 32) return jsonFailure('invalid_input')
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? ''
    const result = await completeAdminSecondFactor({ token, mode, code })
    if (result.ok) return jsonOk({ verified: true, remainingCodes: result.remainingCodes })
    if (result.reason === 'already_used') return jsonFailure('conflict')
    if (result.reason === 'locked') {
      const retryAfterSec = result.lockedUntil ? Math.max(1, Math.ceil((Date.parse(result.lockedUntil) - Date.now()) / 1000)) : undefined
      return jsonFailure('unauthenticated', 429, { retryAfterSec })
    }
    return jsonFailure('unauthenticated')
  } catch (error) {
    return mapRouteError(error)
  }
}
