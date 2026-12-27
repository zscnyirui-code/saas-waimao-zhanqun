import { isValidUuid, jsonFailure, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readMerchantBankSlipFile } from '@/server/payment-request-detail-api'

export const dynamic = 'force-dynamic'

const EXTENSION: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' }

/** The buyer's slip, always as a download: the file came from outside and is never shown inside the admin origin */
export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string; slipId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { requestId, slipId } = await params
    if (!isValidUuid(requestId) || !isValidUuid(slipId)) return jsonFailure('not_found')
    const file = await readMerchantBankSlipFile(await getDb(), session, requestId, slipId)
    return new Response(file.content, {
      headers: {
        'content-type': file.mimeType,
        'content-disposition': `attachment; filename="bank-slip-${slipId.slice(0, 8)}.${EXTENSION[file.mimeType] ?? 'bin'}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
        'content-security-policy': "default-src 'none'; sandbox",
      },
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
