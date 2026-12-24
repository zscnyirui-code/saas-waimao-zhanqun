// /compliance-map 真库读取：版权与商标举报、数据处理活动、子处理方。只读，不含任何样例数据。

import { requireOpsApiStaff } from '@/server/ops-api-http'
import { canStaffReadProcessingActivities, readOpsComplianceRegistryFromDb } from '@/server/ops-kyb-processing-api'
import { listOpsAbuseReportsFromDb, type OpsAbuseReportRecord } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import {
  listLatestSubprocessorsInDb,
  type OpsProcessingActivityRecord,
  type OpsSubprocessorRecord,
} from '../../../../packages/db-repositories/src/ops-processing-activity-repo.ts'

export interface OpsComplianceMapData {
  /** null：当前账号无权查看。 */
  readonly notices: readonly OpsAbuseReportRecord[] | null
  readonly registry: { readonly activities: readonly OpsProcessingActivityRecord[]; readonly subprocessors: readonly OpsSubprocessorRecord[] } | null
}

export async function loadOpsComplianceMapData(): Promise<OpsComplianceMapData> {
  const auth = await requireOpsApiStaff('运营台读取合规地图登记数据')
  if (auth instanceof Response) throw new Error('ops staff verification failed')
  const { db, staff, qaTenantIds } = auth
  const staffId = staff.staffId

  const [notices, registry] = await Promise.all([
    qaTenantIds
      ? null
      : Promise.all(['COPYRIGHT', 'TRADEMARK'].map((category) => listOpsAbuseReportsFromDb(db, { staffId, category, limit: 100 }))).then((lists) =>
          lists.flat().sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)),
        ),
    canStaffReadProcessingActivities(staff.staffRole)
      ? Promise.all([readOpsComplianceRegistryFromDb(db, { staffId, onlyLatestVersion: true }), listLatestSubprocessorsInDb(db, { staffId })]).then(
          ([snapshot, subprocessors]) => ({ activities: snapshot.activities, subprocessors }),
        )
      : null,
  ])
  return { notices, registry }
}
