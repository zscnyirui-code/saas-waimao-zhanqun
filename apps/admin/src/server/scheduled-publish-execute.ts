// The publish the runner asks for: the same permission check, agreement hold and publish function as the button,
// as the member who scheduled it. Accepted once per claimed row, so a repeated call cannot publish twice.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { checkPublishPermissionAndLegalGate } from '@/server/legal-resign-gate'
import type { PublishAttempt } from '@/server/scheduled-publish-runner'
import type { AdminSession } from '@/server/session'
import { triggerExplicitSitePublish } from '@/server/site-releases'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'

export async function executeScheduledPublish(
  db: Db,
  job: { readonly tenantId: string; readonly userId: string; readonly scheduleId: string },
): Promise<PublishAttempt> {
  const session = { tenantId: job.tenantId, userId: job.userId } as AdminSession
  const claimed = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const res = await tx.query<{ locale: 'en' | 'zh-CN' }>(
      `UPDATE scheduled_publish SET dispatched_at = now()
        WHERE tenant_id = app_tenant_id() AND id = $1 AND requested_by = app_user_id() AND status = 'RUNNING' AND dispatched_at IS NULL
        RETURNING locale`,
      [job.scheduleId],
    )
    return res.rows[0] ?? null
  })
  if (!claimed) throw new AppError('conflict', 'this scheduled publish is not waiting to be run')

  const permission = await checkPublishPermissionAndLegalGate(db, session, { uiLocale: claimed.locale, returnPath: '/site/releases' })
  if (permission.kind === 'forbidden') return { kind: 'blocked', code: 'forbidden', detail: '' }
  if (permission.kind === 'legal_blocked') return { kind: 'blocked', code: 'legal', detail: permission.gate.message }

  try {
    const outcome = await triggerExplicitSitePublish(db, session, claimed.locale)
    if (!outcome.ok) {
      if (outcome.untranslated) {
        const languages = [...new Set(outcome.untranslated.map((u) => u.locale))].join(',')
        const pages = [...new Set(outcome.untranslated.map((u) => u.route))].join(', ')
        return { kind: 'blocked', code: 'precondition', detail: `translation_missing:${languages}|${pages}` }
      }
      // codes, not messages: the gate writes its messages in one language, the panel names each code in the viewer's
      const detail = [...new Set(outcome.findings.map((f) => f.code))].join(',')
      return { kind: 'blocked', code: 'quality', detail }
    }
    fireAndForgetTenantWebhookEvent({
      db,
      session,
      eventType: 'site.published',
      payload: { releaseId: outcome.release.id, versionNumber: outcome.release.version },
    })
    return { kind: 'published', versionNumber: outcome.release.version }
  } catch (error) {
    if (error instanceof AppError && (error.code === 'precondition_failed' || error.code === 'forbidden')) {
      return { kind: 'blocked', code: error.code === 'forbidden' ? 'forbidden' : 'precondition', detail: error.message }
    }
    throw error
  }
}
