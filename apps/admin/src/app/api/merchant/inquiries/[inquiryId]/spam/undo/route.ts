import { z } from 'zod'
import { inquiryMutation } from '@/server/inquiry-action-http'
import { undoSpam } from '@/server/inquiry-actions'

export const dynamic = 'force-dynamic'

export function POST(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  return inquiryMutation(
    request,
    params, z.strictObject({ restore: z.literal(true).optional() }), (db, session, ids, body) =>
    undoSpam(db, session, ids.inquiryId ?? '', body.restore === true),
  )
}
