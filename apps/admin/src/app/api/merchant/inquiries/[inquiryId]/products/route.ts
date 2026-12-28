import { z } from 'zod'
import { inquiryMutation } from '@/server/inquiry-action-http'
import { linkInquiryProduct } from '@/server/inquiry-actions'

export const dynamic = 'force-dynamic'

export function POST(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  return inquiryMutation(request, params, z.strictObject({ productId: z.guid() }), (db, session, ids, body) =>
    linkInquiryProduct(db, session, ids.inquiryId ?? '', body.productId),
  )
}
