import { STAFF_ROLES, type StaffRole } from '@platform/core'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { OpsWriteError } from '@/server/ops-finance-write'
import { freshCode } from '@/server/ops-staff-admin'
import { listOpsStaffDirectoryInDb, updateOpsStaffRoleInDb } from '../../../../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

export const dynamic = 'force-dynamic'

const STAFF_ROLE_SET = new Set<string>(STAFF_ROLES)

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取平台员工与角色只读目录')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    const limitParam = url.searchParams.get('limit')
    const limit = limitParam ? Number(limitParam) : undefined

    const staff = await listOpsStaffDirectoryInDb(auth.db, {
      staffId: auth.staff.staffId,
      role: url.searchParams.get('role') ?? undefined,
      mfa: url.searchParams.get('mfa') ?? undefined,
      search: url.searchParams.get('search') ?? undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    })

    return opsJsonOk({ staff })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台接口更新平台员工角色权限' })
    if (auth instanceof Response) return auth

    // 最小权限铁律：REVIEWER / SUPPORT / FINANCE_OPS / OPERATIONS 访问员工角色写操作一律 403 forbidden
    if (auth.staff.staffRole !== 'PLATFORM_ADMIN') {
      return opsJsonFailure('forbidden')
    }

    const targetStaffId = typeof auth.body.targetStaffId === 'string' ? auth.body.targetStaffId.trim() : ''
    const nextRole = typeof auth.body.nextRole === 'string' ? auth.body.nextRole.trim().toUpperCase() : ''
    const reason = typeof auth.body.reason === 'string' ? auth.body.reason : ''

    if (!targetStaffId || !STAFF_ROLE_SET.has(nextRole)) {
      return opsJsonFailure('invalid_input')
    }

    // Raising a role is as strong as adding a person, so it asks for the same new code
    await freshCode({ db: auth.db, staff: auth.staff, body: auth.body })

    const member = await updateOpsStaffRoleInDb(auth.db, {
      actorStaffId: auth.staff.staffId,
      targetStaffId,
      nextRole: nextRole as StaffRole,
      reason,
    })

    return opsJsonOk({ member })
  } catch (error) {
    if (error instanceof OpsWriteError) {
      return opsJsonFailure(error.code, undefined, error.detailCode ? { detailCode: error.detailCode } : undefined)
    }
    return mapOpsRouteError(error)
  }
}
