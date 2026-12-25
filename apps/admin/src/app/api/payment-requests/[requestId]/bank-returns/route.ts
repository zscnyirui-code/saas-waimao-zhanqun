import { isValidUuid, jsonFailure } from '@/server/api-http'
import { bankReturnSchema, listBankReturns, recordBankReturn } from '@/server/bank-return-api'
import { handleRead, handleWrite } from '@/server/finance-disputes-http'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ requestId: string }> }

export async function GET(_request: Request, { params }: Context): Promise<Response> {
  const { requestId } = await params
  if (!isValidUuid(requestId)) return jsonFailure('not_found')
  return handleRead((db, session) => listBankReturns(db, session, requestId))
}

/** The merchant's record that it sent money back from its own bank. Nothing is moved or sent to any provider. */
export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { requestId } = await params
  if (!isValidUuid(requestId)) return jsonFailure('not_found')
  return handleWrite(request, bankReturnSchema, (db, session, input, stepUpCode) => recordBankReturn(db, session, requestId, input, stepUpCode), 201)
}
