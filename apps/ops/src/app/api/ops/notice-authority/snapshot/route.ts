// 运营台侵权通知与监管来函快照接口 GET /api/ops/notice-authority/snapshot（直连 abuse_report 侵权类与 official_request）。
import { toMerchantRef } from '@/app/merchant-ref'
import {
  type AuthorityDataScopeKey,
  FORBIDDEN_AUTHORITY_DATA_SCOPES,
  maskStaffShortRef,
  PERMITTED_AUTHORITY_DATA_SCOPES,
  scrubRawUuids,
} from '@/app/notice-authority/notice-authority-model'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { OPS_WRITE_ROLES } from '@/server/ops-finance-write'
import { type DisclosureParams, NOTICE_AUDIT_ACTIONS, NOTICE_CATEGORIES, NOTICE_TENANT_ACTIONS } from '@/server/ops-notice-writes'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

const shortCode = (id: string): string => id.slice(-6).toUpperCase()

const VALID_REQUESTED_SCOPES = new Set<string>([...PERMITTED_AUTHORITY_DATA_SCOPES, ...FORBIDDEN_AUTHORITY_DATA_SCOPES])

interface AuditRow {
  readonly id: string
  readonly action: string
  readonly target_id: string
  readonly actor_id: string | null
  readonly access_reason: string | null
  readonly metadata: Record<string, unknown>
  readonly created_at: Date | string
}

interface NoticeSqlRow {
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
}

interface LetterSqlRow {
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
}

