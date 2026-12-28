import { rollbackSiteReleaseAtomicInDb } from '@platform/db-repositories/site-domain-rollback'
import { getLocale } from 'next-intl/server'
import { z } from 'zod'
import { getSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { mayShowInternalFacts, rollbackCertificationBlockers } from '@/server/site-releases'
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

    // this route copies the release's stored files, which are not rebuilt without them
    if (await mayShowInternalFacts(await getDb(), auth.session, releaseId)) {
      const message =
        uiLocale === 'zh-CN'
          ? '这个版本可能含有成本、利润或供应商信息。请在发布控制台恢复（会重新生成，不含这些内容），或重新发布。'
          : 'This version may show cost, margin or supplier information. Restore it from the release console, which rebuilds it without them, or publish again.'
      const finding = { id: 'internal_information', severity: 'BLOCKER', code: 'internal_information', message, fixUrl: '/site/releases' }
      return jsonOk({ ok: false, code: 'validation_failed', findings: [finding] }, 422)
    }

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
