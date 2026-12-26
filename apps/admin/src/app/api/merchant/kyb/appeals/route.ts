import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, type ErrorCode, isAppError } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { submitKybAppeal } from '@/server/kyb-appeal'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
// 长度与页面上的校验一致（verification-model.ts 的 validateAppealForm）
const schema = z.strictObject({
  appealReason: z.string().trim().min(10).max(1000),
  evidenceSummary: z.string().trim().min(2).max(200),
  truthfulnessConfirmed: z.literal(true),
})

function failure(code: ErrorCode) {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (request.headers.get('origin') !== publicUrl(request).origin) return failure('forbidden')
    const payload = schema.safeParse(await request.json().catch(() => null))
    if (!payload.success) return failure('invalid_input')
    return Response.json(await submitKybAppeal(await getDb(), session, payload.data), { status: 201, headers })
  } catch (e) {
    if (isAppError(e)) return failure(e.code)
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
