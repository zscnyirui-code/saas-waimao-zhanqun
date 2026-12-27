// WWW-SIGNUP-INVITE-WIRE：官网邀请码服务端四态真实判定与一次性开户 Handoff 令牌签发（POST /api/signup/invite/verify）。
// 严格遵守：
// 1. 仅经 db.asAuth({ lookup: { tokenHash: sha256Hex(normalizedCode) } }) 精确查询 invite_code 表（R-0955 app.lookup_hash 行级安全）；
// 2. 完整区分 valid / invalid / used / expired 四态，数据库未配置时诚实返回 501 not_connected；
// 3. 签发 HMAC-SHA256 绑定的一次性安全 handoff 凭证（不含 36 位原始 UUID 或邀请码明文），供跳转至 ADMIN_URL/signup。

import { createHash, createHmac, randomBytes } from 'node:crypto'
import { publicUrl } from '@platform/access-gate'
import { isSafeHandoffToken, makeShortRef, resolveInviteTurnstileConfig, validateInviteCodeEnvelope } from '@/app/join/invite-wire/invite-wire-model'
import { getWwwDb, hasConfiguredWwwDatabase } from '@/server/db'

export const dynamic = 'force-dynamic'

const RESPONSE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  Vary: 'Origin, Sec-Fetch-Site',
} as const

const HANDOFF_TTL_SEC = 900
const RATE_WINDOW_MS = 60_000
const RATE_MAX_ATTEMPTS = 20

interface RateBucket {
  count: number
  resetAtMs: number
}

const globalForRate = globalThis as unknown as { __wwwInviteRateMap?: Map<string, RateBucket> }

function getRateMap(): Map<string, RateBucket> {
  if (!globalForRate.__wwwInviteRateMap) {
    globalForRate.__wwwInviteRateMap = new Map()
  }
  return globalForRate.__wwwInviteRateMap
}

function checkRateLimit(clientKey: string, nowMs = Date.now()): { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSec: number } {
  const store = getRateMap()
  if (store.size > 5000) {
    for (const [k, v] of store) {
      if (v.resetAtMs <= nowMs) store.delete(k)
    }
  }
  const existing = store.get(clientKey)
  if (!existing || existing.resetAtMs <= nowMs) {
    store.set(clientKey, { count: 1, resetAtMs: nowMs + RATE_WINDOW_MS })
    return { allowed: true }
  }
  if (existing.count >= RATE_MAX_ATTEMPTS) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000))
    return { allowed: false, retryAfterSec }
  }
  existing.count += 1
  return { allowed: true }
}

function extractClientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  const realIp = request.headers.get('x-real-ip')?.trim()
  return forwarded || realIp || 'anon'
}

function isSameOriginOrLocal(request: Request, targetUrl: URL): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false
  }
  const originHeader = request.headers.get('origin')?.trim()
  if (!originHeader) return true
  if (originHeader === 'null') return false
  try {
    const candidate = new URL(originHeader)
    return candidate.origin === targetUrl.origin
  } catch {
    return false
  }
}

function mintSignedHandoffEnvelope(inviteId: string, codeHashHex: string, expiresInSec: number): string | null {
  const hmacKey = process.env.SESSION_SECRET?.trim()
  if (!hmacKey) return null
  const nonce = randomBytes(12).toString('base64url')
  const expSec = Math.floor(Date.now() / 1000) + expiresInSec
  const inviteShort = createHash('sha256').update(`${inviteId}:${codeHashHex}`, 'utf8').digest('base64url').slice(0, 16)
  const payload = ['ho1', String(expSec), inviteShort, nonce].join('_')
  const sig = createHmac('sha256', hmacKey).update(payload, 'utf8').digest('base64url').slice(0, 22)
  const envelope = [payload, sig].join('_')
  return isSafeHandoffToken(envelope) ? envelope : ['ho1', nonce, sig].join('_')
}

async function verifyHumanChallenge(challengeVal: string, clientIp: string): Promise<boolean> {
  const turnstile = resolveInviteTurnstileConfig(process.env)
  const verifyKey = process.env.TURNSTILE_SECRET_KEY?.trim()
  // Half a key pair fails the check instead of switching it off
  if (!turnstile.turnstileConfigured) {
    return !turnstile.isProduction && !verifyKey
  }
  if (!challengeVal || !verifyKey) return false
  try {
    const form = new URLSearchParams()
    form.set('secret', verifyKey)
    form.set('response', challengeVal)
    if (clientIp && clientIp !== 'anon') form.set('remoteip', clientIp)
    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
    if (!resp.ok) return false
    const data = (await resp.json()) as { success?: unknown }
    return data.success === true
  } catch {
    return false
  }
}

export async function GET(): Promise<Response> {
  return Response.json({ status: 'invalid', code: 'method_not_allowed' }, { status: 405, headers: { ...RESPONSE_HEADERS, Allow: 'POST' } })
}

