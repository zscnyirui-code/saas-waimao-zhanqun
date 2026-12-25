// 运营台 /compliance-map 的只读真库快照：知识产权投诉（abuse_report，支持 qaTenantIds 隔离）、当前有效的数据处理活动（数据地图）、
// 子处理方清单与现行法务文档版本。处置动作在各自的专页做，这里不写任何数据。
import { requireOpsApiStaff } from '@/server/ops-api-http'
import { canStaffReadProcessingActivities, readOpsComplianceRegistryFromDb } from '@/server/ops-kyb-processing-api'

export interface ComplianceMapData {
  readonly complaints: readonly {
    readonly id: string
    readonly category: string
    readonly status: string
    readonly tenantName: string | null
    readonly targetUrl: string
    readonly receivedAt: string
    readonly counterNoticeAt: string | null
  }[]
  /** null：当前员工角色无权读取处理活动登记 */
  readonly dataMap: Awaited<ReturnType<typeof readOpsComplianceRegistryFromDb>>['dataMap'] | null
  readonly subprocessors: readonly {
    readonly code: string
    readonly version: number
    readonly name: string
    readonly purpose: string
    readonly locations: readonly string[]
    readonly effectiveFrom: string
  }[]
  readonly policies: readonly { readonly docType: string; readonly version: string; readonly effectiveAt: string; readonly reaccept: boolean }[]
}

const iso = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString())

/** 读不到（未登录员工、未连库、查询失败）返回 null，页面如实显示读取失败 */
export async function loadComplianceMap(): Promise<ComplianceMapData | null> {
  try {
    const auth = await requireOpsApiStaff('运营台读取合规总览')
    if (auth instanceof Response) return null
    const { db, staff, qaTenantIds } = auth
    const qaIdsParam = Array.isArray(qaTenantIds) ? qaTenantIds : null
    const dataMap = canStaffReadProcessingActivities(staff.staffRole) ? (await readOpsComplianceRegistryFromDb(db, { staffId: staff.staffId })).dataMap : null
    return await db.asPlatform({ staffId: staff.staffId, reason: '运营台读取合规总览' }, async (tx) => {
      const complaints = await tx.query<{
        id: string
        category: string
        status: string
        tenant_name: string | null
        target_url: string
        received_at: Date
        counter_notice_at: Date | null
      }>(
        `SELECT a.id::text AS id, a.category, a.status, COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                a.target_url, a.received_at, a.counter_notice_at
           FROM abuse_report a LEFT JOIN tenant t ON t.id = a.tenant_id
          WHERE a.category IN ('COPYRIGHT', 'TRADEMARK')
            AND ($1::uuid[] IS NULL OR a.tenant_id = ANY($1::uuid[]))
          ORDER BY a.received_at DESC LIMIT 50`,
        [qaIdsParam],
      )
      const subprocessors = await tx.query<{ code: string; version: number; name: string; purpose: string; locations: string[]; effective_from: Date }>(
        `SELECT code, version, name, purpose, locations, effective_from FROM subprocessor
          WHERE effective_until IS NULL OR effective_until > now() ORDER BY code, version DESC`,
      )
      const policies = await tx.query<{ doc_type: string; version: string; effective_at: Date; requires_reacceptance: boolean }>(
        `SELECT DISTINCT ON (doc_type) doc_type, version, effective_at, requires_reacceptance FROM legal_document_version
          WHERE effective_at <= now() ORDER BY doc_type, effective_at DESC`,
      )
      return {
        complaints: complaints.rows.map((r) => ({
          id: r.id,
          category: r.category,
          status: r.status,
          tenantName: r.tenant_name,
          targetUrl: r.target_url,
          receivedAt: iso(r.received_at) as string,
          counterNoticeAt: iso(r.counter_notice_at),
        })),
        dataMap,
        subprocessors: subprocessors.rows.map((r) => ({ ...r, effectiveFrom: iso(r.effective_from) as string })),
        policies: policies.rows.map((r) => ({
          docType: r.doc_type,
          version: r.version,
          effectiveAt: iso(r.effective_at) as string,
          reaccept: r.requires_reacceptance,
        })),
      }
    })
  } catch {
    return null
  }
}
