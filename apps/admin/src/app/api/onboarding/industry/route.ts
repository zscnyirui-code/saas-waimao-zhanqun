// A3-01/02/14 + B6-15：已登录商户确认向导行业与业务类型的同源 POST 入口。
// 租户与成员身份严格由服务端会话提供，复用 @platform/db-repositories/onboarding-industry 既有持久化事务，不重写 SQL。
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, type ErrorCode, isAppError } from '@platform/core'
import { confirmOnboardingIndustry } from '@platform/db-repositories/onboarding-industry'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 4096
const headers = { 'Cache-Control': 'private, no-store' }

type HandledCode = 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'precondition_failed' | 'external_unavailable'

function failure(code: HandledCode, statusOverride?: number): Response {
  return Response.json({ code }, { status: statusOverride ?? ERROR_CODES[code], headers })
}

function isHandledAppErrorCode(code: ErrorCode): code is HandledCode {
  return (
    code === 'invalid_input' ||
    code === 'unauthenticated' ||
    code === 'forbidden' ||
    code === 'not_found' ||
    code === 'conflict' ||
    code === 'precondition_failed'
  )
}

function hasJsonContentType(request: Request): boolean {
  const raw = request.headers.get('content-type')
  if (!raw) return false
  const mediaType = raw.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return mediaType === 'application/json'
}

async function readBoundedUtf8Body(
  request: Request,
  maxBytes: number,
): Promise<{ readonly kind: 'ok'; readonly text: string } | { readonly kind: 'empty' | 'too_large' | 'bad_utf8' }> {
  if (!request.body) return { kind: 'empty' }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        total += value.byteLength
        if (total > maxBytes) return { kind: 'too_large' }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) return { kind: 'empty' }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return { kind: 'ok', text: new TextDecoder('utf-8', { fatal: true }).decode(merged) }
  } catch {
    return { kind: 'bad_utf8' }
  }
}

function parseSelectionBody(rawText: string): { sessionId: string; industryCode: string; businessType: string } | null {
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
  if (keys.length !== 3 || !Object.hasOwn(record, 'sessionId') || !Object.hasOwn(record, 'industryCode') || !Object.hasOwn(record, 'businessType')) {
    return null
  }
  const { sessionId, industryCode, businessType } = record
  if (typeof sessionId !== 'string' || typeof industryCode !== 'string' || typeof businessType !== 'string') {
    return null
  }
  return { sessionId, industryCode, businessType }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (!hasJsonContentType(request)) return failure('invalid_input', 415)
    if (url.search) return failure('invalid_input')

    const bodyResult = await readBoundedUtf8Body(request, MAX_BODY_BYTES)
    if (bodyResult.kind === 'too_large') return failure('invalid_input', 413)
    if (bodyResult.kind !== 'ok') return failure('invalid_input')

    const selection = parseSelectionBody(bodyResult.text)
    if (!selection) return failure('invalid_input')

    const db = await getDb()
    const changed = await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) => confirmOnboardingIndustry(tx, selection))
    return Response.json({ changed }, { headers })
  } catch (error) {
    if (isAppError(error) && isHandledAppErrorCode(error.code)) {
      return failure(error.code)
    }
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      return failure('forbidden')
    }
    return failure('external_unavailable')
  }
}
