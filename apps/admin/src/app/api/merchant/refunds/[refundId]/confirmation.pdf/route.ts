import { mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { renderRefundConfirmation } from '@/server/finance-disputes-api'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ refundId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { refundId } = await params
    const file = await renderRefundConfirmation(await getDb(), session, refundId)
    return new Response(new Uint8Array(file.bytes), {
      headers: { ...NO_STORE_HEADERS, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${file.fileName}"` },
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
