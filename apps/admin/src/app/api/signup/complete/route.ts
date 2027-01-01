import { createHmac, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { publicUrl } from '@platform/access-gate'
import { parseIndustry } from '@platform/core/industries'
import { cookies } from 'next/headers'
import { SESSION_COOKIE, SESSION_TTL_SEC } from '@/server/auth'
import { isLocalProfile } from '@/server/profile'
import { type AcceptedLegalVersionInput, completeSelfServiceSignupInPg } from '@/server/signup-pg'

export const dynamic = 'force-dynamic'

// A1-03: at most 3 workspaces per device in 24 hours. The device keeps the creation times in a signed cookie.
const DEVICE_COOKIE = 'signup_device'
const DEVICE_WINDOW_SEC = 24 * 3600
const DEVICE_MAX_WORKSPACES = 3

function deviceCookieMac(times: string): string | null {
  const secret = process.env.ADMIN_SESSION_SECRET?.trim() || process.env.SESSION_SECRET?.trim() || (isLocalProfile() ? 'local-dev-signup-device' : '')
  return secret ? createHmac('sha256', secret).update(`signup-device:${times}`).digest('base64url') : null
}

/** Creation times within the window. A missing, expired or forged cookie counts as none. */
function recentCreations(request: Request, nowSec: number): number[] {
  const pair = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${DEVICE_COOKIE}=`))
  const [times = '', mac = ''] = pair?.slice(DEVICE_COOKIE.length + 1).split('.') ?? []
  const expected = deviceCookieMac(times)
  const given = Buffer.from(mac)
  if (!expected || given.length !== expected.length || !timingSafeEqual(given, Buffer.from(expected))) return []
  return times
    .split('-')
    .map(Number)
    .filter((at) => at > nowSec - DEVICE_WINDOW_SEC)
}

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

  // A trade that is named must be one of the list; refused before the e-mail code is used or a row written
  const named = Object.hasOwn(body, 'industry') ? parseIndustry(body.industry) : null
  if (named === undefined) {
    return Response.json({ code: 'invalid_input' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }
  // Without one, the cookie (set by proxy.ts) covers a link opened earlier
  const industry = named ?? parseIndustry(/(?:^|;\s*)join_industry=([^;]*)/.exec(request.headers.get('cookie') ?? '')?.[1]) ?? 'lighting'

  const email = typeof body.email === 'string' ? body.email : ''
  const challengeId = typeof body.challengeId === 'string' ? body.challengeId : ''
  const code = typeof body.code === 'string' ? body.code : ''
  const workspaceName = typeof body.workspaceName === 'string' ? body.workspaceName : ''
  const workspaceSlug = typeof body.workspaceSlug === 'string' ? body.workspaceSlug : ''
  const referralCode = typeof body.referralCode === 'string' ? body.referralCode : null
  const acceptedLegalVersions = parseAcceptedLegalVersions(body.acceptedLegalVersions)

  const nowSec = Math.floor(Date.now() / 1000)
  const creations = recentCreations(request, nowSec)
  if (creations.length >= DEVICE_MAX_WORKSPACES) {
    const retryAfterSec = Math.min(...creations) + DEVICE_WINDOW_SEC - nowSec
    return Response.json({ code: 'device_limit_exceeded', retryAfterSec }, { status: 429, headers: { 'Cache-Control': 'private, no-store' } })
  }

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
    industryPack: industry,
  })

  if (!result.ok) {
    return Response.json(result.payload, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const store = await cookies()
  const secure = !isLocalProfile() || url.protocol === 'https:'
  store.set(SESSION_COOKIE, result.sessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: SESSION_TTL_SEC,
  })

  const headers = new Headers({ 'Cache-Control': 'private, no-store' })
  const times = [...creations, nowSec].join('-')
  const mac = deviceCookieMac(times)
  if (mac) {
    headers.append(
      'Set-Cookie',
      `${DEVICE_COOKIE}=${times}.${mac}; Path=/api/signup; Max-Age=${DEVICE_WINDOW_SEC}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`,
    )
  }
  return Response.json(result.payload, { status: 200, headers })
}
