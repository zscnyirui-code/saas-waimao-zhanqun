// 运营台侵权通知与监管来函快照接口 GET /api/ops/notice-authority/snapshot（直连 abuse_report 侵权类与 official_request）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { OPS_WRITE_ROLES } from '@/server/ops-finance-write'
import { type DisclosureParams, NOTICE_AUDIT_ACTIONS, NOTICE_CATEGORIES, NOTICE_TENANT_ACTIONS } from '@/server/ops-notice-writes'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

const shortCode = (id: string): string => id.slice(-6).toUpperCase()

interface AuditRow {
  readonly id: string
  readonly action: string
  readonly target_id: string
  readonly actor_id: string | null
  readonly metadata: Record<string, unknown>
  readonly created_at: Date | string
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取侵权通知与执法监管来函台账')
    if (auth instanceof Response) return auth

    const canWrite = OPS_WRITE_ROLES.has(auth.staff.staffRole) && !auth.qaTenantIds
    const payload = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取侵权与监管来函快照' }, async (tx) => {
      // 不成立（DISMISSED）的举报在举报处理页查看，不进四步流程。
      const noticesRes = await tx.query<{
        id: string
        tenant_id: string | null
        tenant_name: string | null
        category: string
        target_url: string
        description: string
        status: string
        resolution_note: string | null
        counter_notice_at: Date | string | null
        received_at: Date | string
        updated_at: Date | string
      }>(
        `SELECT r.id::text, r.tenant_id::text, COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                r.category, r.target_url, r.description, r.status, r.resolution_note, r.counter_notice_at, r.received_at, r.updated_at
           FROM abuse_report r
           LEFT JOIN tenant t ON t.id = r.tenant_id
          WHERE r.category = ANY($1::text[]) AND r.status <> 'DISMISSED'
          ORDER BY r.received_at DESC
          LIMIT 100`,
        [NOTICE_CATEGORIES],
      )

      const lettersRes = await tx.query<{
        id: string
        tenant_id: string | null
        tenant_name: string | null
        authority: string
        jurisdiction: string
        reference_no: string | null
        received_via: string
        status: string
        received_at: Date | string
        updated_at: Date | string
      }>(
        `SELECT o.id::text, o.tenant_id::text, COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                o.authority, o.jurisdiction, o.reference_no, o.received_via, o.status, o.received_at, o.updated_at
           FROM official_request o
           LEFT JOIN tenant t ON t.id = o.tenant_id
          ORDER BY o.received_at DESC
          LIMIT 100`,
      )

      const auditRes = await tx.query<AuditRow>(
        `SELECT id::text, action, target_id::text, actor_id::text, metadata, created_at
           FROM audit_log
          WHERE action = ANY($1::text[]) AND target_id = ANY($2::uuid[])
          ORDER BY created_at DESC`,
        [[...Object.values(NOTICE_AUDIT_ACTIONS), ...Object.values(NOTICE_TENANT_ACTIONS)], [...noticesRes.rows, ...lettersRes.rows].map((r) => r.id)],
      )
      const event = (targetId: string, action: string) => auditRes.rows.find((a) => a.target_id === targetId && a.action === action)

      const pendingRes = await tx.query<{ id: string; staff_id: string; params: DisclosureParams; confidential: boolean }>(
        `SELECT id::text, staff_id::text, params, confidential FROM staff_action
          WHERE status = 'PENDING_REVIEW' AND action_type = 'AUTHORITY_DISCLOSURE' AND target_type = 'official_request'`,
      )

      const notices = noticesRes.rows.map((n) => {
        const takedown = event(n.id, NOTICE_AUDIT_ACTIONS.takedown)
        const counter = event(n.id, NOTICE_AUDIT_ACTIONS.counter)
        const decision = event(n.id, NOTICE_AUDIT_ACTIONS.decision)
        const caseCode = `IP-${toIso(n.received_at).slice(0, 10).replaceAll('-', '')}-${shortCode(n.id)}`
        const tenantCode = n.tenant_id ? `TNT-${shortCode(n.tenant_id)}` : 'TNT-UNASSIGNED'
        return {
          noticeId: n.id,
          caseCode,
          tenantId: tenantCode,
          tenantCode,
          tenantName: n.tenant_name ?? '—',
          claimType: n.category,
          stage: decision
            ? 'decision_recorded'
            : n.counter_notice_at !== null
              ? 'counter_notice_received'
              : n.status === 'ACTIONED'
                ? 'takedown_applied'
                : 'pending_evidence',
          targetSummary: n.target_url,
          evidenceSummary: n.description,
          takedownSummary: n.status === 'ACTIONED' ? ((takedown?.metadata.summary as string | undefined) ?? n.resolution_note) : null,
          counterNotice:
            n.counter_notice_at === null
              ? null
              : {
                  counterNoticeId: `CNT-${shortCode(n.id)}`,
                  originalNoticeId: n.id,
                  respondentStatementSummary: counter?.metadata.summary ?? '',
                  receivedAtIso: toIso(n.counter_notice_at),
                },
          finalDecision: decision
            ? {
                outcome: decision.metadata.outcome,
                summary: decision.metadata.summary,
                decidedByRef: decision.actor_id,
                decidedAtIso: toIso(decision.created_at),
              }
            : null,
          createdAtIso: toIso(n.received_at),
          updatedAtIso: toIso(n.updated_at),
        }
      })

