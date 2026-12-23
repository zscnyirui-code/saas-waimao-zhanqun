// 运营台侵权通知与监管来函快照接口 GET /api/ops/notice-authority/snapshot（直连 abuse_report 侵权类与 official_request）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string | null): string {
  if (!val) return new Date().toISOString()
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取侵权通知与执法监管来函台账')
    if (auth instanceof Response) return auth

    const payload = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取侵权与监管来函快照' }, async (tx) => {
      const noticesRes = await tx.query<{
        id: string
        tenant_id: string | null
        category: string
        target_url: string
        description: string
        status: string
        counter_notice_at: Date | string | null
        received_at: Date | string
      }>(
        `SELECT id::text AS id,
                tenant_id::text AS tenant_id,
                category,
                target_url,
                description,
                status,
                counter_notice_at,
                received_at
           FROM abuse_report
          WHERE category IN ('COPYRIGHT', 'TRADEMARK', 'COUNTERFEIT', 'IMPERSONATION')
          ORDER BY received_at DESC
          LIMIT 100`,
      )

      const lettersRes = await tx.query<{
        id: string
        tenant_id: string | null
        authority: string
        jurisdiction: string
        request_type: string
        reference_no: string | null
        summary: string
        status: string
        notification_prohibited: boolean
        received_at: Date | string
        due_at: Date | string | null
      }>(
        `SELECT id::text AS id,
                tenant_id::text AS tenant_id,
                authority,
                jurisdiction,
                request_type,
                reference_no,
                summary,
                status,
                notification_prohibited,
                received_at,
                due_at
           FROM official_request
          ORDER BY received_at DESC
          LIMIT 100`,
      )

      return {
        notices: noticesRes.rows.map((n, idx) => ({
          noticeId: n.id,
          caseCode: `NTC-${String(idx + 1).padStart(4, '0')}`,
          tenantCode: n.tenant_id ? `TNT-${n.tenant_id.slice(0, 6).toUpperCase()}` : 'TNT-UNASSIGNED',
          claimType: n.category === 'TRADEMARK' ? 'TRADEMARK' : 'COPYRIGHT',
          stage:
            n.counter_notice_at !== null
              ? 'counter_notice_received'
              : n.status === 'ACTIONED'
                ? 'takedown_executed'
                : n.status === 'DISMISSED'
                  ? 'closed_rejected'
                  : 'pending_evidence',
          targetUrl: n.target_url,
          claimSummary: n.description,
          receivedAtIso: toIso(n.received_at),
        })),
        authorityLetters: lettersRes.rows.map((l, idx) => ({
          letterId: l.id,
          docketCode: l.reference_no ?? `AUTH-${String(idx + 1).padStart(4, '0')}`,
          authorityName: l.authority,
          jurisdictionCode: l.jurisdiction,
          requestKind: l.request_type,
          summary: l.summary,
          status: l.status,
          gagOrderActive: l.notification_prohibited,
          receivedAtIso: toIso(l.received_at),
          dueAtIso: l.due_at ? toIso(l.due_at) : null,
        })),
      }
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
