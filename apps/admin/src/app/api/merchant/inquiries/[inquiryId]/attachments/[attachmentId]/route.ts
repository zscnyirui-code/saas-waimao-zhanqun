import { isValidUuid, jsonFailure, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readMerchantInquiryAttachment, UncheckableFile } from '@/server/inquiry-attachments'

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
    if (error instanceof UncheckableFile) {
      return jsonFailure('validation_failed', 422, {
        reason: 'file_cannot_be_checked',
        message:
          'This file cannot be virus-checked (it is password-protected or too large to scan), so it cannot be downloaded. Ask the buyer for an unprotected copy. 该文件有密码保护或过大，无法做病毒扫描，不能下载；请向买家索取不加密的文件。',
      })
    }
    return mapRouteError(error)
  }
}
