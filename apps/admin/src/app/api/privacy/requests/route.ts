// I5-04：本人的数据主体请求列表与提交；导出和删除要先用验证器动态码核实身份。
import { z } from 'zod'
import { BUYER_PAGE_SIZE, countBuyerRequests, listBuyerRequests } from '@/server/buyer-privacy'
import { getDb } from '@/server/db'
import { createPrivacyRequest, listPrivacyRequests, verifyRequesterCode } from '@/server/privacy-requests'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, readJsonWrite, ticketError, ticketFailure } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

const text = z.string().trim().max(1200)
const stepUpCode = z.string().regex(/^\d{6}$/)
const schema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('lookup'), note: text }),
  z.strictObject({ kind: z.literal('rectification'), targetField: text.min(1).max(160), proposedCorrection: text.min(1) }),
  z.strictObject({ kind: z.literal('portability'), exportFormat: z.enum(['json', 'csv', 'zip']), note: text, stepUpCode }),
  z.strictObject({ kind: z.literal('erasure'), reason: text, recoveryWindowDays: z.number(), stepUpCode }),
])

export async function GET(request?: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const db = await getDb()
    const own = await listPrivacyRequests(db, session)
    const asked = Number(request ? new URL(request.url).searchParams.get('buyerPage') : 1)
    const buyerPage = Number.isInteger(asked) && asked > 0 && asked <= 100_000 ? asked : 1
    return Response.json(
      {
        ...own,
        buyerRequests: await listBuyerRequests(db, session, buyerPage),
        buyerTotal: await countBuyerRequests(db, session),
        buyerPage,
        buyerPageSize: BUYER_PAGE_SIZE,
      },
      { headers: PRIVATE_HEADERS },
    )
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
    const parsed = schema.safeParse(input.body)
    if (!parsed.success) return ticketFailure('invalid_input')
    const data = parsed.data
    const db = await getDb()
    if (data.kind === 'portability' || data.kind === 'erasure') {
      const step = await verifyRequesterCode(db, session, data.stepUpCode)
      if (step === 'factor_not_enrolled') return Response.json({ code: 'two_factor_required' }, { status: 409, headers: PRIVATE_HEADERS })
      if (step !== 'ok') return ticketFailure('unauthenticated', step === 'locked' ? 429 : 401)
    }
    const record = await createPrivacyRequest(db, session, {
      kind: data.kind,
      note: data.kind === 'rectification' ? `${data.targetField}: ${data.proposedCorrection}` : data.kind === 'erasure' ? data.reason : data.note,
      exportFormat: data.kind === 'portability' ? data.exportFormat : null,
    })
    return Response.json({ request: record }, { status: 201, headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}
