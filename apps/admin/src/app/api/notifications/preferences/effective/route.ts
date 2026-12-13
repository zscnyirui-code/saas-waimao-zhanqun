// A6-04：只读本人在当前租户的事件偏好；保留未配置的字段，不在此处猜测投递默认值。
import { ERROR_CODES, NOTIFIABLE_EVENTS } from '@platform/core'
import { createNotificationPreferenceRepository } from '@platform/db-repositories/notification-preference'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const params = new URL(request.url).searchParams
    if (params.size !== 1) return failure('invalid_input')
    const requested = params.get('eventType')
    const eventType = NOTIFIABLE_EVENTS.find((event) => event === requested)
    if (!eventType) return failure('invalid_input')

    const repo = createNotificationPreferenceRepository(await getDb())
    const preference = await repo.readEffective(session, eventType)
    return Response.json({ preference }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
