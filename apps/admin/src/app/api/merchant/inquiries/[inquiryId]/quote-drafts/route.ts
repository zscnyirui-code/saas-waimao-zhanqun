// E1-01: start a private, unnumbered draft from an inquiry assigned to the current member.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError, isCurrencyCode } from '@platform/core'
import { createOwnInquiryQuoteDraftInDb } from '@platform/db-repositories/own-inquiry-quote-draft'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const inquiry = z.guid()
const input = z.strictObject({
  currency: z.string().refine(isCurrencyCode),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{16,128}$/),
})

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'conflict' | 'external_unavailable', status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
}

async function readDraft(request: Request) {
  if (!request.body) return failure('invalid_input')
  const reader = request.body.getReader()
  const bytes = new Uint8Array(1024)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > bytes.length - size) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    const parsed = input.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))))
    return parsed.success ? parsed.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function POST(request: Request, context: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    const { inquiryId } = await context.params
    if (url.search || !inquiry.safeParse(inquiryId).success) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const draft = await readDraft(request)
    if (draft instanceof Response) return draft

    // The repository rechecks permissions and assignment even on a replay.
    const { id, status } = await createOwnInquiryQuoteDraftInDb(await getDb(), session.tenantId, session.userId, { inquiryId, ...draft })
    return Response.json({ id, status }, { headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'forbidden' || error.code === 'invalid_input' || error.code === 'conflict')) return failure(error.code)
    return failure('external_unavailable')
  }
}
