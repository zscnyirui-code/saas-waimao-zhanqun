// 运营台扩展 /[section] 路由（appeals / dsar / offboarding / notices / chargebacks）真库读取与 QA 会话租户作用域过滤。
import type { AppealCaseRecord, AppealEnforcementActionType, AppealEvidenceJitGrant, JitAccessScope } from '@/components/appeals/appeal-review-model'
import {
  type DsarRequestRecord,
  formatComplianceUtc8Window,
  type PlatformNoticeCategory,
  type PlatformNoticeRecord,
  type PlatformNoticeRegionCode,
  sanitizeMerchantNoticePreviewText,
  type TenantOffboardingJob,
} from '@/components/compliance/compliance-model'
import type { OpsExtendedSectionSlug } from '@/components/ops-nav'
import type { OpsLiveSectionData } from '@/components/workbench/ops-live-client'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

const CJK_RE = /[\u4e00-\u9fff]/
const VALID_JIT_SCOPES: ReadonlySet<string> = new Set(['INQUIRIES', 'PROFILE', 'KYB_DOCUMENTS', 'APPEAL_EVIDENCE', 'RISK_MATERIALS'])

function shortRef(rawUuid: string, prefix: string): string {
  return `${prefix}-${rawUuid.replace(/-/g, '').slice(0, 8).toUpperCase()}`
}

function toIso(val: Date | string | null | undefined, fallbackIso?: string): string {
  if (!val) return fallbackIso ?? new Date().toISOString()
  if (val instanceof Date) return val.toISOString()
  const ms = Date.parse(val)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : (fallbackIso ?? new Date().toISOString())
}

function maskEmail(rawEmail: string | null | undefined): string {
  const trimmed = (rawEmail ?? '').trim().toLowerCase()
  const atIdx = trimmed.indexOf('@')
  if (atIdx <= 0) return 'subject***@redacted.invalid'
  const local = trimmed.slice(0, atIdx)
  const domain = trimmed.slice(atIdx + 1)
  return `${local.slice(0, Math.min(3, local.length))}***@${domain}`
}

function mapRegionFromCountries(countries: readonly string[]): PlatformNoticeRegionCode | null {
  const set = new Set(countries.map((c) => c.toUpperCase()))
  if (set.has('MY') || set.has('SG') || set.has('VN')) return 'SEA_MY_SG'
  if (set.has('DE') || set.has('FR') || set.has('NL') || set.has('GB')) return 'EU_EEA'
  if (set.has('US') || set.has('CA')) return 'NA_US_CA'
  return countries.length > 0 ? 'GLOBAL_EDGE' : null
}

function inferNoticeCategory(titleEn: string, titleZh: string): PlatformNoticeCategory {
  const combined = `${titleEn} ${titleZh}`.toLowerCase()
  if (combined.includes('security') || combined.includes('安全') || combined.includes('advisory')) {
    return 'SECURITY_ADVISORY'
  }
  if (combined.includes('policy') || combined.includes('compliance') || combined.includes('合规') || combined.includes('政策')) {
    return 'POLICY_UPDATE'
  }
  return 'SCHEDULED_MAINTENANCE'
}

export interface OpsExtendedSectionLiveData {
  readonly connected: boolean
  readonly staffShortId?: string
  readonly staffDisplayName?: string
  readonly staffRole?: string
  readonly staffStatusLabel?: string
  readonly appeals?: readonly AppealCaseRecord[]
  readonly appealJitGrants?: readonly AppealEvidenceJitGrant[]
  readonly dsarRequests?: readonly DsarRequestRecord[]
  readonly offboardingJobs?: readonly TenantOffboardingJob[]
  readonly notices?: readonly PlatformNoticeRecord[]
  readonly chargebackSummary?: {
    readonly openDisputes: number
    readonly totalDisputes: number
  }
}

/**
 * 为 QA 限定租户会话（qaTenantIds）裁剪核心 /[section] 数据，杜绝跨租户泄漏。
 */
