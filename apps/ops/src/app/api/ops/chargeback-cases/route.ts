// 运营台拒付争议专案快照接口 GET /api/ops/chargeback-cases（直连 dispute 与 tenant）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string | null): string | null {
  if (!val) return null
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取支付争议与拒付专案队列')
    if (auth instanceof Response) return auth

    const canWrite = auth.staff.opsRole === 'OPS_RISK' || auth.staff.opsRole === 'OPS_SUPER_ADMIN'
    const cases = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取 dispute 拒付专案快照' }, async (tx) => {
      const res = await tx.query<{
        id: string
        tenant_id: string
        merchant_name: string
        provider: string
        provider_dispute_id: string
        currency: string
        amount_minor: string
        reason_code: string | null
        status: string
        evidence_due_at: Date | string | null
        evidence_checklist: unknown
        opened_at: Date | string
      }>(
        `SELECT d.id::text AS id,
                d.tenant_id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS merchant_name,
                d.provider,
                d.provider_dispute_id,
                d.currency,
                d.amount_minor::text AS amount_minor,
                d.reason_code,
                d.status,
                d.evidence_due_at,
                d.evidence_checklist,
                d.opened_at
           FROM dispute d
           JOIN tenant t ON t.id = d.tenant_id
          ORDER BY d.opened_at DESC
          LIMIT 100`,
      )

      return res.rows.map((r) => ({
        caseId: r.id,
        tenantId: r.tenant_id,
        merchantName: r.merchant_name,
        provider: r.provider,
        externalDisputeRef: r.provider_dispute_id,
        currency: r.currency === 'MYR' ? 'MYR' : 'USD',
        amountMinor: r.amount_minor,
        reasonCode: r.reason_code ?? 'GENERAL_DISPUTE',
        status:
          r.status === 'WON'
            ? 'ADJUDICATED_MERCHANT_WON'
            : r.status === 'LOST'
              ? 'ADJUDICATED_MERCHANT_LOST'
              : r.status === 'SUBMITTED'
                ? 'UNDER_INSTITUTION_REVIEW'
                : 'EVIDENCE_INCOMPLETE',
        evidenceDueAt: toIso(r.evidence_due_at),
        openedAt: toIso(r.opened_at),
        evidenceChecklist: Array.isArray(r.evidence_checklist) ? r.evidence_checklist : [],
      }))
    })

    return opsJsonOk({ canWrite, cases })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
