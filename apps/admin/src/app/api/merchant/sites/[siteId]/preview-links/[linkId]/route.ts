import { publicUrl } from '@platform/access-gate'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { revokePreviewLink } from '@/server/site-preview-links'

export const dynamic = 'force-dynamic'

export async function DELETE(request: Request, { params }: { params: Promise<{ siteId: string; linkId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (request.headers.get('origin') !== publicUrl(request).origin) return jsonFailure('forbidden')
    const { siteId, linkId } = await params
    if ((siteId !== 'current' && !isValidUuid(siteId)) || !isValidUuid(linkId)) return jsonFailure('invalid_input')
    await revokePreviewLink(await getDb(), session, siteId, linkId)
    return jsonOk({ revoked: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
