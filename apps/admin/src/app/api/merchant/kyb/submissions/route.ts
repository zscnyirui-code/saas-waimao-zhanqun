import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, type ErrorCode, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { submitKybMaterials, validateAndNormalizeKybSubmissionInput } from '@/server/kyb-submission'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: ErrorCode) {
  return Response.json({ error: code, code }, { status: ERROR_CODES[code], headers })
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const originHeader = request.headers.get('origin')
    if (originHeader && originHeader !== publicUrl(request).origin) {
      return failure('forbidden')
    }

    const url = new URL(request.url)
    if (url.search) return failure('invalid_input')

    const rawBody: unknown = await request.json().catch(() => null)
    if (!rawBody) return failure('invalid_input')

    const input = validateAndNormalizeKybSubmissionInput(rawBody)
    const receipt = await submitKybMaterials(await getDb(), session, input)
    return Response.json(receipt, { status: 201, headers })
  } catch (e) {
    if (isAppError(e)) return failure(e.code)
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    const pgCode = (e as { code?: unknown } | null)?.code
    if (pgCode === '42501') return failure('forbidden')
    if (pgCode === '23505' || pgCode === '23514') return failure('conflict')
    return failure('external_unavailable')
  }
}
