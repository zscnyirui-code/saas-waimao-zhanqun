import { isIP } from 'node:net'
import { cookies } from 'next/headers'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError } from '@/server/api-http'
import { SESSION_COOKIE, SESSION_TTL_SEC } from '@/server/auth'
import { getDb } from '@/server/db'
import { finishPasskeySignIn, relyingParty, WEBAUTHN_CHALLENGE_COOKIE } from '@/server/passkeys-pg'
import { cookieSecure } from '@/server/profile'
import { readOptionalJsonObject } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const rp = relyingParty(request)
    if (request.headers.get('origin') !== rp.origin) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const body = await readOptionalJsonObject(request)
    if (body instanceof Response) return body
    const credential = body?.credential as Record<string, unknown> | undefined
    if (!credential) return jsonFailure('invalid_input')
    const store = await cookies()
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? ''
    const session = await finishPasskeySignIn(
      await getDb(),
      rp,
      { challengeId: store.get(WEBAUTHN_CHALLENGE_COOKIE)?.value ?? '', credential },
      { userAgent: request.headers.get('user-agent'), ip: isIP(ip) ? ip : null },
    )
    if (!session) return jsonFailure('not_found')
    if ('suspendedCategory' in session || 'accessEnded' in session) return Response.json(session, { status: 423, headers: { 'Cache-Control': 'no-store' } })
    store.set(SESSION_COOKIE, session.token, { httpOnly: true, sameSite: 'lax', path: '/', secure: await cookieSecure(), maxAge: SESSION_TTL_SEC })
    return jsonOk({ signedIn: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
