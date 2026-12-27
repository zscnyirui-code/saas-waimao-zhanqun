// G4-04: active workspace team members an OWNER or member-managing ADMIN can add as weekly report recipients by name/email.
import { ERROR_CODES } from '@platform/core'
import { currentSession } from '@/server/session'
import { readWeeklyRecipientCandidates } from '@/server/weekly-recipients'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const directory = await readWeeklyRecipientCandidates(session)
    return directory === null ? failure('forbidden') : Response.json(directory, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
