import { inquiryMutation } from '@/server/inquiry-action-http'
import { requeueDelivery, retrySchema } from '@/server/inquiry-actions'

export const dynamic = 'force-dynamic'

export function POST(request: Request, { params }: { params: Promise<{ inquiryId: string; deliveryId: string }> }): Promise<Response> {
  return inquiryMutation(request, params, retrySchema, (db, session, ids) => requeueDelivery(db, session, ids.inquiryId ?? '', ids.deliveryId ?? '', null))
}
