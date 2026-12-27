// I5-04：本人下载自己的数据文件。每次下载都要一个新的验证器动态码；文件过了有效期就没有了。
import { z } from 'zod'
import { getDb } from '@/server/db'
import { downloadPrivacyExport, verifyRequesterCode } from '@/server/privacy-requests'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, readJsonWrite, ticketError, ticketFailure, UUID_RE } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

const schema = z.strictObject({ stepUpCode: z.string().regex(/^\d{6}$/) })

export async function POST(request: Request, context: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const { requestId } = await context.params
    const input = await readJsonWrite(request)
    if (input instanceof Response) return input
    const parsed = schema.safeParse(input.body)
    if (!UUID_RE.test(requestId) || !parsed.success) return ticketFailure('invalid_input')
    const db = await getDb()
    const step = await verifyRequesterCode(db, session, parsed.data.stepUpCode)
    if (step === 'factor_not_enrolled') return Response.json({ code: 'two_factor_required' }, { status: 409, headers: PRIVATE_HEADERS })
    if (step !== 'ok') return ticketFailure('unauthenticated', step === 'locked' ? 429 : 401)
    const file = await downloadPrivacyExport(db, session, requestId)
    const [type, name] = file.startsWith('{') ? ['application/json', 'my-data.json'] : ['text/csv', 'my-data.csv']
    return new Response(file, {
      headers: { ...PRIVATE_HEADERS, 'content-type': `${type}; charset=utf-8`, 'content-disposition': `attachment; filename="${name}"` },
    })
  } catch (error) {
    return ticketError(error)
  }
}
