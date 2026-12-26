import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { refreshPublishedBrandSites } from '@/server/brand-publish'
import { getDb } from '@/server/db'
import { rollbackSiteRelease } from '@/server/site-releases'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ releaseId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { releaseId } = await params
    if (!isValidUuid(releaseId)) return jsonFailure('not_found')

    const outcome = await rollbackSiteRelease(await getDb(), auth.session, releaseId)
    if (!outcome.ok) {
      return jsonOk(outcome, 422)
    }
    // brand sites copy the live release; a failed refresh never fails the release itself
    await refreshPublishedBrandSites().catch((err: unknown) => console.error('[brand-sites] refresh failed:', err instanceof Error ? err.message : err))
    fireAndForgetTenantWebhookEvent({
      session: auth.session,
      eventType: 'site.published',
      payload: { releaseId: outcome.release.id, versionNumber: outcome.release.version, rollbackOfReleaseId: releaseId },
    })
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
