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
