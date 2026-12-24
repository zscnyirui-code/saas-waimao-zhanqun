import { listFinanceBankSlips, writeOffFinanceBankSlip, writeOffSchema } from '@/server/finance-disputes-api'
import { handleRead, handleWrite } from '@/server/finance-disputes-http'

export const dynamic = 'force-dynamic'

export function GET(): Promise<Response> {
  return handleRead(listFinanceBankSlips)
}

export function POST(request: Request): Promise<Response> {
  return handleWrite(request, writeOffSchema, writeOffFinanceBankSlip)
}