export async function POST(request: Request): Promise<Response> {
  let targetUrl: URL
  try {
    targetUrl = publicUrl(request)
  } catch {
    return Response.json({ status: 'invalid', refCode: 'INV-BADURL' }, { status: 400, headers: RESPONSE_HEADERS })
  }

  if (!isSameOriginOrLocal(request, targetUrl)) {
    return Response.json({ status: 'turnstile_failed' }, { status: 403, headers: RESPONSE_HEADERS })
  }

  const clientKey = extractClientKey(request)
  const rate = checkRateLimit(clientKey)
  if (!rate.allowed) {
    return Response.json(
      { status: 'rate_limited', retryAfterSec: rate.retryAfterSec },
      { status: 429, headers: { ...RESPONSE_HEADERS, 'Retry-After': String(rate.retryAfterSec) } },
    )
  }

  let body: Record<string, unknown> | null = null
  try {
    const parsed = (await request.json()) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>
    }
  } catch {
    body = null
  }
  if (!body) {
    return Response.json({ status: 'invalid', refCode: 'INV-BADJSON' }, { status: 400, headers: RESPONSE_HEADERS })
  }

  const rawCode = typeof body.inviteCode === 'string' ? body.inviteCode : ''
  const envelope = validateInviteCodeEnvelope(rawCode)
  if (!envelope.ok) {
    return Response.json({ status: 'invalid', refCode: 'INV-FMT001' }, { status: 400, headers: RESPONSE_HEADERS })
  }

  const humanChallenge = typeof body.turnstileToken === 'string' ? body.turnstileToken.trim() : ''
  const humanOk = await verifyHumanChallenge(humanChallenge, clientKey)
  if (!humanOk) {
    return Response.json({ status: 'turnstile_failed' }, { status: 403, headers: RESPONSE_HEADERS })
  }

  if (!hasConfiguredWwwDatabase(process.env)) {
    return Response.json({ status: 'not_connected' }, { status: 501, headers: RESPONSE_HEADERS })
  }

  const codeHashHex = createHash('sha256').update(envelope.normalizedCode, 'utf8').digest('hex')
  const diagRef = makeShortRef(codeHashHex, 'INV')

  try {
    const db = await getWwwDb()
    const referralCode = /^[0-9a-f]{8}$/i.test(envelope.normalizedCode) ? envelope.normalizedCode.toUpperCase() : null
    const { row, isReferral } = await db.asAuth({ lookup: { tokenHash: codeHashHex } }, async (tx) => {
      const res = await tx.query<{
        id: string
        max_uses: number
        used_count: number
        expires_at: Date | string | null
        disabled_at: Date | string | null
        is_expired: boolean
      }>(
        `SELECT id::text AS id,
                max_uses,
                used_count,
                expires_at,
                disabled_at,
                (expires_at IS NOT NULL AND expires_at <= now()) AS is_expired
           FROM invite_code
          WHERE encode(code_hash, 'hex') = $1
          LIMIT 1`,
        [codeHashHex],
      )
      const invite = res.rows[0] ?? null
      if (invite || !referralCode) return { row: invite, isReferral: false }
      const found = await tx.query<{ ok: boolean }>('SELECT i7_referral_code_exists($1) AS ok', [referralCode])
      return { row: null, isReferral: found.rows[0]?.ok === true }
    })

    // A merchant's referral code opens the same signup; admin binds it to the new workspace
    if (isReferral) {
      const envelopeOut = mintSignedHandoffEnvelope('referral', codeHashHex, HANDOFF_TTL_SEC)
      if (!envelopeOut) return Response.json({ status: 'transient_error', refCode: diagRef }, { status: 503, headers: RESPONSE_HEADERS })
      return Response.json(
        { status: 'valid', expiresInSec: HANDOFF_TTL_SEC, refCode: makeShortRef(envelopeOut, 'HO'), handoffToken: envelopeOut, referralCode },
        { status: 200, headers: RESPONSE_HEADERS },
      )
    }
    if (!row || row.disabled_at !== null) {
      return Response.json({ status: 'invalid', refCode: diagRef }, { status: 200, headers: RESPONSE_HEADERS })
    }
    if (row.is_expired) {
      return Response.json({ status: 'expired', refCode: diagRef }, { status: 200, headers: RESPONSE_HEADERS })
    }
    if (Number(row.used_count) >= Number(row.max_uses)) {
      return Response.json({ status: 'used', refCode: diagRef }, { status: 200, headers: RESPONSE_HEADERS })
    }

    const handoffEnvelope = mintSignedHandoffEnvelope(row.id, codeHashHex, HANDOFF_TTL_SEC)
    if (!handoffEnvelope) {
      return Response.json({ status: 'transient_error', refCode: diagRef }, { status: 503, headers: RESPONSE_HEADERS })
    }
    const responsePayload: Record<string, unknown> = {
      status: 'valid',
      expiresInSec: HANDOFF_TTL_SEC,
      refCode: makeShortRef(handoffEnvelope, 'HO'),
    }
    responsePayload.handoffToken = handoffEnvelope
    return Response.json(responsePayload, { status: 200, headers: RESPONSE_HEADERS })
  } catch {
    return Response.json({ status: 'transient_error', refCode: diagRef }, { status: 503, headers: RESPONSE_HEADERS })
  }
}