export function scopeOpsLiveSectionDataForSession(
  liveData: OpsLiveSectionData | undefined,
  qaTenantIds: readonly string[] | undefined,
): OpsLiveSectionData | undefined {
  if (!liveData?.connected || !qaTenantIds || qaTenantIds.length === 0) {
    return liveData
  }
  const allowed = new Set(qaTenantIds.map((id) => id.toLowerCase()))
  const scopedMeteringRows = liveData.figures?.metering?.rows.filter((r) => !r.tenantId || allowed.has(r.tenantId.toLowerCase()))
  const scopedKybRows = liveData.figures?.kyb?.rows.filter((r) => allowed.has(r.tenantId.toLowerCase()))

  return {
    ...liveData,
    tenants: liveData.tenants?.filter((t) => allowed.has(t.tenantId.toLowerCase())),
    reports: liveData.reports?.filter((r) => r.tenantId !== null && allowed.has(r.tenantId.toLowerCase())),
    auditLogs: liveData.auditLogs?.filter((a) => a.tenantId !== null && allowed.has(a.tenantId.toLowerCase())),
    staffDirectory: [],
    figures: liveData.figures
      ? {
          ...liveData.figures,
          kyb: liveData.figures.kyb
            ? {
                supplementHeldCount: (scopedKybRows ?? []).filter((r) => r.queueKind === 'supplement-held').length,
                rows: scopedKybRows ?? [],
              }
            : undefined,
          metering: liveData.figures.metering
            ? {
                thirdPartyCostMicros: (scopedMeteringRows ?? []).reduce((s, r) => s + (r.thirdParty ? r.costMicros : 0), 0),
                chargedMicros: (scopedMeteringRows ?? []).reduce((s, r) => s + r.costMicros, 0),
                rows: scopedMeteringRows ?? [],
              }
            : undefined,
        }
      : undefined,
  }
}

