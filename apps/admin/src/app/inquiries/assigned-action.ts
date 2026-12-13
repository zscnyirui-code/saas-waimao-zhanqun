'use server'

import { isAppError } from '@platform/core'
import { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

type Page = Awaited<ReturnType<typeof listAssignedMemberInquiryInboxInDb>>
export type AssignedResult = ({ kind: 'page' } & Page) | { kind: 'signedOut' | 'forbidden' | 'cursor' | 'unavailable' }

function cursorShape(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 160 && /^[a-zA-Z0-9_-]+$/.test(value)
}

// 浏览器只能给分页位置。每次重取当前身份；微秒边界、权限和分配范围均由仓储核对。
export async function readAssignedAction(...args: [after?: string]): Promise<AssignedResult> {
  const [after] = args
  try {
    const session = await currentSession()
    if (!session) return { kind: 'signedOut' }
    if (args.length > 1 || (after !== undefined && !cursorShape(after))) return { kind: 'cursor' }
    const { items, nextCursor } = await listAssignedMemberInquiryInboxInDb(await getDb(), session.tenantId, session.userId, { after })
    if (items.length > 20 || (nextCursor !== null && (items.length !== 20 || !cursorShape(nextCursor)))) return { kind: 'unavailable' }
    return {
      kind: 'page',
      items: items.map(({ id, status, channel, receivedAtIso }) => ({ id, status, channel, receivedAtIso })),
      nextCursor,
    }
  } catch (error) {
    if (isAppError(error)) {
      if (error.code === 'unauthenticated') return { kind: 'signedOut' }
      if (error.code === 'forbidden') return { kind: 'forbidden' }
      if (after !== undefined && error.code === 'invalid_input') return { kind: 'cursor' }
    }
    return { kind: 'unavailable' }
  }
}