      const authorityLetters = lettersRes.rows.map((l) => {
        const verify = event(l.id, NOTICE_AUDIT_ACTIONS.verify)
        const disclose = event(l.id, NOTICE_AUDIT_ACTIONS.disclose)
        const pending = pendingRes.rows.find((p) => p.params.letterId === l.id)
        const tenantCode = l.tenant_id ? `TNT-${shortCode(l.tenant_id)}` : 'TNT-UNASSIGNED'
        return {
          letterId: l.id,
          externalReferenceNo: l.reference_no ?? `AUTH-${shortCode(l.id)}`,
          tenantId: tenantCode,
          tenantCode,
          tenantName: l.tenant_name ?? '—',
          authorityName: l.authority,
          jurisdictionCode: l.jurisdiction,
          channelDomain: l.received_via,
          // 来函要求的数据范围没有地方存，如实留空。
          requestedDataScopes: [],
          approvedDataScopes: verify?.metadata.approvedScopes ?? [],
          status:
            l.status === 'DECLINED'
              ? 'rejected_verification'
              : l.status === 'RESPONDED'
                ? 'disclosed_recorded'
                : l.status === 'IN_REVIEW' && verify
                  ? 'verified_scope_approved'
                  : 'pending_verification',
          verificationOutcome: verify
            ? {
                sourceVerified: verify.metadata.sourceAuthentic,
                jurisdictionVerified: verify.metadata.jurisdictionValid,
                rejectionReasonCode: verify.metadata.rejectionReasonCode,
                rejectionNote: verify.metadata.rejectionReasonCode ? verify.metadata.note : null,
                verifiedByRef: verify.actor_id,
                verifiedAtIso: toIso(verify.created_at),
              }
            : null,
          registrationSummary: disclose ? { ...disclose.metadata, reviewerRef: disclose.actor_id, recordedAtIso: toIso(disclose.created_at) } : null,
          pendingDisclosure: pending
            ? {
                reviewId: pending.id,
                initiatorStaffId: pending.staff_id,
                caseRegistrationNo: pending.params.caseRegistrationNo,
                permittedScopes: pending.params.permittedScopes,
                handlingSummary: pending.params.handlingSummary,
                reason: pending.params.reason,
                confidential: pending.confidential,
              }
            : null,
          receivedAtIso: toIso(l.received_at),
          updatedAtIso: toIso(l.updated_at),
        }
      })

      const auditEntries = auditRes.rows.map((a) => {
        const notice = notices.find((n) => n.noticeId === a.target_id)
        const letter = authorityLetters.find((l) => l.letterId === a.target_id)
        // 租户名下的行（商户看得到，只有步骤）与带文字的内部行同名归类。
        const merchantVisible = (Object.values(NOTICE_TENANT_ACTIONS) as string[]).includes(a.action)
        const actionType =
          a.action === NOTICE_AUDIT_ACTIONS.takedown || a.action === NOTICE_TENANT_ACTIONS.takedown
            ? 'INFRINGEMENT_TAKEDOWN'
            : a.action === NOTICE_AUDIT_ACTIONS.counter || a.action === NOTICE_TENANT_ACTIONS.counter
              ? 'COUNTER_NOTICE_LINKED'
              : a.action === NOTICE_AUDIT_ACTIONS.decision || a.action === NOTICE_TENANT_ACTIONS.decision
                ? 'INFRINGEMENT_DECISION_RECORDED'
                : a.action === NOTICE_AUDIT_ACTIONS.disclose
                  ? 'AUTHORITY_DISCLOSURE'
                  : a.metadata.rejectionReasonCode
                    ? 'AUTHORITY_VERIFICATION_REJECTED'
                    : 'AUTHORITY_SCOPE_VERIFIED'
        return {
          auditId: `AUD-${shortCode(a.id)}`,
          tenantCode: notice?.tenantCode ?? letter?.tenantCode ?? 'TNT-UNASSIGNED',
          caseRef: notice?.caseCode ?? letter?.externalReferenceNo ?? '',
          actionType,
          riskLevel: actionType === 'AUTHORITY_DISCLOSURE' ? 'HIGH' : 'NORMAL',
          // 带员工文字的行都不挂租户，商户看不到。
          confidential: !merchantVisible,
          actorRef: a.actor_id,
          reviewerRef: null,
          summary: String(a.metadata.summary ?? a.metadata.handlingSummary ?? a.metadata.note ?? ''),
          permittedScopes: (a.metadata.permittedScopes ?? a.metadata.approvedScopes ?? []) as unknown,
          createdAtIso: toIso(a.created_at),
        }
      })

      return { canWrite, legalTemplatesConfigured: false, notices, authorityLetters, auditEntries, generatedAtIso: new Date().toISOString() }
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