export async function GET(request?: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取侵权通知与执法监管来函台账')
    if (auth instanceof Response) return auth

    // 受限 QA 测试会话不得跨租户读取举报人信息或保密司法协查来函（与 proxy 及 intake 守卫一致）。
    if (auth.qaTenantIds) {
      return opsJsonFailure('forbidden')
    }

    const url = request ? new URL(request.url) : null
    const rawCategory = url?.searchParams.get('category')?.trim().toUpperCase()
    const categoryFilter = rawCategory === 'INFRINGEMENT' || rawCategory === 'AUTHORITY' ? rawCategory : 'ALL'
    const keyword = url?.searchParams.get('keyword')?.trim() ?? ''
    const kwLower = keyword.toLowerCase()
    const kwLike = keyword ? `%${keyword.replace(/[%_\\]/g, '\\$&')}%` : null

    const canWrite = OPS_WRITE_ROLES.has(auth.staff.staffRole)
    const payload = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取侵权与监管来函快照' }, async (tx) => {
      // 不成立（DISMISSED）的举报在举报处理页查看，不进四步流程。
      const noticesRes =
        categoryFilter === 'AUTHORITY'
          ? { rows: [] as NoticeSqlRow[] }
          : await tx.query<NoticeSqlRow>(
              `SELECT r.id::text, r.tenant_id::text, COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                      r.category, r.target_url, r.description, r.status, r.resolution_note, r.counter_notice_at, r.received_at, r.updated_at
                 FROM abuse_report r
                 LEFT JOIN tenant t ON t.id = r.tenant_id
                WHERE r.category = ANY($1::text[]) AND r.status <> 'DISMISSED'
                ORDER BY
                  CASE
                    WHEN $2::text IS NOT NULL AND (
                      r.id::text ILIKE $2 OR COALESCE(r.tenant_id::text, '') ILIKE $2 OR
                      COALESCE(t.display_name_zh, '') ILIKE $2 OR COALESCE(t.legal_name, '') ILIKE $2 OR
                      r.target_url ILIKE $2 OR r.description ILIKE $2
                    ) THEN 0
                    ELSE 1
                  END,
                  r.received_at DESC
                LIMIT 200`,
              [NOTICE_CATEGORIES, kwLike],
            )

      const lettersRes =
        categoryFilter === 'INFRINGEMENT'
          ? { rows: [] as LetterSqlRow[] }
          : await tx.query<LetterSqlRow>(
              `SELECT o.id::text, o.tenant_id::text, COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                      o.authority, o.jurisdiction, o.reference_no, o.received_via, o.status, o.received_at, o.updated_at
                 FROM official_request o
                 LEFT JOIN tenant t ON t.id = o.tenant_id
                ORDER BY
                  CASE
                    WHEN $1::text IS NOT NULL AND (
                      o.id::text ILIKE $1 OR COALESCE(o.tenant_id::text, '') ILIKE $1 OR
                      COALESCE(t.display_name_zh, '') ILIKE $1 OR COALESCE(t.legal_name, '') ILIKE $1 OR
                      o.authority ILIKE $1 OR COALESCE(o.reference_no, '') ILIKE $1 OR o.jurisdiction ILIKE $1
                    ) THEN 0
                    ELSE 1
                  END,
                  o.received_at DESC
                LIMIT 200`,
              [kwLike],
            )

      const targetIds = [...noticesRes.rows, ...lettersRes.rows].map((r) => r.id)
      const auditRes =
        targetIds.length === 0
          ? { rows: [] as AuditRow[] }
          : await tx.query<AuditRow>(
              `SELECT id::text, action, target_id::text, actor_id::text, access_reason, metadata, created_at
                 FROM audit_log
                WHERE action = ANY($1::text[]) AND target_id = ANY($2::uuid[])
                ORDER BY created_at DESC`,
              [[...Object.values(NOTICE_AUDIT_ACTIONS), ...Object.values(NOTICE_TENANT_ACTIONS), 'official_request.register'], targetIds],
            )
      const event = (targetId: string, action: string) => auditRes.rows.find((a) => a.target_id === targetId && a.action === action)

      const pendingRes =
        lettersRes.rows.length === 0
          ? { rows: [] as { id: string; staff_id: string; params: DisclosureParams; confidential: boolean }[] }
          : await tx.query<{ id: string; staff_id: string; params: DisclosureParams; confidential: boolean }>(
              `SELECT id::text, staff_id::text, params, confidential FROM staff_action
                WHERE status = 'PENDING_REVIEW' AND action_type = 'AUTHORITY_DISCLOSURE' AND target_type = 'official_request'`,
            )

      const allNotices = noticesRes.rows.map((n) => {
        const takedown = event(n.id, NOTICE_AUDIT_ACTIONS.takedown)
        const counter = event(n.id, NOTICE_AUDIT_ACTIONS.counter)
        const decision = event(n.id, NOTICE_AUDIT_ACTIONS.decision)
        const caseCode = `IP-${toIso(n.received_at).slice(0, 10).replaceAll('-', '')}-${shortCode(n.id)}`
        const tenantCode = n.tenant_id ? toMerchantRef(n.tenant_id, 'TNT') : 'TNT-UNASSIGNED'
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
                decidedByRef: decision.actor_id ? maskStaffShortRef(decision.actor_id) : 'STF-SYSTEM',
                decidedAtIso: toIso(decision.created_at),
              }
            : null,
          createdAtIso: toIso(n.received_at),
          updatedAtIso: toIso(n.updated_at),
        }
      })

      const allLetters = lettersRes.rows.map((l) => {
        const reg = event(l.id, 'official_request.register')
        const verify = event(l.id, NOTICE_AUDIT_ACTIONS.verify)
        const disclose = event(l.id, NOTICE_AUDIT_ACTIONS.disclose)
        const pending = pendingRes.rows.find((p) => p.params.letterId === l.id)
        const tenantCode = l.tenant_id ? toMerchantRef(l.tenant_id, 'TNT') : 'TNT-UNASSIGNED'
        const recordedRequestedScopes: AuthorityDataScopeKey[] = Array.isArray(reg?.metadata.requestedDataScopes)
          ? reg.metadata.requestedDataScopes.filter((s): s is AuthorityDataScopeKey => typeof s === 'string' && VALID_REQUESTED_SCOPES.has(s))
          : []
        return {
          letterId: l.id,
          externalReferenceNo: l.reference_no ?? `AUTH-${shortCode(l.id)}`,
          tenantId: tenantCode,
          tenantCode,
          tenantName: l.tenant_name ?? '—',
          authorityName: l.authority,
          jurisdictionCode: l.jurisdiction,
          channelDomain: l.received_via,
          requestedDataScopes: recordedRequestedScopes,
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
                verifiedByRef: verify.actor_id ? maskStaffShortRef(verify.actor_id) : 'STF-SYSTEM',
                verifiedAtIso: toIso(verify.created_at),
              }
            : null,
          registrationSummary: disclose
            ? {
                caseRegistrationNo: String(disclose.metadata.caseRegistrationNo ?? ''),
                permittedScopes: Array.isArray(disclose.metadata.permittedScopes) ? disclose.metadata.permittedScopes : [],
                handlingSummary: String(disclose.metadata.handlingSummary ?? ''),
                confidential: Boolean(disclose.metadata.confidential),
                reviewerRef: disclose.actor_id ? maskStaffShortRef(disclose.actor_id) : 'STF-REVIEW',
                recordedAtIso: toIso(disclose.created_at),
              }
            : null,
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

      const notices = kwLower
        ? allNotices
            .filter((n) => {
              const displayId = scrubRawUuids(n.noticeId, 'NTC')
              const haystack = `${displayId} ${n.noticeId} ${n.caseCode} ${n.tenantCode} ${n.tenantName} ${n.targetSummary} ${n.evidenceSummary}`.toLowerCase()
              return haystack.includes(kwLower)
            })
            .slice(0, 100)
        : allNotices.slice(0, 100)

      const authorityLetters = kwLower
        ? allLetters
            .filter((l) => {
              const displayId = scrubRawUuids(l.letterId, 'AUT')
              const haystack =
                `${displayId} ${l.letterId} ${l.externalReferenceNo} ${l.tenantCode} ${l.tenantName} ${l.authorityName} ${l.jurisdictionCode} ${l.channelDomain}`.toLowerCase()
              return haystack.includes(kwLower)
            })
            .slice(0, 100)
        : allLetters.slice(0, 100)

      const visibleTargetIds = new Set<string>([...notices.map((n) => n.noticeId), ...authorityLetters.map((l) => l.letterId)])

      const auditEntries = auditRes.rows
        .filter((a) => a.action !== 'official_request.register' && visibleTargetIds.has(a.target_id))
        .map((a) => {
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

          const isDisclose = a.action === NOTICE_AUDIT_ACTIONS.disclose
          const initiatorId = isDisclose && typeof a.metadata.initiatorId === 'string' ? a.metadata.initiatorId : null
          const actorRef = initiatorId ? maskStaffShortRef(initiatorId) : a.actor_id ? maskStaffShortRef(a.actor_id) : 'STF-SYSTEM'
          const reviewerRef = initiatorId && a.actor_id ? maskStaffShortRef(a.actor_id) : null
          const discloseRegNo = isDisclose && typeof a.metadata.caseRegistrationNo === 'string' ? a.metadata.caseRegistrationNo.trim() : ''

          const merchantSafeSummary =
            a.action === NOTICE_TENANT_ACTIONS.takedown
              ? 'Takedown decision recorded (no page change)'
              : a.action === NOTICE_TENANT_ACTIONS.counter
                ? 'Counter-notice recorded'
                : typeof a.metadata.outcome === 'string'
                  ? `Final review decision recorded (${a.metadata.outcome})`
                  : 'Final review decision recorded'

          return {
            auditId: `AUD-${shortCode(a.id)}`,
            tenantCode: notice?.tenantCode ?? letter?.tenantCode ?? 'TNT-UNASSIGNED',
            caseRef: discloseRegNo || notice?.caseCode || letter?.externalReferenceNo || '',
            actionType,
            riskLevel: actionType === 'AUTHORITY_DISCLOSURE' ? 'HIGH' : 'NORMAL',
            // 带员工文字的行都不挂租户，商户看不到。
            confidential: !merchantVisible,
            actorRef,
            reviewerRef,
            summary: merchantVisible ? merchantSafeSummary : String(a.metadata.summary ?? a.metadata.handlingSummary ?? a.metadata.note ?? ''),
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
