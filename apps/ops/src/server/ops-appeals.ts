// 运营台 /appeals：商户对处置的申诉记录（enforcement_action），只读。
import { requireOpsApiStaff } from '@/server/ops-api-http'

export interface OpsAppealRow {
  readonly id: string
  readonly tenant: string
  readonly submittedAtIso: string
  readonly outcome: 'UPHELD' | 'OVERTURNED' | null
}

/** 读不到返回 null，页面如实显示读取失败 */
export async function loadOpsAppeals(): Promise<readonly OpsAppealRow[] | null> {
  try {
    const auth = await requireOpsApiStaff('运营台读取申诉记录')
    if (auth instanceof Response) return null
    return await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取申诉记录' }, async (tx) => {
      const res = await tx.query<{ id: string; tenant: string; appeal_submitted_at: Date; appeal_outcome: 'UPHELD' | 'OVERTURNED' | null }>(
        `SELECT e.id::text AS id, t.legal_name AS tenant, e.appeal_submitted_at, e.appeal_outcome
           FROM enforcement_action e JOIN tenant t ON t.id = e.tenant_id
          WHERE e.appeal_submitted_at IS NOT NULL
          ORDER BY e.appeal_submitted_at DESC LIMIT 100`,
      )
      return res.rows.map((r) => ({
        id: r.id,
        tenant: r.tenant,
        submittedAtIso: new Date(r.appeal_submitted_at).toISOString(),
        outcome: r.appeal_outcome,
      }))
    })
  } catch {
    return null
  }
}
