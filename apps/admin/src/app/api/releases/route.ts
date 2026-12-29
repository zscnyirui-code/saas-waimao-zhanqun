import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { refreshPublishedBrandSites } from '@/server/brand-publish'
import { getDb } from '@/server/db'
import { checkPublishPermissionAndLegalGate } from '@/server/legal-resign-gate'
import {
  listDraftChecks,
  listDraftLanguageNotices,
  listSiteReleasesSnapshot,
  publishReleaseBodySchema,
  triggerExplicitSitePublish,
} from '@/server/site-releases'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const db = await getDb()
    const snapshot = await listSiteReleasesSnapshot(db, session)
    // the checklist before publishing asks for what would block the next release
    const ui = new URL(request.url).searchParams.get('draftChecks')
    if (ui !== 'en' && ui !== 'zh-CN') return jsonOk(snapshot)
    const { findings: draftFindings, pictures } = await listDraftChecks(db, session, ui)
    return jsonOk({ ...snapshot, draftFindings, draftLeftOut: [...(await listDraftLanguageNotices(db, session, ui)), ...pictures] })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = publishReleaseBodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const db = await getDb()
    const permAndLegal = await checkPublishPermissionAndLegalGate(db, auth.session, {
      returnPath: '/site/releases',
    })
    if (permAndLegal.kind === 'forbidden') {
      return jsonFailure('forbidden')
    }
    if (permAndLegal.kind === 'legal_blocked') {
      return jsonOk(
        {
          ok: false,
          code: 'legal_reconsent_required',
          message: permAndLegal.gate.message,
          issues: permAndLegal.gate.issues,
          pendingDocs: permAndLegal.gate.pendingDocs,
          reconsentUrl: permAndLegal.gate.reconsentUrl,
        },
        403,
      )
    }

    const outcome = await triggerExplicitSitePublish(db, auth.session, parsed.data.locale)
    if (!outcome.ok) {
      return jsonOk(outcome, 422)
    }
    // brand sites copy the live release; a failed refresh never fails the release itself
    const failedBrandSites = await refreshPublishedBrandSites(auth.session).catch((err: unknown) => {
      console.error('[brand-sites] refresh failed:', err instanceof Error ? err.message : err)
      return []
    })
    fireAndForgetTenantWebhookEvent({
      db,
      session: auth.session,
      eventType: 'site.published',
      payload: { releaseId: outcome.release.id, versionNumber: outcome.release.version },
    })
    return jsonOk({ ...outcome, failedBrandSites })
  } catch (error) {
    return mapRouteError(error)
  }
}
