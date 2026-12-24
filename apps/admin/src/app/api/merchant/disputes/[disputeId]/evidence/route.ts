import { isValidUuid, jsonFailure } from '@/server/api-http'
import { caseEvidenceSchema, submitCaseEvidence } from '@/server/finance-disputes-api'
import { handleWrite } from '@/server/finance-disputes-http'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ disputeId: string }> }): Promise<Response> {
  const { disputeId } = await params
  if (!isValidUuid(disputeId)) return jsonFailure('not_found')
  return handleWrite(request, caseEvidenceSchema, (db, session, input) => submitCaseEvidence(db, session, disputeId, input))
}
