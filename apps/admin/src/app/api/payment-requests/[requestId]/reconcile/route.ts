import { isValidUuid, jsonFailure } from '@/server/api-http'
import { reconcileSchema, reconcileSlip } from '@/server/finance-disputes-api'
import { handleWrite } from '@/server/finance-disputes-http'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  const { requestId } = await params
  if (!isValidUuid(requestId)) return jsonFailure('not_found')
  return handleWrite(request, reconcileSchema, (db, session, input) => reconcileSlip(db, session, requestId, input))
}
