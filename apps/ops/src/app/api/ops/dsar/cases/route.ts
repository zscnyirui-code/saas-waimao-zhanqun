// 运营台数据主体请求（DSAR）工作流快照接口 GET /api/ops/dsar/cases（直连 data_subject_request）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string | null): string | null {
  if (!val) return null
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取数据主体请求 DSAR 案件队列')
    if (auth instanceof Response) return auth

    const canWrite = auth.staff.opsRole === 'OPS_RISK' || auth.staff.opsRole === 'OPS_SUPER_ADMIN'
    const cases = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取 DSAR 请求台账' }, async (tx) => {
      const res = await tx.query<{
        id: string
        tenant_id: string
        request_type: string
        subject_kind: string
        controller: string
        jurisdiction: string | null
        status: string
        received_at: Date | string
        identity_verified_at: Date | string | null
        due_at: Date | string | null
        completed_at: Date | string | null
      }>(
        `SELECT id::text AS id,
                tenant_id::text AS tenant_id,
                request_type,
                subject_kind,
                controller,
                jurisdiction,
                status,
                received_at,
                identity_verified_at,
                due_at,
                completed_at
           FROM data_subject_request
          ORDER BY received_at DESC
          LIMIT 100`,
      )

      return res.rows.map((r) => ({
        caseId: r.id,
        tenantId: r.tenant_id,
        responsibilityRole: r.controller === 'MERCHANT' ? 'PROCESSOR_ASSIST' : 'PLATFORM_CONTROLLER',
        requestKind: r.request_type,
        regulation: r.jurisdiction === 'MY' ? 'PDPA_MY' : r.jurisdiction === 'SG' ? 'PDPA_SG' : 'GDPR',
        status: r.status,
        receivedAt: toIso(r.received_at),
        dueAt: toIso(r.due_at),
        completedAt: toIso(r.completed_at),
        legalHoldActive: false,
        verification: {
          verified: r.identity_verified_at !== null,
          verifiedAt: toIso(r.identity_verified_at),
          lockedTenantId: r.tenant_id,
        },
        subsystems: [],
      }))
    })

    return opsJsonOk({ canWrite, cases })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
