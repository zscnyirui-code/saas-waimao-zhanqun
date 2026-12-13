// D4-02：只读本成员可编辑的商机基线，供跟进日期与预计金额的条件更新使用。
import { ERROR_CODES, isAppError } from '@platform/core'
import { listOwnDealEditBaselinesInDb } from '@platform/db-repositories/own-deal-edit-baselines'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const cursor = z.guid()

function failure(code: 'unauthenticated' | 'invalid_input' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const query = new URL(request.url).searchParams
    const after = query.get('after')
    const limit = query.get('limit') ?? '50'
    // size 计入重复项；两个可选参数各只能出现一次。
    const fields = (after === null ? 0 : 1) + (query.has('limit') ? 1 : 0)
    if (query.size !== fields || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit) || (after !== null && !cursor.safeParse(after).success)) {
      return failure('invalid_input')
    }

    const { items, nextCursor } = await listOwnDealEditBaselinesInDb(await getDb(), session.tenantId, session.userId, { after, limit: Number(limit) })
    // 日期不转时间戳，存量 bigint 不经过 JavaScript 数值转换。
    const page = items.map(({ id, expectedNextFollowUpOn, expected }) => ({
      id,
      expectedNextFollowUpOn,
      expected: expected === null ? null : { amountMinor: expected.amountMinor, currency: expected.currency },
    }))
    return Response.json({ items: page, nextCursor }, { headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'unauthenticated' || error.code === 'invalid_input' || error.code === 'forbidden')) return failure(error.code)
    return failure('external_unavailable')
  }
}
