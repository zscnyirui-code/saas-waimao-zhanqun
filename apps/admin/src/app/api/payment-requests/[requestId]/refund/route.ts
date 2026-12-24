import { isValidUuid, jsonFailure } from '@/server/api-http'
import { createRequestRefund, requestRefundSchema } from '@/server/finance-disputes-api'
import { handleWrite } from '@/server/finance-disputes-http'

export const dynamic = 'force-dynamic'

export { GET } from '../refunds/route'

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  const { requestId } = await params
  if (!isValidUuid(requestId)) return jsonFailure('not_found')
  return handleWrite(request, requestRefundSchema, (db, session, input, stepUpCode) => createRequestRefund(db, session, requestId, input, stepUpCode), 201)
}