export async function loadOpsExtendedSectionLiveData(section: OpsExtendedSectionSlug): Promise<OpsExtendedSectionLiveData> {
  if (!hasConfiguredOpsDatabase()) {
    return { connected: false }
  }

  try {
    const cookieSession = await currentOpsCookieSession()
    if (!cookieSession || !isValidOpsUuid(cookieSession.staffId)) {
      return { connected: false }
    }

    const db = await getOpsDb()
    const staff = await verifyOpsPlatformStaffInDb(db, {
      staffId: cookieSession.staffId,
      email: cookieSession.email,
      reason: `运营台扩展路由加载:${section}`,
    })

    const staffShortId = shortRef(staff.staffId, 'STF')
    const staffStatusLabel = `${cookieSession.email || staff.email || staff.displayName} · ${cookieSession.role}`
    const qaTenantIds = cookieSession.qaTenantIds && cookieSession.qaTenantIds.length > 0 ? [...cookieSession.qaTenantIds] : null

    return await db.asPlatform({ staffId: staff.staffId, reason: `运营台扩展路由读取:${section}` }, async (tx) => {
      if (section === 'appeals') {
        const [appealsRes, jitRes] = await Promise.all([
          tx.query<{
            id: string
            tenant_id: string
            tenant_slug: string
            tenant_legal_name: string
            site_hostname: string
            kind: AppealEnforcementActionType
            policy_code: string
            merchant_notice: string
            decided_by: string
            decider_name: string | null
            decided_at: Date | string
            appeal_text: string | null
            appeal_submitted_at: Date | string
            appeal_reviewed_by: string | null
            reviewer_name: string | null
            appeal_decided_at: Date | string | null
            appeal_outcome: 'UPHELD' | 'OVERTURNED' | null
            appeal_decision_note: string | null
            staff_action_id: string
          }>(
            `SELECT e.id::text AS id,
                    e.tenant_id::text AS tenant_id,
                    t.slug AS tenant_slug,
                    t.legal_name AS tenant_legal_name,
                    coalesce(
                      (SELECT sd.hostname FROM site_domain sd WHERE sd.tenant_id = e.tenant_id AND sd.is_primary = true AND sd.status <> 'REMOVED' LIMIT 1),
                      t.slug || '.residential-agent.com'
                    ) AS site_hostname,
                    e.kind,
                    e.policy_code,
                    e.merchant_notice,
                    e.decided_by::text AS decided_by,
                    u_dec.display_name AS decider_name,
                    e.decided_at,
                    e.appeal_text,
                    e.appeal_submitted_at,
                    e.appeal_reviewed_by::text AS appeal_reviewed_by,
                    u_rev.display_name AS reviewer_name,
                    e.appeal_decided_at,
                    e.appeal_outcome,
                    e.appeal_decision_note,
                    e.staff_action_id::text AS staff_action_id
               FROM enforcement_action e
               JOIN tenant t ON t.id = e.tenant_id
               LEFT JOIN user_account u_dec ON u_dec.id = e.decided_by
               LEFT JOIN user_account u_rev ON u_rev.id = e.appeal_reviewed_by
              WHERE e.appeal_submitted_at IS NOT NULL
                AND ($1::uuid[] IS NULL OR e.tenant_id = ANY($1::uuid[]))
              ORDER BY e.appeal_submitted_at DESC
              LIMIT 100`,
            [qaTenantIds],
          ),
          tx.query<{
            id: string
            tenant_id: string
            staff_id: string
            status: 'PENDING_REVIEW' | 'EFFECTIVE' | 'REVOKED'
            params: Record<string, unknown> | null
            effective_at: Date | string | null
            requested_at: Date | string
          }>(
            `SELECT id::text AS id,
                    tenant_id::text AS tenant_id,
                    staff_id::text AS staff_id,
                    status,
                    params,
                    effective_at,
                    requested_at
               FROM staff_action
              WHERE action_type = 'TENANT_DATA_ACCESS'
                AND tenant_id IS NOT NULL
                AND staff_id = $1::uuid
                AND ($2::uuid[] IS NULL OR tenant_id = ANY($2::uuid[]))
              ORDER BY requested_at DESC
              LIMIT 50`,
            [staff.staffId, qaTenantIds],
          ),
        ])

        const appeals: AppealCaseRecord[] = appealsRes.rows.map((r) => {
          const appealCode = shortRef(r.id, 'APL')
          const tenantCode = shortRef(r.tenant_id, 'TNT')
          const enfCode = shortRef(r.id, 'ENF')
          const submittedIso = toIso(r.appeal_submitted_at)
          const decidedIso = toIso(r.decided_at, submittedIso)
          const status = r.appeal_outcome === 'UPHELD' ? 'UPHELD_FINAL' : r.appeal_outcome === 'OVERTURNED' ? 'OVERTURNED_RESTORED' : 'PENDING_REVIEW'

          return {
            appealId: appealCode,
            tenantId: tenantCode,
            tenantSlug: r.tenant_slug,
            tenantDisplayName: r.tenant_legal_name,
            siteHostname: r.site_hostname,
            status,
            submittedAt: submittedIso,
            appealText: r.appeal_text ?? '',
            appealQuotaExhausted: true,
            originalEnforcement: {
              enforcementId: enfCode,
              actionType: r.kind,
              policyCode: r.policy_code,
              decidedByStaffId: shortRef(r.decided_by, 'STF'),
              decidedByDisplayName: r.decider_name,
              decidedAt: decidedIso,
              summary: r.merchant_notice,
              appealQuotaTotal: 1,
              appealCountUsed: 1,
            },
            evidenceItems: [],
            decision:
              r.appeal_outcome && r.appeal_reviewed_by
                ? {
                    verdict: r.appeal_outcome === 'OVERTURNED' ? 'OVERTURN_AND_RESTORE' : 'UPHOLD',
                    reviewerStaffId: shortRef(r.appeal_reviewed_by, 'STF'),
                    reviewerDisplayName: r.reviewer_name,
                    reviewNote: r.appeal_decision_note ?? '',
                    decidedAt: toIso(r.appeal_decided_at, submittedIso),
                    decisionAuditRef: shortRef(r.staff_action_id, 'AUD'),
                  }
                : null,
            restoreReceipt: null,
          }
        })

        const appealJitGrants: AppealEvidenceJitGrant[] = jitRes.rows.map((g) => {
          const rawScope = typeof g.params?.scope === 'string' ? g.params.scope.toUpperCase() : 'APPEAL_EVIDENCE'
          const scope: JitAccessScope = VALID_JIT_SCOPES.has(rawScope) ? (rawScope as JitAccessScope) : 'APPEAL_EVIDENCE'
          const baseMs = Date.parse(toIso(g.effective_at ?? g.requested_at))
          const rawExpires = typeof g.params?.expiresAt === 'string' ? g.params.expiresAt : new Date(baseMs + 30 * 60 * 1000).toISOString()
          return {
            staffActionId: shortRef(g.id, 'JIT'),
            auditRef: shortRef(g.id, 'AUD'),
            tenantId: shortRef(g.tenant_id, 'TNT'),
            granteeStaffId: shortRef(g.staff_id, 'STF'),
            scope,
            status: g.status === 'EFFECTIVE' ? 'ACTIVE' : g.status === 'REVOKED' ? 'REVOKED' : 'PENDING',
            expiresAt: rawExpires,
          }
        })

        return {
          connected: true,
          staffShortId,
          staffDisplayName: staff.displayName,
          staffRole: cookieSession.role,
          staffStatusLabel,
          appeals,
          appealJitGrants,
        }
      }

      if (section === 'dsar') {
        const res = await tx.query<{
          id: string
          tenant_id: string
          tenant_slug: string
          tenant_legal_name: string
          request_type: string
          controller: string
          jurisdiction: string | null
          requester_email: string
          status: string
          received_at: Date | string
          identity_verified_at: Date | string | null
          due_at: Date | string | null
          completed_at: Date | string | null
        }>(
          `SELECT d.id::text AS id,
                  d.tenant_id::text AS tenant_id,
                  t.slug AS tenant_slug,
                  t.legal_name AS tenant_legal_name,
                  d.request_type,
                  d.controller,
                  d.jurisdiction,
                  d.requester_email,
                  d.status,
                  d.received_at,
                  d.identity_verified_at,
                  d.due_at,
                  d.completed_at
             FROM data_subject_request d
             JOIN tenant t ON t.id = d.tenant_id
            WHERE ($1::uuid[] IS NULL OR d.tenant_id = ANY($1::uuid[]))
            ORDER BY d.received_at DESC
            LIMIT 100`,
          [qaTenantIds],
        )

        const dsarRequests: DsarRequestRecord[] = res.rows.map((r) => {
          const verified = r.identity_verified_at !== null
          const isCompleted = r.status === 'COMPLETED'
          const reqType = r.request_type === 'ERASURE' ? 'ERASURE' : 'EXPORT'
          const reqCode = shortRef(r.id, 'DSR')
          return {
            requestId: reqCode,
            tenantId: shortRef(r.tenant_id, 'TNT'),
            tenantSlug: r.tenant_slug,
            tenantDisplayName: r.tenant_legal_name,
            regulation: (r.jurisdiction ?? '').trim().toUpperCase() === 'US' ? 'CCPA' : 'GDPR',
            controllerRole: r.controller === 'MERCHANT' ? 'PROCESSOR' : 'CONTROLLER',
            requestType: reqType,
            subjectMaskedEmail: maskEmail(r.requester_email),
            submittedAt: toIso(r.received_at),
            slaDeadlineAt: r.due_at ? toIso(r.due_at) : null,
            checklist: {
              identityVerified: verified,
              tenantScopeVerified: verified,
              legalExemptionCleared: isCompleted,
            },
            status: isCompleted ? (reqType === 'ERASURE' ? 'ERASED_FINAL' : 'EXPORT_READY') : verified ? 'READY_FOR_ACTION' : 'PENDING_VERIFICATION',
            exportBundleRef: isCompleted && reqType === 'EXPORT' ? `EXP-${r.id.replace(/-/g, '').slice(0, 8).toUpperCase()}` : null,
            erasureReviewRecords: [],
            completedAuditRef: isCompleted ? shortRef(r.id, 'AUD') : null,
            completedAt: r.completed_at ? toIso(r.completed_at) : null,
          }
        })

        return {
          connected: true,
          staffShortId,
          staffDisplayName: staff.displayName,
          staffRole: cookieSession.role,
          staffStatusLabel,
          dsarRequests,
        }
      }

      if (section === 'offboarding') {
        const closedRes = await tx.query<{
          tenant_id: string
          slug: string
          legal_name: string
          primary_domain: string | null
          updated_at: Date | string
          del_id: string | null
          del_outcome: string | null
          del_finished_at: Date | string | null
          official_id: string | null
          official_authority: string | null
          official_ref: string | null
          dispute_id: string | null
          dispute_provider: string | null
          dispute_ref: string | null
        }>(
          `SELECT t.id::text AS tenant_id,
                  t.slug,
                  t.legal_name,
                  (
                    SELECT sd.hostname
                      FROM site_domain sd
                     WHERE sd.tenant_id = t.id AND sd.is_primary = true AND sd.status <> 'REMOVED'
                     LIMIT 1
                  ) AS primary_domain,
                  t.updated_at,
                  dr.id::text AS del_id,
                  dr.outcome AS del_outcome,
                  dr.finished_at AS del_finished_at,
                  oq.id::text AS official_id,
                  oq.authority AS official_authority,
                  oq.reference_no AS official_ref,
                  dp.id::text AS dispute_id,
                  dp.provider AS dispute_provider,
                  dp.provider_dispute_id AS dispute_ref
             FROM tenant t
             LEFT JOIN LATERAL (
               SELECT id, outcome, finished_at
                 FROM deletion_record d
                WHERE d.tenant_id = t.id AND d.basis = 'TENANT_TERMINATED'
                ORDER BY d.finished_at DESC
                LIMIT 1
             ) dr ON true
             LEFT JOIN LATERAL (
               SELECT id, authority, reference_no
                 FROM official_request o
                WHERE o.tenant_id = t.id AND o.status IN ('RECEIVED', 'IN_REVIEW')
                ORDER BY o.received_at DESC
                LIMIT 1
             ) oq ON true
             LEFT JOIN LATERAL (
               SELECT id, provider, provider_dispute_id
                 FROM dispute d2
                WHERE d2.tenant_id = t.id AND d2.status IN ('OPEN', 'SUBMITTED')
                ORDER BY d2.opened_at DESC
                LIMIT 1
             ) dp ON true
            WHERE t.status = 'CLOSED'
              AND ($1::uuid[] IS NULL OR t.id = ANY($1::uuid[]))
            ORDER BY t.updated_at DESC
            LIMIT 100`,
          [qaTenantIds],
        )

        const offboardingJobs: TenantOffboardingJob[] = closedRes.rows.map((r) => {
          const hasOfficialHold = Boolean(r.official_id)
          const hasDisputeHold = Boolean(r.dispute_id)
          const holdActive = hasOfficialHold || hasDisputeHold
          const purged = !holdActive && r.del_outcome === 'SUCCEEDED'
          const deactivatedIso = toIso(r.updated_at)

          return {
            jobId: shortRef(r.tenant_id, 'OFF'),
            tenantId: shortRef(r.tenant_id, 'TNT'),
            tenantSlug: r.slug,
            tenantDisplayName: r.legal_name,
            primaryDomain: r.primary_domain ?? `${r.slug}.residential-agent.com`,
            deactivatedAt: deactivatedIso,
            retentionEndsAt: null,
            dataExportConfirmed: purged,
            exportArchiveRef: purged ? shortRef(r.tenant_id, 'ARC') : null,
            dnsChecklist: {
              customDomainsUnbound: purged,
              dnsCnameReleased: purged,
              sslCertificatesRevoked: purged,
            },
            legalHold: holdActive
              ? {
                  active: true,
                  holdRef: hasOfficialHold
                    ? r.official_ref?.trim() || shortRef(r.official_id ?? r.tenant_id, 'HLD')
                    : r.dispute_ref?.trim() || shortRef(r.dispute_id ?? r.tenant_id, 'HLD'),
                  reason: hasOfficialHold
                    ? `Official authority preservation (${r.official_authority ?? 'Authority'})`
                    : `Open payment dispute hold (${r.dispute_provider ?? 'PSP'})`,
                  placedAt: deactivatedIso,
                }
              : { active: false },
            status: holdActive ? 'LEGAL_HOLD_BLOCKED' : purged ? 'OFFBOARDED_PURGED' : 'COOLING_OFF',
            reviewRecords: [],
            finalAuditRef: purged && r.del_id ? shortRef(r.del_id, 'DEL') : null,
            purgedAt: purged && r.del_finished_at ? toIso(r.del_finished_at) : null,
          }
        })

        return {
          connected: true,
          staffShortId,
          staffDisplayName: staff.displayName,
          staffRole: cookieSession.role,
          staffStatusLabel,
          offboardingJobs,
        }
      }

      if (section === 'notices') {
        const res = await tx.query<{
          id: string
          title: Record<string, string>
          body: Record<string, string>
          audience: 'ALL' | 'SEGMENT' | 'TENANTS'
          target_countries: string[]
          status: 'DRAFT' | 'PUBLISHED'
          published_at: Date | string | null
          created_at: Date | string
        }>(
          `SELECT id::text AS id,
                  title,
                  body,
                  audience,
                  target_countries,
                  status,
                  published_at,
                  created_at
             FROM announcement
            WHERE status IN ('DRAFT', 'PUBLISHED')
              AND ($1::uuid[] IS NULL OR audience = 'ALL' OR target_tenant_ids && $1::uuid[])
            ORDER BY coalesce(published_at, created_at) DESC
            LIMIT 100`,
          [qaTenantIds],
        )

        const notices: PlatformNoticeRecord[] = res.rows.map((r) => {
          const rawTitleZh = r.title?.['zh-CN'] ?? r.title?.en ?? '平台通知'
          const rawBodyZh = r.body?.['zh-CN'] ?? r.body?.en ?? '平台系统维护与服务公告。'
          const rawTitleEnCandidate = r.title?.en ?? ''
          const rawBodyEnCandidate = r.body?.en ?? ''
          const safeTitleEn = rawTitleEnCandidate && !CJK_RE.test(rawTitleEnCandidate) ? rawTitleEnCandidate : 'Platform Service Notice'
          const safeBodyEn = rawBodyEnCandidate && !CJK_RE.test(rawBodyEnCandidate) ? rawBodyEnCandidate : 'Scheduled platform service and operational update.'

          const startIso = toIso(r.published_at ?? r.created_at)
          const endIso = new Date(Date.parse(startIso) + 2 * 60 * 60 * 1000).toISOString()
          const regionCode = r.audience === 'SEGMENT' ? mapRegionFromCountries(r.target_countries ?? []) : null

          return {
            noticeCode: shortRef(r.id, 'NTC'),
            category: inferNoticeCategory(safeTitleEn, rawTitleZh),
            audienceScope: regionCode ? 'REGION' : 'ALL_TENANTS',
            planTier: null,
            regionCode,
            status: r.status === 'PUBLISHED' ? 'PUBLISHED' : 'SCHEDULED',
            effectiveStartAt: startIso,
            effectiveEndAt: endIso,
            effectiveWindowUtc8: formatComplianceUtc8Window(startIso, endIso),
            titleZh: sanitizeMerchantNoticePreviewText(rawTitleZh),
            bodyZh: sanitizeMerchantNoticePreviewText(rawBodyZh),
            titleEn: sanitizeMerchantNoticePreviewText(safeTitleEn),
            bodyEn: sanitizeMerchantNoticePreviewText(safeBodyEn),
            createdAt: toIso(r.created_at),
          }
        })

        return {
          connected: true,
          staffShortId,
          staffDisplayName: staff.displayName,
          staffRole: cookieSession.role,
          staffStatusLabel,
          notices,
        }
      }

      const disputeStats = await tx.query<{ open_count: number; total_count: number }>(
        `SELECT count(*) FILTER (WHERE closed_at IS NULL)::int AS open_count,
                count(*)::int AS total_count
           FROM dispute
          WHERE ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))`,
        [qaTenantIds],
      )

      return {
        connected: true,
        staffShortId,
        staffDisplayName: staff.displayName,
        staffRole: cookieSession.role,
        staffStatusLabel,
        chargebackSummary: {
          openDisputes: disputeStats.rows[0]?.open_count ?? 0,
          totalDisputes: disputeStats.rows[0]?.total_count ?? 0,
        },
      }
    })
  } catch {
    return { connected: false }
  }
}
