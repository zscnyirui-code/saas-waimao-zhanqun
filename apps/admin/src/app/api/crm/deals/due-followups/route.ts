// D4-02：按显式截止日（含当天）读取本成员最早到期的未关闭商机，不按服务器时区推算日期。
import { ERROR_CODES, isAppError, isoDateSchema } from '@platform/core'
import { listOwnDueDealFollowUpsInDb } from '@platform/db-repositories/own-deal-followup-due'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const cutoffDay = isoDateSchema.refine((day) => !day.startsWith('0000'))

function failure(code: 'unauthenticated' | 'invalid_input' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const query = new URL(request.url).searchParams
    const cutoff = cutoffDay.safeParse(query.get('throughOn'))
    if (query.size !== 1 || !cutoff.success) return failure('invalid_input')

    // 仓储按跟进日、商机 ID 排序并限前 50 条；仅投影改期所需的原始日历日与 ID。
    const rows = await listOwnDueDealFollowUpsInDb(await getDb(), session.tenantId, session.userId, cutoff.data)
    const items = rows.map(({ id, expectedNextFollowUpOn }) => ({ id, expectedNextFollowUpOn }))
    return Response.json({ items }, { headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'unauthenticated' || error.code === 'invalid_input' || error.code === 'forbidden')) return failure(error.code)
    return failure('external_unavailable')
  }
}
