// A7-03：运行一次自助诊断 / 读取本工作区最近一次的结果（仅所有者与管理员）。
import { getDb } from '@/server/db'
import { readLastSelfCheck, runSelfCheck } from '@/server/self-check'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, readJsonWrite, ticketError, ticketFailure } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    return Response.json({ report: await readLastSelfCheck(await getDb(), session) }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const input = await readJsonWrite(request)
    if (input instanceof Response) return input
    return Response.json({ report: await runSelfCheck(await getDb(), session) }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}
