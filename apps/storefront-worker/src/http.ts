// HTTP 工具、安全响应头、Cookie 隔离、受限载荷读取与 AppError 状态码映射。

import { AppError, toAppError } from '@platform/core'

export const DEFAULT_MAX_JSON_BODY_BYTES = 256 * 1024

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy':
    "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
}

/**
 * Add the Chatwoot origin to a page CSP, only on pages where the widget is injected for that tenant:
 * script-src (SDK), frame-src (widget iframe), connect-src (API + ActionCable websocket).
 * Returns the CSP unchanged when the base URL is not a clean http(s) origin.
 */
export function cspWithChatwoot(csp: string, chatwootBaseUrl: string | null | undefined): string {
  if (!chatwootBaseUrl) return csp
  let url: URL
  try {
    url = new URL(chatwootBaseUrl)
  } catch {
    return csp
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return csp
  const origin = url.origin
  const wsOrigin = `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}`
  const additions: Record<string, string[]> = {
    'script-src': [origin],
    'frame-src': [origin],
    'connect-src': [origin, wsOrigin],
  }
  const seen = new Set<string>()
  const parts = csp
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const name = part.split(/\s+/)[0]?.toLowerCase() ?? ''
      seen.add(name)
      const add = additions[name]
      if (!add) return part
      const missing = add.filter((source) => !part.split(/\s+/).includes(source))
      return missing.length > 0 ? `${part} ${missing.join(' ')}` : part
    })
  for (const [name, sources] of Object.entries(additions)) {
    if (!seen.has(name)) parts.push(`${name} ${sources.join(' ')}`)
  }
  return parts.join('; ')
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes limit`)
    this.name = 'PayloadTooLargeError'
  }
}

export function normalizeHostname(rawHost: string | null | undefined): string {
  if (!rawHost) return ''
  let host = rawHost.trim().toLowerCase()
  if (!host) return ''
  if (host.startsWith('[')) {
    const endBracket = host.indexOf(']')
    if (endBracket > 0) {
      host = host.slice(0, endBracket + 1)
    }
  } else {
    const colonIdx = host.indexOf(':')
    if (colonIdx >= 0) {
      host = host.slice(0, colonIdx)
    }
  }
  return host.replace(/\.+$/, '')
}

export function extractRequestHostname(request: Request, url: URL): string {
  const fromUrl = normalizeHostname(url.hostname)
  if (fromUrl) return fromUrl
  return normalizeHostname(request.headers.get('host'))
}

export function buildSafeResponseHeaders(
  baseHeaders?: Readonly<Record<string, string>>,
  opts?: {
    readonly contentType?: string
    readonly noindex?: boolean
    readonly cacheControl?: string
  },
): Headers {
  const headers = new Headers()
  if (baseHeaders) {
    for (const [key, value] of Object.entries(baseHeaders)) {
      if (key.toLowerCase() === 'set-cookie') continue
      headers.set(key, value)
    }
  }
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(key)) {
      headers.set(key, value)
    }
  }
  if (opts?.contentType) {
    headers.set('content-type', opts.contentType)
  }
  if (opts?.noindex) {
    headers.set('x-robots-tag', 'noindex, nofollow')
  }
  if (opts?.cacheControl) {
    headers.set('cache-control', opts.cacheControl)
  }
  headers.delete('set-cookie')
  return headers
}

export function jsonResponse(
  status: number,
  payload: unknown,
  opts?: {
    readonly noindex?: boolean
    readonly cacheControl?: string
  },
): Response {
  const headers = buildSafeResponseHeaders(undefined, {
    contentType: 'application/json; charset=utf-8',
    noindex: opts?.noindex,
    cacheControl: opts?.cacheControl ?? 'no-store',
  })
  return new Response(JSON.stringify(payload), { status, headers })
}

export function errorResponse(err: unknown): Response {
  if (err instanceof PayloadTooLargeError) {
    return jsonResponse(
      413,
      {
        code: 'invalid_input',
        message: err.message,
      },
      { noindex: true },
    )
  }
  const appErr = toAppError(err)
  return jsonResponse(appErr.status, appErr.toJSON(), { noindex: true })
}

export async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const contentLengthHeader = request.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader)
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new PayloadTooLargeError(maxBytes)
    }
  }

  const buffer = await request.arrayBuffer()
  if (buffer.byteLength > maxBytes) {
    throw new PayloadTooLargeError(maxBytes)
  }
  return new Uint8Array(buffer)
}

export async function readBoundedBody(request: Request, maxBytes: number): Promise<string> {
  const bytes = await readBoundedBytes(request, maxBytes)
  return new TextDecoder().decode(bytes)
}

export async function parseJsonObjectBody(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const rawBody = await readBoundedBody(request, maxBytes)
  if (!rawBody.trim()) {
    throw new AppError('invalid_input', 'Request body must not be empty')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    throw new AppError('invalid_input', 'Request body must be valid JSON')
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('invalid_input', 'Request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  const bytes = new Uint8Array(digest)
  let hex = ''
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0')
  }
  return hex
}

function decodeRedirectQueryKey(segment: string): string {
  const eqIdx = segment.indexOf('=')
  const rawKey = eqIdx >= 0 ? segment.slice(0, eqIdx) : segment
  try {
    return decodeURIComponent(rawKey.replace(/\+/g, ' '))
  } catch {
    return rawKey
  }
}

export function mergeRedirectLocationQuery(location: string, rawIncomingQuery: string): string {
  const cleanIncoming = rawIncomingQuery.startsWith('?') ? rawIncomingQuery.slice(1) : rawIncomingQuery
  if (!cleanIncoming) return location

  const hashIdx = location.indexOf('#')
  const withoutHash = hashIdx >= 0 ? location.slice(0, hashIdx) : location
  const hashSuffix = hashIdx >= 0 ? location.slice(hashIdx) : ''

  const qIdx = withoutHash.indexOf('?')
  const baseLocation = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash
  const existingQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : ''

  const existingSegments = existingQuery ? existingQuery.split('&').filter(Boolean) : []
  const existingKeys = new Set(existingSegments.map(decodeRedirectQueryKey))
  const appendedSegments = cleanIncoming
    .split('&')
    .filter(Boolean)
    .filter((seg) => !existingKeys.has(decodeRedirectQueryKey(seg)))

  if (appendedSegments.length === 0) return location
  return `${baseLocation}?${[...existingSegments, ...appendedSegments].join('&')}${hashSuffix}`
}

export function withPreservedRedirectHeaders(status: number, headers: Record<string, string>, rawIncomingQuery: string): Record<string, string> {
  if ((status !== 301 && status !== 302) || !rawIncomingQuery) return headers
  const locKey = Object.keys(headers).find((key) => key.toLowerCase() === 'location')
  if (!locKey) return headers
  const currentLoc = headers[locKey]
  if (!currentLoc) return headers
  const mergedLoc = mergeRedirectLocationQuery(currentLoc, rawIncomingQuery)
  if (mergedLoc === currentLoc) return headers
  return { ...headers, [locKey]: mergedLoc }
}
