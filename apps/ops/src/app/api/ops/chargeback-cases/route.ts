// 运营台拒付争议专案快照接口 GET /api/ops/chargeback-cases（直连 dispute 与 tenant）。
import { scrubRawUuids } from '@/app/chargeback-cases/chargeback-case-model'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { resolveOpsDisputeUuidInDb, toChargebackCaseRef, toChargebackTenantRef } from '@/server/ops-chargeback'
import {
  DISPUTE_EVIDENCE_READ_ROLES,
  DISPUTE_EVIDENCE_WRITE_ROLES,
  type DisputeEvidenceItemKind,
  type DisputeEvidenceItemStatus,
  submitDisputeEvidence,
  updateEvidenceItem,
} from '../../../../../../../packages/db-repositories/src/ops-dispute-evidence-repo.ts'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string | null): string | null {
  if (!val) return null
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

export async function GET(request?: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取支付争议与拒付专案队列')
    if (auth instanceof Response) return auth

    if (!(DISPUTE_EVIDENCE_READ_ROLES as readonly string[]).includes(auth.staff.staffRole)) {
      return opsJsonFailure('forbidden')
    }
    const params = request ? new URL(request.url).searchParams : null
    const statusFilter = (params?.get('status') ?? 'ALL').trim().toUpperCase()
    const keyword = (params?.get('keyword') ?? params?.get('q') ?? '').trim().toLowerCase()

    const canWrite = !auth.qaTenantIds && (DISPUTE_EVIDENCE_WRITE_ROLES as readonly string[]).includes(auth.staff.staffRole)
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
          WHERE ($1::uuid[] IS NULL OR d.tenant_id = ANY($1::uuid[]))
          ORDER BY d.opened_at DESC
          LIMIT 100`,
        [auth.qaTenantIds ?? null],
      )

      const mapped = res.rows.map((r) => {
        const checklist = Array.isArray(r.evidence_checklist) ? r.evidence_checklist : []
        const allReady =
          checklist.length > 0 && checklist.every((item) => typeof item === 'object' && item !== null && (item as { status?: unknown }).status === 'READY')
        const mappedStatus =
          r.status === 'WON'
            ? 'ADJUDICATED_MERCHANT_WON'
            : r.status === 'LOST'
              ? 'ADJUDICATED_MERCHANT_LOST'
              : r.status === 'SUBMITTED'
                ? 'UNDER_INSTITUTION_REVIEW'
                : allReady
                  ? 'EVIDENCE_READY'
                  : 'EVIDENCE_INCOMPLETE'
        return {
          rawStatus: r.status,
          caseId: toChargebackCaseRef(r.id),
          tenantId: toChargebackTenantRef(r.tenant_id),
          merchantName: scrubRawUuids(r.merchant_name, 'TNT'),
          provider: r.provider,
          externalDisputeRef: scrubRawUuids(r.provider_dispute_id, 'CBC'),
          currency: r.currency === 'MYR' ? 'MYR' : 'USD',
          amountMinor: r.amount_minor,
          reasonCode: scrubRawUuids(r.reason_code ?? 'GENERAL_DISPUTE', 'CBC'),
          status: mappedStatus,
          evidenceDueAt: toIso(r.evidence_due_at),
          openedAt: toIso(r.opened_at),
          evidenceChecklist: checklist,
        }
      })

      return mapped
        .filter((item) => {
          if (statusFilter && statusFilter !== 'ALL' && item.status !== statusFilter && item.rawStatus !== statusFilter) {
            return false
          }
          if (!keyword) return true
          const haystack = `${item.caseId} ${item.tenantId} ${item.merchantName} ${item.provider} ${item.externalDisputeRef} ${item.reasonCode}`.toLowerCase()
          return haystack.includes(keyword)
        })
        .map(({ rawStatus: _rawStatus, ...rest }) => rest)
    })

    return opsJsonOk({ canWrite, cases })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

/** 更新一项举证材料，或把证据齐全的争议记为已提交。支持 CBK-XXXXXXXX 短编号与 UUID，角色与截止时间的限制在仓储里。 */
export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台处理拒付举证' })
    if (auth instanceof Response) return auth
    const { action, disputeId, item, status, ref, reason, idempotencyKey } = auth.body
    if (typeof disputeId !== 'string') return opsJsonFailure('invalid_input')

    const resolvedDisputeId = await resolveOpsDisputeUuidInDb(auth.db, {
      staffId: auth.staff.staffId,
      disputeIdOrRef: disputeId,
    })
    if (!resolvedDisputeId) return opsJsonFailure('invalid_input')

    const actor = { staffId: auth.staff.staffId, disputeId: resolvedDisputeId }

    const result =
      action === 'evidence' && (ref === undefined || (typeof ref === 'string' && ref.length <= 500))
        ? await updateEvidenceItem(auth.db, {
            ...actor,
            item: item as DisputeEvidenceItemKind,
            status: status as DisputeEvidenceItemStatus,
            ref,
          })
        : action === 'submit'
          ? await submitDisputeEvidence(auth.db, { ...actor, reason: reason as string, idempotencyKey: idempotencyKey as string })
          : null
    if (!result) return opsJsonFailure('invalid_input')
    return result.ok ? opsJsonOk({ ok: true }) : opsJsonFailure('conflict', 409, { reason: result.code })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
