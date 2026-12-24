import { cookies } from 'next/headers'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError } from '@/server/api-http'
import { challengeCookie, WEBAUTHN_CHALLENGE_COOKIE, relyingParty, startPasskeySignIn } from '@/server/passkeys-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const rp = relyingParty(request)
    if (request.headers.get('origin') !== rp.origin) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const started = startPasskeySignIn(rp)
    ;(await cookies()).set(WEBAUTHN_CHALLENGE_COOKIE, started.challengeId, await challengeCookie())
    return jsonOk(started.options)
  } catch (error) {
    return mapRouteError(error)
  }
}
