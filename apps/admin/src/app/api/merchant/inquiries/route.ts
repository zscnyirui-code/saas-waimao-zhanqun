import { pageNumber } from '@/components/list-cap'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listQuarantine } from '@/server/inquiry-actions'
import { createManualInquiry, manualInquirySchema } from '@/server/manual-inquiry'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const box = new URL(request.url).searchParams.get('box')?.trim().toLowerCase()
    if (box === 'quarantine') {
      if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 501)
      return jsonOk(await listQuarantine(await getDb(), session))
    }
    const params = new URL(request.url).searchParams
    const [q, status, page] = [params.get('q') ?? undefined, params.get('status') ?? undefined, pageNumber(params.get('page'))]
    const narrow = params.get('newMessages') === '1' ? 'new-messages' : params.get('unanswered') === '1'
    const asked: [string?, string?, number?, (boolean | 'new-messages')?] = narrow
      ? [q, status, page, narrow]
      : q || status || page > 1
        ? [q, status, page]
        : []
    const result = await listMerchantInboxInquiries(await getDb(), session, ...asked)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 100_000 })
    if (auth instanceof Response) return auth
    const parsed = manualInquirySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await createManualInquiry(await getDb(), auth.session, parsed.data)
    return jsonOk(result, result.created ? 201 : 200)
  } catch (error) {
    return mapRouteError(error)
  }
}
