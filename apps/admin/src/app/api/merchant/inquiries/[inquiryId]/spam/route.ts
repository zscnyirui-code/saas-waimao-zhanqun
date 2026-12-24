import { jsonFailure } from '@/server/api-http'
import { inquiryMutation } from '@/server/inquiry-action-http'
import { confirmQuarantinedSpam, markSpam, spamSchema } from '@/server/inquiry-actions'

export const dynamic = 'force-dynamic'

export function POST(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  return inquiryMutation(request, params, spamSchema, async (db, session, ids, body) => {
    const inquiryId = ids.inquiryId ?? ''
    if ('sourceBox' in body) return confirmQuarantinedSpam(db, session, inquiryId, body.addToSuppression)
    // the suppression list stores single addresses; there is nowhere to keep a blocked domain yet
    if (body.mode === 'BLOCK_SENDER_DOMAIN') return jsonFailure('external_unavailable', 501, { reason: 'domain_block_unavailable' })
    return markSpam(db, session, inquiryId, { mode: body.mode, reasonCode: body.reasonCode, ...(body.note ? { note: body.note } : {}) })
  })
}
