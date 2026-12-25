import { publicUrl } from '@platform/access-gate'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createPreviewLink, listPreviewLinks, PREVIEW_DURATION_HOURS } from '@/server/site-preview-links'

export const dynamic = 'force-dynamic'

const validSite = (id: string) => id === 'current' || isValidUuid(id)

export async function GET(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { siteId } = await params
    if (!validSite(siteId)) return jsonFailure('invalid_input')
    return jsonOk(await listPreviewLinks(await getDb(), session, siteId, publicUrl(request).origin))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  try {
    const guarded = await requireJsonMutationSession(request)
    if (guarded instanceof Response) return guarded
    const { siteId } = await params
    const { targetScope, durationHours, note } = guarded.body as { targetScope?: unknown; durationHours?: unknown; note?: unknown }
    const text = typeof note === 'string' ? note.trim() : ''
    if (
      !validSite(siteId) ||
      (targetScope !== 'draft' && targetScope !== 'published') ||
      typeof durationHours !== 'number' ||
      !PREVIEW_DURATION_HOURS.includes(durationHours) ||
      text.length > 200
    ) {
      return jsonFailure('invalid_input')
    }
    const link = await createPreviewLink(
      await getDb(),
      guarded.session,
      siteId,
      { scope: targetScope, hours: durationHours, note: text || null },
      publicUrl(request).origin,
    )
    return jsonOk({ link }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
