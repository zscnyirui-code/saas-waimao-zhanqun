import { isValidUuid, jsonFailure, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readMerchantInquiryAttachment } from '@/server/inquiry-attachments'

export const dynamic = 'force-dynamic'

/** The buyer's file, always as a download: it came from outside and is never shown inside the admin origin */
export async function GET(_request: Request, { params }: { params: Promise<{ inquiryId: string; attachmentId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { inquiryId, attachmentId } = await params
    if (!isValidUuid(inquiryId) || !isValidUuid(attachmentId)) return jsonFailure('not_found')
    const file = await readMerchantInquiryAttachment(await getDb(), session, inquiryId, attachmentId)
    return new Response(file.content, {
      headers: {
        'content-type': file.mimeType,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
        'content-security-policy': "default-src 'none'; sandbox",
      },
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
