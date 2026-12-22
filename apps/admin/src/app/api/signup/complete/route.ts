import { cookies } from 'next/headers'
import { SESSION_COOKIE, SESSION_TTL_SEC } from '@/server/auth'
import { isLocalProfile } from '@/server/profile'
import { completeSelfServiceSignupInPg } from '@/server/signup-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) {
    return Response.json({ code: 'forbidden' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
  }
  let body: Record<string, unknown> = {}
  try {
    const parsed = (await request.json()) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>
    }
  } catch {
    return Response.json({ code: 'invalid_input' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const email = typeof body.email === 'string' ? body.email : ''
  const challengeId = typeof body.challengeId === 'string' ? body.challengeId : ''
  const code = typeof body.code === 'string' ? body.code : ''
  const workspaceName = typeof body.workspaceName === 'string' ? body.workspaceName : ''
  const workspaceSlug = typeof body.workspaceSlug === 'string' ? body.workspaceSlug : ''
  const referralCode = typeof body.referralCode === 'string' ? body.referralCode : null

  const result = await completeSelfServiceSignupInPg({
    email,
    challengeId,
    code,
    workspaceName,
    workspaceSlug,
    referralCode,
  })

  if (!result.ok) {
    return Response.json(result.payload, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const store = await cookies()
  store.set(SESSION_COOKIE, result.sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: !isLocalProfile() || url.protocol === 'https:',
    path: '/',
    maxAge: SESSION_TTL_SEC,
  })

  return Response.json(result.payload, { status: 200, headers: { 'Cache-Control': 'private, no-store' } })
}
