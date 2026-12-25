import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { canStaffPublishAnnouncements, loadOpsAnnouncementsSnapshot, publishOpsAnnouncementInDb } from '@/server/ops-notices'

export const dynamic = 'force-dynamic'

function readStringArray(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string')
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('Ops announcements API list')
    if (auth instanceof Response) return auth
    const snapshot = await loadOpsAnnouncementsSnapshot()
    if (snapshot.announcements === null) {
      return opsJsonFailure('external_unavailable')
    }
    return opsJsonOk({
      announcements: snapshot.announcements,
      canPublish: canStaffPublishAnnouncements(auth.staff.staffRole, auth.qaTenantIds),
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: 'Ops publish platform announcement' })
    if (mut instanceof Response) return mut

    const titleEn = typeof mut.body.titleEn === 'string' ? mut.body.titleEn : typeof mut.body.title === 'string' ? mut.body.title : ''
    const titleZh = typeof mut.body.titleZh === 'string' ? mut.body.titleZh : ''
    const bodyEn = typeof mut.body.bodyEn === 'string' ? mut.body.bodyEn : typeof mut.body.body === 'string' ? mut.body.body : ''
    const bodyZh = typeof mut.body.bodyZh === 'string' ? mut.body.bodyZh : ''
    const audience = typeof mut.body.audience === 'string' ? mut.body.audience : 'ALL'
    const targetIndustries = readStringArray(mut.body.targetIndustries)
    const targetCountries = readStringArray(mut.body.targetCountries)
    const reason = typeof mut.body.reason === 'string' ? mut.body.reason : undefined
    const idempotencyKey = typeof mut.body.idempotencyKey === 'string' ? mut.body.idempotencyKey : undefined

    const result = await publishOpsAnnouncementInDb({
      db: mut.db,
      staffId: mut.staff.staffId,
      staffRole: mut.staff.staffRole,
      titleEn,
      titleZh,
      bodyEn,
      bodyZh,
      audience,
      targetIndustries,
      targetCountries,
      reason,
      idempotencyKey,
    })

    if (!result.ok) {
      return opsJsonFailure(result.code, result.status, result.detail ? { detail: result.detail } : undefined)
    }

    return opsJsonOk(
      {
        ok: true,
        announcement: result.announcement,
        actionRef: result.actionRef,
      },
      201,
    )
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
