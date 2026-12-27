import { inquiryMutation } from '@/server/inquiry-action-http'
import { releaseInquiry, releaseSchema } from '@/server/inquiry-actions'

export const dynamic = 'force-dynamic'

export function POST(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  return inquiryMutation(
    request,
    params, releaseSchema, (db, session, ids, body) =>
    releaseInquiry(db, session, ids.inquiryId ?? '', body.restore === true),
  )
}
