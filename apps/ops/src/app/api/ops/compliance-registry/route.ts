import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import {
  appendOpsProcessingActivityFromApi,
  canStaffReadProcessingActivities,
  canStaffWriteProcessingActivities,
  readOpsComplianceRegistryFromDb,
} from '@/server/ops-kyb-processing-api'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取 O30/O46 数据处理活动与数据地图')
    if (auth instanceof Response) return auth

    if (!canStaffReadProcessingActivities(auth.staff.staffRole)) {
      return opsJsonFailure('forbidden')
    }

    const url = new URL(request.url)
    const snapshot = await readOpsComplianceRegistryFromDb(auth.db, {
      staffId: auth.staff.staffId,
      code: url.searchParams.get('code'),
      onlyLatestVersion: url.searchParams.get('onlyLatest') === 'true',
      locationCountry: url.searchParams.get('locationCountry'),
    })

    return opsJsonOk({
      canWrite: canStaffWriteProcessingActivities(auth.staff.staffRole),
      staffRole: auth.staff.staffRole,
      activities: snapshot.activities,
      dataMap: snapshot.dataMap,
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: '运营台接口追加数据处理活动新版本' })
    if (mut instanceof Response) return mut

    if (!canStaffWriteProcessingActivities(mut.staff.staffRole)) {
      return opsJsonFailure('forbidden')
    }

    const result = await appendOpsProcessingActivityFromApi(mut.db, {
      staffId: mut.staff.staffId,
      body: mut.body,
    })

    if (!result.ok) {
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
