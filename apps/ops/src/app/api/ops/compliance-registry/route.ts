import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import {
  appendOpsComplianceActivityFromApi,
  canReadOpsComplianceRegistry,
  canWriteOpsComplianceRegistry,
  readOpsComplianceRegistrySnapshotFromDb,
} from '@/server/ops-compliance-registry'

export const dynamic = 'force-dynamic'

function resolveLocationCountryParam(url: URL): string | null {
  const direct = url.searchParams.get('locationCountry')?.trim()
  if (direct) return direct
  const jurisdiction = url.searchParams.get('jurisdiction')?.trim().toUpperCase()
  if (jurisdiction && /^[A-Z]{2}$/.test(jurisdiction) && jurisdiction !== 'EU') return jurisdiction
  return null
}

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取 O30/O46 数据处理活动与数据地图')
    if (auth instanceof Response) return auth

    if (auth.qaTenantIds || !canReadOpsComplianceRegistry(auth.staff.staffRole)) {
      return opsJsonFailure('forbidden')
    }

    const url = new URL(request.url)
    const rawCode = url.searchParams.get('code')?.trim() || null
    const snapshot = await readOpsComplianceRegistrySnapshotFromDb(auth.db, {
      staffId: auth.staff.staffId,
      code: rawCode,
      onlyLatestVersion: url.searchParams.get('onlyLatest') === 'true',
      locationCountry: resolveLocationCountryParam(url),
    })

    return opsJsonOk({
      canWrite: canWriteOpsComplianceRegistry(auth.staff.staffRole),
      staffRole: auth.staff.staffRole,
      activities: snapshot.activities,
      dataMap: snapshot.dataMap,
      subprocessors: snapshot.subprocessors,
      retentionPolicies: snapshot.retentionPolicies,
      policyVersions: snapshot.policyVersions,
      auditHistory: snapshot.auditHistory,
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: '运营台接口追加数据处理活动新版本' })
    if (mut instanceof Response) return mut

    if (!canWriteOpsComplianceRegistry(mut.staff.staffRole)) {
      return opsJsonFailure('forbidden')
    }

    const result = await appendOpsComplianceActivityFromApi(mut.db, {
      staffId: mut.staff.staffId,
      body: mut.body,
    })

    if (!result.ok) {
      if (result.code === 'idempotency_key_conflict') {
        return opsJsonFailure('conflict', 409, { conflictCode: result.code })
      }
      if (result.code === 'effective_from_before_previous') {
        return opsJsonFailure('conflict', 409, {
          conflictCode: result.code,
          previousVersion: result.previousVersion,
          previousEffectiveFromIso: result.previousEffectiveFromIso,
        })
      }
      return opsJsonFailure('validation_failed', 422, {
        validationCode: result.code,
        unknownCodes: result.unknownCodes,
      })
    }

    return opsJsonOk(
      {
        activity: result.activity,
        staffActionId: result.staffActionId,
      },
      201,
    )
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
