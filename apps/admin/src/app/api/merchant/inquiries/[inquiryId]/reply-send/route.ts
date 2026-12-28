import { isAppError } from '@platform/core'
import { LAST_REPLY_HEADER, REPLY_SEEN_HEADER } from '@/lib/reply-seen'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { CLAIM_FIRST } from '@/server/inquiry-claim'
import { approveAndSendMerchantInquiryReply, sendReplyDraftSchema } from '@/server/merchant-inquiries-workbench'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const parsed = sendReplyDraftSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await approveAndSendMerchantInquiryReply(
      await getDb(),
      auth.session,
      inquiryId,
      parsed.data,
      request.headers.get(REPLY_SEEN_HEADER) ?? undefined,
      request.headers.get(LAST_REPLY_HEADER) ?? undefined,
    )
    return jsonOk(result)
  } catch (error) {
    // the address is on the do-not-send list, or sending is paused: say which
    const details = isAppError(error) ? (error.details as { reason?: string; newer?: unknown } | undefined) : undefined
    const reason = details?.reason
    if (reason === CLAIM_FIRST) return jsonFailure('forbidden', 403, { reason })
    // the newer reply goes back with the refusal, so the member reads it before deciding
    if (reason) return jsonFailure('conflict', 409, { reason, ...(details?.newer ? { newer: details.newer } : {}) })
    return mapRouteError(error)
  }
}
