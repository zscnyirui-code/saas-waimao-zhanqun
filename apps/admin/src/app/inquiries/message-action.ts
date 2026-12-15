'use server'

import { isAppError } from '@platform/core'
import { getOwnInquiryMessageInDb } from '@platform/db-repositories/own-inquiry-message'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export type MessageResult = { kind: 'ready'; text: string } | { kind: 'signedOut' | 'forbidden' | 'missing' | 'unavailable' }

// 摘要并非正文的读取凭据。每次在当前会话下重新核对分配、查看与回复权限。
export async function readMessageAction(...args: [inquiryId: string]): Promise<MessageResult> {
  try {
    const session = await currentSession()
    if (!session) return { kind: 'signedOut' }
    const id = z.guid().safeParse(args[0])
    if (args.length !== 1 || !id.success) return { kind: 'missing' }
    const row = await getOwnInquiryMessageInDb(await getDb(), session.tenantId, session.userId, id.data)
    if (!row) return { kind: 'missing' }
    if (row.id !== id.data.toLowerCase() || typeof row.message !== 'string') return { kind: 'unavailable' }
    return { kind: 'ready', text: row.message }
  } catch (error) {
    if (isAppError(error)) {
      if (error.code === 'unauthenticated') return { kind: 'signedOut' }
      if (error.code === 'forbidden') return { kind: 'forbidden' }
    }
    return { kind: 'unavailable' }
  }
}
