import { publicUrl } from '@platform/access-gate'
import { consumeQuickActionToken } from '@/lib/quick-action-token'

export const dynamic = 'force-dynamic'

export const MAX_CONSUME_BODY_BYTES = 32 * 1024

const RESPONSE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  Vary: 'Origin, Sec-Fetch-Site',
} as const

const ALLOWED_TOP_KEYS = new Set(['token', 'confirm', 'idempotencyKey', 'locale'])
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/

interface OriginApiInstance {
  readonly opaque: boolean
  isSameOrigin(other: OriginApiInstance): boolean
}

interface OriginApiConstructor {
  from(value: string | URL): OriginApiInstance
}

function jsonError(code: string, status: number, extraHeaders?: Record<string, string>): Response {
  return Response.json(
    {
      ok: false,
      status: code,
      code,
      executed: false,
    },
    {
      status,
      headers: extraHeaders ? { ...RESPONSE_HEADERS, ...extraHeaders } : RESPONSE_HEADERS,
    },
  )
}

function hasJsonContentType(request: Request): boolean {
  const raw = request.headers.get('content-type')
  if (!raw) return false
  const mediaType = raw.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return mediaType === 'application/json'
}

function isSameOriginRequest(request: Request, targetUrl: URL): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false
  }

  const originHeader = request.headers.get('origin')?.trim()
  if (!originHeader || originHeader === 'null') {
    return false
  }

  try {
    const maybeOriginCtor = (globalThis as typeof globalThis & { Origin?: OriginApiConstructor }).Origin
    if (maybeOriginCtor && typeof maybeOriginCtor.from === 'function') {
      const candidateOrigin = maybeOriginCtor.from(originHeader)
      const targetOrigin = maybeOriginCtor.from(targetUrl)
      return !candidateOrigin.opaque && candidateOrigin.isSameOrigin(targetOrigin)
    }

    const candidateUrl = new URL(originHeader)
    return candidateUrl.origin !== 'null' && candidateUrl.origin === targetUrl.origin && `${candidateUrl.origin}` === originHeader
  } catch {
    return false
  }
}

async function readBoundedUtf8Body(
  request: Request,
  maxBytes: number,
): Promise<{ readonly kind: 'ok'; readonly text: string } | { readonly kind: 'empty' | 'too_large' | 'bad_utf8' }> {
  const declaredLen = request.headers.get('content-length')
  if (declaredLen !== null) {
    const parsedLen = Number(declaredLen)
    if (!Number.isFinite(parsedLen) || parsedLen < 0) {
      return { kind: 'bad_utf8' }
    }
    if (parsedLen > maxBytes) {
      return { kind: 'too_large' }
    }
  }

  if (!request.body) {
    return { kind: 'empty' }
  }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          return { kind: 'too_large' }
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }

  if (total === 0) {
    return { kind: 'empty' }
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }

  try {
    return {
      kind: 'ok',
      text: new TextDecoder('utf-8', { fatal: true }).decode(merged),
    }
  } catch {
    return { kind: 'bad_utf8' }
  }
}

function parseConsumeRequestBody(rawText: string): { readonly token: string; readonly idempotencyKey?: string } | null {
  let hasForbiddenKey = false
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText, (key, value) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        hasForbiddenKey = true
      }
      return value
    })
  } catch {
    return null
  }

  if (hasForbiddenKey || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }

  const record = parsed as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0 || keys.some((k) => !ALLOWED_TOP_KEYS.has(k))) {
    return null
  }

  if (!Object.hasOwn(record, 'token') || !Object.hasOwn(record, 'confirm')) {
    return null
  }

  if (record.confirm !== true || typeof record.token !== 'string') {
    return null
  }

  const token = record.token.trim()
  if (!token || token.length > 2048) {
    return null
  }

  if (Object.hasOwn(record, 'idempotencyKey') && record.idempotencyKey !== undefined) {
    if (typeof record.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_RE.test(record.idempotencyKey)) {
      return null
    }
  }

  if (Object.hasOwn(record, 'locale') && record.locale !== undefined) {
    if (typeof record.locale !== 'string' || record.locale.length > 16) {
      return null
    }
  }

  return {
    token,
    idempotencyKey: typeof record.idempotencyKey === 'string' ? record.idempotencyKey : undefined,
  }
}

export async function GET(): Promise<Response> {
  return jsonError('method_not_allowed', 405, { Allow: 'POST' })
}

export async function POST(request: Request): Promise<Response> {
  let targetUrl: URL
  try {
    targetUrl = publicUrl(request)
  } catch {
    return jsonError('invalid_input', 400)
  }

  if (targetUrl.search) {
    return jsonError('invalid_input', 400)
  }

  if (!isSameOriginRequest(request, targetUrl)) {
    return jsonError('forbidden_origin', 403)
  }

  if (!hasJsonContentType(request)) {
    return jsonError('unsupported_media_type', 415)
  }

  const bodyResult = await readBoundedUtf8Body(request, MAX_CONSUME_BODY_BYTES)
  if (bodyResult.kind === 'too_large') {
    return jsonError('payload_too_large', 413)
  }
  if (bodyResult.kind !== 'ok') {
    return jsonError('invalid_input', 400)
  }

  const payload = parseConsumeRequestBody(bodyResult.text)
  if (!payload) {
    return jsonError('invalid_input', 400)
  }

  // This endpoint only marks a link as used; it performs no action. A real server must not answer "executed".
  // Real approvals go through the signed-in merchant admin.
  if (process.env.NODE_ENV === 'production' && process.env.QUICK_ACTION_HMAC_SECRET?.trim()) {
    return jsonError('not_connected', 501)
  }

  const outcome = consumeQuickActionToken(payload.token)
  if (!outcome.ok) {
    const statusMap = {
      already_used: 409,
      expired: 410,
      invalid_signature: 400,
      missing_secret: 503,
    } as const
    return jsonError(outcome.code, statusMap[outcome.code])
  }

  return Response.json(
    {
      ok: true,
      status: 'executed',
      executed: true,
      receiptId: outcome.receiptId,
      consumedAtIso: outcome.consumedAtIso,
      actionKind: outcome.actionKind,
      targetSummary: outcome.targetSummary,
      receipt: outcome.receipt,
    },
    {
      status: 200,
      headers: RESPONSE_HEADERS,
    },
  )
}
