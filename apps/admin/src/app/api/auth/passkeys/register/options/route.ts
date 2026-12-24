import { cookies } from 'next/headers'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { challengeCookie, WEBAUTHN_CHALLENGE_COOKIE, relyingParty, startPasskeyRegistration } from '@/server/passkeys-pg'
import { stepUpFailure } from '@/server/two-factor-http'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const code = (input.body as { code?: unknown } | null)?.code
    const started = await startPasskeyRegistration(await getDb(), input.session, relyingParty(request), code)
    if (typeof started === 'string') return stepUpFailure(started)
    ;(await cookies()).set(WEBAUTHN_CHALLENGE_COOKIE, started.challengeId, await challengeCookie())
    return jsonOk(started.options)
  } catch (error) {
    return mapRouteError(error)
  }
}
