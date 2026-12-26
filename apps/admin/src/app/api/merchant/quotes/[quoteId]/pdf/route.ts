import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { renderMerchantQuotePdf } from '@/server/quote-pdf'

export const dynamic = 'force-dynamic'

/** `?kind=quote|pi` 返回文件信息；加 `&download=1` 返回 PDF 本身 */
export async function GET(request: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { quoteId } = await params
    if (!isValidUuid(quoteId)) return jsonFailure('not_found')
    const query = new URL(request.url).searchParams
    const kind = query.get('kind')
    if (kind !== 'quote' && kind !== 'pi') return jsonFailure('invalid_input')
    const { fileName, bytes } = await renderMerchantQuotePdf(await getDb(), session, quoteId, kind)
    if (query.get('download') === '1') {
      return new Response(Uint8Array.from(bytes), {
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `attachment; filename="${fileName}"`,
          'cache-control': 'private, no-store',
        },
      })
    }
    return jsonOk({ kind, fileName, pdfUrl: `/api/merchant/quotes/${quoteId}/pdf?kind=${kind}&download=1`, generatedAtIso: new Date().toISOString() })
  } catch (error) {
    return mapRouteError(error)
  }
}
