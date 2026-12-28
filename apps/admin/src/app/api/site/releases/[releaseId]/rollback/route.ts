import { rollbackSiteReleaseAtomicInDb } from '@platform/db-repositories/site-domain-rollback'
import { getLocale } from 'next-intl/server'
import { z } from 'zod'
import { getSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { rollbackCertificationBlockers } from '@/server/site-releases'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'

export const dynamic = 'force-dynamic'

const rollbackReleaseBodySchema = z.strictObject({
  reason: z.string().trim().min(1).max(500).optional(),
})

export async function POST(request: Request, { params }: { params: Promise<{ releaseId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth

    const { releaseId } = await params
    if (!isValidUuid(releaseId)) return jsonFailure('not_found')

    const parsed = rollbackReleaseBodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    // the same certification check as the console's rollback
    const uiLocale = await getLocale().catch(() => 'en')
    const findings = await rollbackCertificationBlockers(await getDb(), auth.session, releaseId, uiLocale === 'zh-CN' ? 'zh-CN' : 'en')
    if (findings.length > 0) return jsonOk({ ok: false, code: 'validation_failed', findings }, 422)

    const deps = getSiteApiRuntimeDeps()
    const outcome = await rollbackSiteReleaseAtomicInDb(await getDb(), {
      tenantId: auth.session.tenantId,
      userId: auth.session.userId,
      targetReleaseId: releaseId,
      staticRootDir: deps?.staticRootDir,
      platformSiteRootDomain: deps?.platformSiteRootDomain,
      reason: parsed.data.reason,
      onBeforeRouteSwitch: deps?.onBeforeRouteSwitch,
    })

    if (!outcome.ok) {
      return jsonOk(outcome, 422)
    }
    fireAndForgetTenantWebhookEvent({
      session: auth.session,
      eventType: 'site.published',
      payload: { releaseId: outcome.newReleaseId, versionNumber: outcome.version, rollbackOfReleaseId: releaseId },
    })
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
