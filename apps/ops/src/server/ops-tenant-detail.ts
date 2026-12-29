// The tenant 360 overview as staff may read it: the typed reason of a limit change is free text, so it is scrubbed here.
import { scrubAuditFreeText } from '@/app/staff-audit/staff-audit-model'
import { getOpsTenantDetailFromDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export async function readOpsTenantDetail(...args: Parameters<typeof getOpsTenantDetailFromDb>): ReturnType<typeof getOpsTenantDetailFromDb> {
  const detail = await getOpsTenantDetailFromDb(...args)
  return {
    ...detail,
    pendingActions: detail.pendingActions.map((action) =>
      action.limitChange ? { ...action, limitChange: { ...action.limitChange, reason: scrubAuditFreeText(action.limitChange.reason) } } : action,
    ),
  }
}
