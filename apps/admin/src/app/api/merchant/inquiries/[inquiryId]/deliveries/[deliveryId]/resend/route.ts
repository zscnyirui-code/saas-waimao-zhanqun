import { inquiryMutation } from '@/server/inquiry-action-http'
import { requeueDelivery, resendSchema } from '@/server/inquiry-actions'

export const dynamic = 'force-dynamic'

export function POST(request: Request, { params }: { params: Promise<{ inquiryId: string; deliveryId: string }> }): Promise<Response> {
  return inquiryMutation(request, params, resendSchema, (db, session, ids, body) =>
    requeueDelivery(db, session, ids.inquiryId ?? '', ids.deliveryId ?? '', body.mode === 'fallback' ? body.fallbackEmail : null),
  )
}
