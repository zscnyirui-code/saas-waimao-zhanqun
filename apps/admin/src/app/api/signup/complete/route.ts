import { isIP } from 'node:net'
import { publicUrl } from '@platform/access-gate'
import { cookies } from 'next/headers'
import { SESSION_COOKIE, SESSION_TTL_SEC } from '@/server/auth'
import { isLocalProfile } from '@/server/profile'
import { type AcceptedLegalVersionInput, completeSelfServiceSignupInPg } from '@/server/signup-pg'

export const dynamic = 'force-dynamic'

function extractClientIp(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  if (forwarded && isIP(forwarded)) return forwarded
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp && isIP(realIp)) return realIp
  return null
}

function parseAcceptedLegalVersions(raw: unknown): readonly AcceptedLegalVersionInput[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: AcceptedLegalVersionInput[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.kind === 'string' && typeof rec.version === 'string') {
      out.push({ kind: rec.kind, version: rec.version })
    }
  }
  return out
}

export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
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
  const acceptedLegalVersions = parseAcceptedLegalVersions(body.acceptedLegalVersions)

  const result = await completeSelfServiceSignupInPg({
    email,
    challengeId,
    code,
    workspaceName,
    workspaceSlug,
    acceptedLegalVersions,
    acceptedIp: extractClientIp(request),
    userAgent: request.headers.get('user-agent'),
    referralCode,
    preferredLocale: typeof body.locale === 'string' ? body.locale : undefined,
    // set by proxy.ts from the website's /join link
    industryPack: /(?:^|;\s*)join_industry=appliances(?:;|$)/.test(request.headers.get('cookie') ?? '') ? 'small_appliance' : 'lighting',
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
