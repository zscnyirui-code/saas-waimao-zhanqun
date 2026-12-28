import { readAiReplyStatus } from '@/server/ai-reply-draft'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

/** Price and availability of the AI reply draft, for the reply boxes that sit beside a list */
export async function GET(request: Request, { params }: { params: Promise<{ inquiryId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { inquiryId } = await params
    if (!isValidUuid(inquiryId)) return jsonFailure('not_found')
    const uiLocale = new URL(request.url).searchParams.get('uiLocale') === 'en' ? 'en' : 'zh-CN'
    return jsonOk(await readAiReplyStatus(await getDb(), session, inquiryId, uiLocale))
  } catch (error) {
    return mapRouteError(error)
  }
}
