// /chargeback-cases 专页的真实争议列表（dispute 表）。证据更新与提交走 ops-dispute-evidence-repo。

import type { getOpsDb } from '@/server/db'
import { DISPUTE_EVIDENCE_READ_ROLES } from '../../../../packages/db-repositories/src/ops-dispute-evidence-repo.ts'
import { verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export interface OpsChargebackRow {
  readonly id: string
  readonly tenantId: string
  readonly merchantName: string
  readonly provider: string
  readonly providerDisputeId: string
  readonly currency: string
  readonly amountMinor: string
  readonly reasonCode: string | null
  readonly status: 'OPEN' | 'SUBMITTED' | 'WON' | 'LOST'
  readonly evidenceDueAt: string | null
  readonly openedAt: string
  readonly checklist: readonly { readonly item: string; readonly status: string; readonly ref?: string; readonly note?: string }[]
}

export async function listOpsChargebackCasesFromDb(
  db: OpsDb,
  input: { readonly staffId: string; readonly email: string; readonly tenantIds?: readonly string[] },
): Promise<{ readonly staffRole: string; readonly cases: readonly OpsChargebackRow[] }> {
  const reason = '运营台读取支付争议与拒付专案队列'
  const staff = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    email: input.email,
    reason,
    allowedRoles: DISPUTE_EVIDENCE_READ_ROLES,
  })
  const rows = await db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const res = await tx.query<Record<string, unknown>>(
      `SELECT d.id, d.tenant_id, coalesce(nullif(t.display_name_zh, ''), t.legal_name) AS merchant_name,
              d.provider, d.provider_dispute_id, d.currency, d.amount_minor::text AS amount_minor, d.reason_code,
              d.status, d.evidence_due_at, d.opened_at, d.evidence_checklist
         FROM dispute d JOIN tenant t ON t.id = d.tenant_id
        WHERE $1::uuid[] IS NULL OR d.tenant_id = ANY($1::uuid[])
        ORDER BY d.opened_at DESC
        LIMIT 100`,
      [input.tenantIds ?? null],
    )
    return res.rows
  })
  return {
    staffRole: staff.staffRole,
    cases: rows.map((r) => ({
      id: String(r.id),
      tenantId: String(r.tenant_id),
      merchantName: String(r.merchant_name),
      provider: String(r.provider),
      providerDisputeId: String(r.provider_dispute_id),
      currency: String(r.currency),
      amountMinor: String(r.amount_minor),
      reasonCode: (r.reason_code as string | null) ?? null,
      status: r.status as OpsChargebackRow['status'],
      evidenceDueAt: r.evidence_due_at ? new Date(r.evidence_due_at as string).toISOString() : null,
      openedAt: new Date(r.opened_at as string).toISOString(),
      checklist: Array.isArray(r.evidence_checklist) ? (r.evidence_checklist as OpsChargebackRow['checklist']) : [],
    })),
  }
}
