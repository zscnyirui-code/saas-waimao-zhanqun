// Explicit test-server-only sign-in for an existing, owner-allowlisted read-only
// QA staff account. The normal access password and enrolled TOTP remain mandatory.
// The proxy, normal sign-in, role checks, and production configuration are unchanged.
import { accessGate, publicUrl } from '@platform/access-gate'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { OPS_QA_ORIGIN, OPS_QA_SESSION_SECONDS, resolveOpsQaConfig } from '@/server/qa-session-policy'
import { isValidStaffEmail, isValidTotpFormat, OPS_SESSION_COOKIE, signOpsSession, verifyOpsSession } from '@/server/staff-session'
import {
  authenticateOpsStaffWithTotpInDb,
  findOpsStaffByEmailInDb,
  revokeOpsStaffSessionInDb,
} from '../../../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

export const dynamic = 'force-dynamic'
const MAX_BODY_BYTES = 4096
const NO_STORE = { 'Cache-Control': 'private, no-store' }

function reply(status: number, code: string): Response {
  return Response.json({ code }, { status, headers: NO_STORE })
}

function configuration(request: Request) {
  if (publicUrl(request).origin !== OPS_QA_ORIGIN || !hasConfiguredOpsDatabase()) return null
  return resolveOpsQaConfig()
}

function isReadOnly(role: unknown): role is 'REVIEWER' | 'SUPPORT' {
  return role === 'REVIEWER' || role === 'SUPPORT'
}

async function gateAllowed(request: Request, password: string): Promise<boolean> {
  // Only a server-issued cookie from the ordinary /__access password POST can
  // pass. Calling the same gate also protects direct route invocation.
  return (await accessGate(request, { password, appLabel: 'Platform Ops QA' })) === null
}

async function readSignIn(request: Request): Promise<{ email: string; totp: string } | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json' || !request.body) return null
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {})
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const row = parsed as Record<string, unknown>
    if (Object.keys(row).sort().join(',') !== 'email,totp' || typeof row.email !== 'string' || typeof row.totp !== 'string') return null
    const email = row.email.trim().toLowerCase()
    const totp = row.totp.trim()
    if (!isValidStaffEmail(email) || !isValidTotpFormat(totp)) return null
    return { email, totp }
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

function cookie(value: string, seconds: number): string {
  return `${OPS_SESSION_COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`
}

function currentCookie(request: Request): string | undefined {
  for (const segment of request.headers.get('cookie')?.split(';') ?? []) {
    const index = segment.indexOf('=')
    if (index >= 0 && segment.slice(0, index).trim() === OPS_SESSION_COOKIE) return segment.slice(index + 1).trim()
  }
  return undefined
}

export async function POST(request: Request): Promise<Response> {
  const config = configuration(request)
  if (!config) return reply(404, 'not_found')
  if (request.headers.get('origin') !== OPS_QA_ORIGIN) return reply(403, 'forbidden')
  if (!(await gateAllowed(request, config.gatePassword))) return reply(401, 'access_password_required')
  const input = await readSignIn(request)
  if (!input) return reply(400, 'invalid_input')
  if (input.email !== config.email) return reply(403, 'forbidden')

  try {
    const db = await getOpsDb()
    const staff = await findOpsStaffByEmailInDb(db, { email: input.email })
    if (!staff || !isReadOnly(staff.role) || !staff.hasTotpFactor || !staff.totpVerifiedAt) return reply(403, 'forbidden')
    // Same database-backed MFA, replay prevention, lockout and audit path as
    // normal sign-in, explicitly forbidding even the existing local fallback.
    const outcome = await authenticateOpsStaffWithTotpInDb(db, {
      email: input.email,
      totpCode: input.totp,
      ip: request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
      userAgent: request.headers.get('user-agent'),
      allowLocalDevFallback: false,
    })
    if (!outcome.ok) return reply(outcome.errorCode === 'locked' ? 429 : 401, outcome.errorCode)
    try {
      if (outcome.factorSource !== 'auth_factor' || !isReadOnly(outcome.staff.role) || outcome.staff.email !== config.email) {
        await revokeOpsStaffSessionInDb(db, { staffId: outcome.staff.staffId, sessionId: outcome.sessionId })
        return reply(403, 'forbidden')
      }
      const now = Math.floor(Date.now() / 1000)
      const token = await signOpsSession(
        {
          staffId: outcome.staff.staffId,
          email: outcome.staff.email,
          role: outcome.staff.role,
          staffRole: outcome.staff.role,
          sessionId: outcome.sessionId,
          qaTenantIds: config.tenantIds,
          mfaVerified: true,
          iat: now,
          exp: now + OPS_QA_SESSION_SECONDS,
        },
        config.signingKey,
      )
      // No bearer token in JSON. This is an ordinary staff cookie, signed for
      // the existing read-only role. It never creates merchant sessions.
      return Response.json(
        { ok: true, role: outcome.staff.role, expiresInSeconds: OPS_QA_SESSION_SECONDS },
        {
          status: 200,
          headers: { ...NO_STORE, 'Set-Cookie': cookie(token, OPS_QA_SESSION_SECONDS) },
        },
      )
    } catch {
      await revokeOpsStaffSessionInDb(db, { staffId: outcome.staff.staffId, sessionId: outcome.sessionId }).catch(() => {})
      return reply(503, 'external_unavailable')
    }
  } catch {
    return reply(503, 'external_unavailable')
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const config = configuration(request)
  if (!config) return reply(404, 'not_found')
  if (request.headers.get('origin') !== OPS_QA_ORIGIN) return reply(403, 'forbidden')
  if (!(await gateAllowed(request, config.gatePassword))) return reply(401, 'access_password_required')
  const staff = await verifyOpsSession(currentCookie(request), config.signingKey)
  if (!staff || staff.email !== config.email || !isReadOnly(staff.staffRole) || !staff.sessionId || !staff.qaTenantIds) return reply(403, 'forbidden')
  try {
    await revokeOpsStaffSessionInDb(await getOpsDb(), { staffId: staff.staffId, sessionId: staff.sessionId })
    return Response.json({ ok: true }, { status: 200, headers: { ...NO_STORE, 'Set-Cookie': cookie('', 0) } })
  } catch {
    return Response.json({ code: 'external_unavailable' }, { status: 503, headers: { ...NO_STORE, 'Set-Cookie': cookie('', 0) } })
  }
}
