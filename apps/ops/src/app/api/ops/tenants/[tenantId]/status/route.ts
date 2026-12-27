import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { approveFreezeInTx } from '@/server/ops-enforcement'
import { resolveOpsTenantDetailIdInDb } from '@/server/ops-workbench-loader'
import { mutateOpsTenantGovernanceInDb, type OpsGovernanceOperation } from '../../../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

const VALID_OPERATIONS = new Set<OpsGovernanceOperation>(['EMERGENCY_OFFLINE', 'EMERGENCY_RESTORE', 'REQUEST_FREEZE', 'APPROVE_FREEZE', 'UNFREEZE'])

export async function POST(request: Request, ctx: { params: Promise<{ tenantId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台接口执行租户状态治理与应急下线' })
    if (auth instanceof Response) return auth

    const { tenantId } = await ctx.params
    const rawOp = auth.body.operation
    if (typeof rawOp !== 'string' || !VALID_OPERATIONS.has(rawOp as OpsGovernanceOperation)) {
      return opsJsonFailure('invalid_input')
    }
    const resolvedTenantId = await resolveOpsTenantDetailIdInDb(auth.db, {
      staffId: auth.staff.staffId,
      rawTenantParam: decodeURIComponent(tenantId),
      reason: '运营台状态治理接口解析租户短码',
    })
    if (!resolvedTenantId) return opsJsonFailure('not_found')

    const reason = typeof auth.body.reason === 'string' ? auth.body.reason : ''
    const idempotencyKey = typeof auth.body.idempotencyKey === 'string' ? auth.body.idempotencyKey : null
    const staffActionId = typeof auth.body.staffActionId === 'string' ? auth.body.staffActionId : null
    const rawFreezeKind = auth.body.freezeKind
    const freezeKind = rawFreezeKind === undefined ? undefined : rawFreezeKind === 'TENANT_FREEZE' || rawFreezeKind === 'SITE_FREEZE' ? rawFreezeKind : null
    if (freezeKind === null) {
      return opsJsonFailure('invalid_input')
    }

    const result = await mutateOpsTenantGovernanceInDb(auth.db, {
      staffId: auth.staff.staffId,
      tenantId: resolvedTenantId,
      operation: rawOp as OpsGovernanceOperation,
      reason,
      idempotencyKey,
      freezeKind,
      staffActionId,
      approveEnforcementFreeze: approveFreezeInTx,
    })

    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
