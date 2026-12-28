// /chargeback-cases 专页的真实争议列表（dispute 表）。证据更新与提交走 ops-dispute-evidence-repo。

import { scrubRawUuids } from '@/app/chargeback-cases/chargeback-case-model'
import { toMerchantRef } from '@/app/merchant-ref'
import type { getOpsDb } from '@/server/db'
import { DISPUTE_EVIDENCE_READ_ROLES } from '../../../../packages/db-repositories/src/ops-dispute-evidence-repo.ts'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

const SHORT_DISPUTE_REF_RE = /^(?:CBK|CBC)-([A-F0-9]{6,12})$/i

export function toChargebackCaseRef(disputeUuid: string): string {
  return `CBK-${disputeUuid.replaceAll('-', '').slice(-8).toUpperCase()}`
}

export function toChargebackTenantRef(tenantUuid: string): string {
  return toMerchantRef(tenantUuid, 'TNT')
}

export async function resolveOpsDisputeUuidInDb(
  db: OpsDb,
  input: {
    readonly staffId: string
    readonly disputeIdOrRef: string
    readonly tenantIds?: readonly string[]
  },
): Promise<string | null> {
  const trimmed = input.disputeIdOrRef.trim()
  if (!trimmed) return null
  if (isValidOpsUuid(trimmed)) {
    return trimmed.toLowerCase()
  }
  const match = SHORT_DISPUTE_REF_RE.exec(trimmed)
  if (!match?.[1]) return null
  const suffix = match[1].toLowerCase()
  return db.asPlatform({ staffId: input.staffId, reason: '运营台解析拒付争议短编号' }, async (tx) => {
    const res = await tx.query<{ id: string }>(
      `SELECT d.id::text AS id
         FROM dispute d
        WHERE RIGHT(REPLACE(LOWER(d.id::text), '-', ''), $1::int) = $2
          AND ($3::uuid[] IS NULL OR d.tenant_id = ANY($3::uuid[]))
        ORDER BY d.opened_at DESC
        LIMIT 2`,
      [suffix.length, suffix, input.tenantIds ?? null],
    )
    if (res.rows.length !== 1 || !res.rows[0]) return null
    return res.rows[0].id.toLowerCase()
  })
}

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
      `SELECT d.id::text AS id, d.tenant_id::text AS tenant_id, coalesce(nullif(btrim(t.display_name_zh), ''), t.legal_name) AS merchant_name,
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
    cases: rows.map((r) => {
      const rawChecklist = Array.isArray(r.evidence_checklist) ? (r.evidence_checklist as OpsChargebackRow['checklist']) : []
      return {
        id: toChargebackCaseRef(String(r.id)),
        tenantId: toChargebackTenantRef(String(r.tenant_id)),
        merchantName: scrubRawUuids(String(r.merchant_name), 'TNT'),
        provider: String(r.provider),
        providerDisputeId: scrubRawUuids(String(r.provider_dispute_id), 'CBC'),
        currency: String(r.currency),
        amountMinor: String(r.amount_minor),
        reasonCode: r.reason_code ? scrubRawUuids(String(r.reason_code), 'CBC') : null,
        status: r.status as OpsChargebackRow['status'],
        evidenceDueAt: r.evidence_due_at ? new Date(r.evidence_due_at as string).toISOString() : null,
        openedAt: new Date(r.opened_at as string).toISOString(),
        checklist: rawChecklist.map((entry) => ({
          item: entry.item,
          status: entry.status,
          ...(typeof entry.ref === 'string' ? { ref: scrubRawUuids(entry.ref, 'CBC') } : {}),
          ...(typeof entry.note === 'string' ? { note: scrubRawUuids(entry.note, 'CBC') } : {}),
        })),
      }
    }),
  }
}
