import { cookies } from 'next/headers'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { finishPasskeyRegistration, WEBAUTHN_CHALLENGE_COOKIE, relyingParty } from '@/server/passkeys-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 32_768 })
    if (input instanceof Response) return input
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const body = input.body as { nickname?: unknown; credential?: Record<string, unknown> } | null
    if (!body?.credential) return jsonFailure('invalid_input')
    const challengeId = (await cookies()).get(WEBAUTHN_CHALLENGE_COOKIE)?.value ?? ''
    const passkey = await finishPasskeyRegistration(await getDb(), input.session, relyingParty(request), {
      challengeId,
      nickname: body.nickname,
      credential: body.credential,
    })
    return jsonOk({ passkey }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
