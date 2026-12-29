// UI-DK-15 / ADM-AUTOMATION-APPROVALS-UI：纯 RSC 安全领域模型（无 'use client'，零硬编码色值）。
// 负责 UUID 全局脱敏、短业务参考码、到期倒计时分级、风险×类别筛选、批准/驳回校验规则及接口载荷解析。
import type { EnabledAdminLocale } from '@platform/i18n'

export const APPROVAL_RISK_TIERS = ['HIGH', 'MEDIUM', 'LOW'] as const
export type ApprovalRiskTier = (typeof APPROVAL_RISK_TIERS)[number]

export const APPROVAL_CATEGORIES = ['SITE_PATCH', 'QUOTE_FOLLOW_UP', 'SOCIAL_DRAFT', 'INQUIRY_ESCALATION'] as const
export type ApprovalCategory = (typeof APPROVAL_CATEGORIES)[number]

export const AUTONOMY_LEVELS = ['L0', 'L1', 'L2', 'L3'] as const
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number]

export type RiskFilterValue = 'ALL' | ApprovalRiskTier
export type CategoryFilterValue = 'ALL' | ApprovalCategory

export const MIN_REJECTION_REASON_LENGTH = 4

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SAFE_TARGET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

const RISK_SORT_WEIGHT: Readonly<Record<ApprovalRiskTier, number>> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
}

/** The draft a quote request would issue; amounts are already written out */
export interface ApprovalQuoteDetail {
  readonly href: string
  readonly number: string | null
  readonly buyer: string | null
  /** the first few items */
  readonly lines: readonly string[]
  readonly lineCount: number
  readonly total: string
  readonly term: string | null
  readonly validUntil: string | null
  /** the validity date has passed, so it cannot be issued as it is */
  readonly expired: boolean
  readonly paymentTerms: string | null
  readonly leadTime: string | null
  readonly notes: string | null
  readonly freight: string | null
  /** the version number this one replaces */
  readonly replaces: number | null
}

export interface ApprovalQueueItem {
  readonly refCode: string
  readonly title: string
  readonly category: ApprovalCategory
  readonly riskTier: ApprovalRiskTier
  readonly proposedAction: string
  readonly impactScope: string
  readonly affectedTargetSummary: string
  readonly expiresAtIso: string | null
  readonly createdAtUtc: string | null
  readonly requestedByLabel: string
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED'
  /** Absent means allowed; the server checks every decision. */
  readonly canDecide?: boolean
  readonly quote?: ApprovalQuoteDetail
}

export interface WorkflowRunSummaryItem {
  readonly refCode: string
  readonly title: string
  readonly category: ApprovalCategory
  readonly currentStep: string
  readonly status: 'AWAITING_APPROVAL' | 'RUNNING' | 'PAUSED' | 'COMPLETED'
  readonly updatedAtUtc: string | null
}

export interface StandingGrantSummaryItem {
  readonly refCode: string
  readonly scopeTitle: string
  readonly capSummary: string
  readonly validUntilUtc: string | null
  readonly signerLabel: string
  readonly status: 'ACTIVE' | 'EXPIRING_SOON' | 'PAUSED'
}

/** null: not known, so nothing is shown */
export interface AutonomySummary {
  readonly currentLevel: AutonomyLevel | null
  readonly recommendedLevel: AutonomyLevel | null
  readonly recommendationAvailable: boolean
  readonly firstReplyUndoWindowMinutes: number
  readonly metrics: {
    readonly consecutivePassCount: number | null
    readonly zeroBlockDays: number | null
    readonly avgReviewMinutes: number | null
  }
}

export interface ApprovalsWorkspaceSnapshot {
  readonly approvals: readonly ApprovalQueueItem[]
  readonly runs: readonly WorkflowRunSummaryItem[]
  readonly grants: readonly StandingGrantSummaryItem[]
  readonly autonomy: AutonomySummary
}

export interface ExpiryCountdownResult {
  readonly state: 'EXPIRED' | 'URGENT' | 'NORMAL' | 'UNSCHEDULED'
  readonly remainingMinutes: number | null
  readonly hoursPart: number
  readonly minutesPart: number
}

export type ApprovalDecisionValidation = { readonly ok: true } | { readonly ok: false; readonly errorCode: 'REASON_TOO_SHORT' | 'HIGH_RISK_ACK_REQUIRED' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function scrubUuidText(text: string): string {
  if (!text) return ''
  return text.replace(UUID_GLOBAL_RE, (matched) => `REF-${matched.slice(0, 6).toUpperCase()}`)
}

export function formatShortRefCode(rawId: string, prefix = 'APV'): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  const trimmed = rawId.trim()
  if (UUID_EXACT_RE.test(trimmed)) {
    return `${safePrefix}-${trimmed.slice(0, 6).toUpperCase()}`
  }
  const cleaned = scrubUuidText(trimmed)
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6)
  return `${safePrefix}-${cleaned || '000000'}`
}

export function formatUtcTimestamp(iso: string | null | undefined): string | null {
  if (typeof iso !== 'string' || !iso.trim()) return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`
}

export function computeExpiryCountdown(expiresAtIso: string | null | undefined, referenceNowMs: number): ExpiryCountdownResult {
  if (typeof expiresAtIso !== 'string' || !expiresAtIso.trim() || !Number.isFinite(referenceNowMs)) {
    return { state: 'UNSCHEDULED', remainingMinutes: null, hoursPart: 0, minutesPart: 0 }
  }
  const expiresMs = Date.parse(expiresAtIso)
  if (Number.isNaN(expiresMs)) {
    return { state: 'UNSCHEDULED', remainingMinutes: null, hoursPart: 0, minutesPart: 0 }
  }
  const diffMinutes = Math.floor((expiresMs - referenceNowMs) / 60_000)
  if (diffMinutes <= 0) {
    return { state: 'EXPIRED', remainingMinutes: 0, hoursPart: 0, minutesPart: 0 }
  }
  const hoursPart = Math.floor(diffMinutes / 60)
  const minutesPart = diffMinutes % 60
  if (diffMinutes <= 120) {
    return { state: 'URGENT', remainingMinutes: diffMinutes, hoursPart, minutesPart }
  }
  return { state: 'NORMAL', remainingMinutes: diffMinutes, hoursPart, minutesPart }
}

export function filterPendingApprovals(
  items: readonly ApprovalQueueItem[],
  filters: {
    readonly risk: RiskFilterValue
    readonly category: CategoryFilterValue
  },
): readonly ApprovalQueueItem[] {
  return items
    .filter((item) => {
      if (item.status !== 'PENDING') return false
      if (filters.risk !== 'ALL' && item.riskTier !== filters.risk) return false
      if (filters.category !== 'ALL' && item.category !== filters.category) return false
      return true
    })
    .slice()
    .sort((a, b) => {
      const weightDiff = RISK_SORT_WEIGHT[a.riskTier] - RISK_SORT_WEIGHT[b.riskTier]
      if (weightDiff !== 0) return weightDiff
      const aExp = a.expiresAtIso ? Date.parse(a.expiresAtIso) : Number.POSITIVE_INFINITY
      const bExp = b.expiresAtIso ? Date.parse(b.expiresAtIso) : Number.POSITIVE_INFINITY
      if (Number.isFinite(aExp) && Number.isFinite(bExp) && aExp !== bExp) {
        return aExp - bExp
      }
      return a.refCode.localeCompare(b.refCode)
    })
}

export function validateApprovalDecision(input: {
  readonly decision: 'APPROVE' | 'REJECT'
  readonly riskTier: ApprovalRiskTier
  readonly reason: string
  readonly scopeAcknowledged: boolean
}): ApprovalDecisionValidation {
  if (input.decision === 'REJECT') {
    if (input.reason.trim().length < MIN_REJECTION_REASON_LENGTH) {
      return { ok: false, errorCode: 'REASON_TOO_SHORT' }
    }
    return { ok: true }
  }
  if (input.riskTier === 'HIGH' && !input.scopeAcknowledged) {
    return { ok: false, errorCode: 'HIGH_RISK_ACK_REQUIRED' }
  }
  return { ok: true }
}

export function buildApprovalDecisionUrl(rawTargetId: string): string | null {
  const trimmed = rawTargetId.trim()
  if (!trimmed || trimmed.includes('..') || trimmed.includes('/') || !SAFE_TARGET_ID_RE.test(trimmed)) {
    return null
  }
  return `/api/merchant/workflows/approvals/${encodeURIComponent(trimmed)}`
}

function normalizeRiskTier(raw: unknown): ApprovalRiskTier {
  if (raw === 'HIGH' || raw === 'MEDIUM' || raw === 'LOW') return raw
  return 'MEDIUM'
}

function normalizeCategory(raw: unknown): ApprovalCategory {
  if (raw === 'SITE_PATCH' || raw === 'QUOTE_FOLLOW_UP' || raw === 'SOCIAL_DRAFT' || raw === 'INQUIRY_ESCALATION') {
    return raw
  }
  return 'SITE_PATCH'
}

function normalizeAutonomyLevel(raw: unknown, fallback: AutonomyLevel = 'L1'): AutonomyLevel {
  if (raw === 'L0' || raw === 'L1' || raw === 'L2' || raw === 'L3') return raw
  return fallback
}

function normalizeApprovalStatus(raw: unknown): 'PENDING' | 'APPROVED' | 'REJECTED' {
  if (raw === 'APPROVED' || raw === 'REJECTED') return raw
  return 'PENDING'
}

function normalizeRunStatus(raw: unknown): 'AWAITING_APPROVAL' | 'RUNNING' | 'PAUSED' | 'COMPLETED' {
  if (raw === 'AWAITING_APPROVAL' || raw === 'RUNNING' || raw === 'PAUSED' || raw === 'COMPLETED') return raw
  return 'RUNNING'
}

function normalizeGrantStatus(raw: unknown): 'ACTIVE' | 'EXPIRING_SOON' | 'PAUSED' {
  if (raw === 'ACTIVE' || raw === 'EXPIRING_SOON' || raw === 'PAUSED') return raw
  return 'ACTIVE'
}

function safeNonNegativeInt(raw: unknown, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
}

function normalizeIsoOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ms = Date.parse(raw)
  if (Number.isNaN(ms)) return null
  return new Date(ms).toISOString()
}

function allocateUniqueRefCode(rawId: string, prefix: string, used: Set<string>, index: number): string {
  const base = formatShortRefCode(rawId || `${prefix}${index + 1}`, prefix)
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  const suffixed = `${base}-${index + 1}`
  used.add(suffixed)
  return suffixed
}

export function parseApprovalsWorkspacePayload(input: { readonly workflowsPayload: unknown; readonly grantsPayload: unknown }): {
  readonly snapshot: ApprovalsWorkspaceSnapshot
  readonly targetIdByRef: Readonly<Record<string, string>>
} {
  const wfObj = isRecord(input.workflowsPayload) ? input.workflowsPayload : {}
  const grObj = isRecord(input.grantsPayload) ? input.grantsPayload : {}

  const rawApprovals = Array.isArray(wfObj.approvals) ? wfObj.approvals : []
  const rawRuns = Array.isArray(wfObj.runs) ? wfObj.runs : []
  const rawGrants = Array.isArray(grObj.grants) ? grObj.grants : []

  const targetIdByRef: Record<string, string> = {}
  const usedApprovalRefs = new Set<string>()
  const approvals: ApprovalQueueItem[] = []

  rawApprovals.forEach((entry, idx) => {
    if (!isRecord(entry)) return
    const rawId = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `apv_${idx + 1}`
    const refCode = allocateUniqueRefCode(rawId, 'APV', usedApprovalRefs, idx)
    targetIdByRef[refCode] = rawId
    approvals.push({
      refCode,
      title: scrubUuidText(typeof entry.title === 'string' ? entry.title.trim() : refCode),
      category: normalizeCategory(entry.category),
      riskTier: normalizeRiskTier(entry.riskTier),
      proposedAction: scrubUuidText(typeof entry.proposedAction === 'string' ? entry.proposedAction.trim() : ''),
      impactScope: scrubUuidText(typeof entry.impactScope === 'string' ? entry.impactScope.trim() : ''),
      affectedTargetSummary: scrubUuidText(typeof entry.affectedTargetSummary === 'string' ? entry.affectedTargetSummary.trim() : ''),
      expiresAtIso: normalizeIsoOrNull(entry.expiresAt),
      createdAtUtc: formatUtcTimestamp(typeof entry.createdAt === 'string' ? entry.createdAt : null),
      requestedByLabel: scrubUuidText(typeof entry.requestedBy === 'string' ? entry.requestedBy.trim() : ''),
      status: normalizeApprovalStatus(entry.status),
      ...(entry.canDecide === false ? { canDecide: false } : {}),
      ...(isRecord(entry.quote) ? { quote: entry.quote as unknown as ApprovalQuoteDetail } : {}),
    })
  })

  const usedRunRefs = new Set<string>()
  const runs: WorkflowRunSummaryItem[] = []
  rawRuns.forEach((entry, idx) => {
    if (!isRecord(entry)) return
    const rawId = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `wfl_${idx + 1}`
    const refCode = allocateUniqueRefCode(rawId, 'WFL', usedRunRefs, idx)
    runs.push({
      refCode,
      title: scrubUuidText(typeof entry.title === 'string' ? entry.title.trim() : refCode),
      category: normalizeCategory(entry.category),
      currentStep: scrubUuidText(typeof entry.currentStep === 'string' ? entry.currentStep.trim() : ''),
      status: normalizeRunStatus(entry.status),
      updatedAtUtc: formatUtcTimestamp(typeof entry.updatedAt === 'string' ? entry.updatedAt : null),
    })
  })

  const usedGrantRefs = new Set<string>()
  const grants: StandingGrantSummaryItem[] = []
  rawGrants.forEach((entry, idx) => {
    if (!isRecord(entry) || entry.status === 'revoked' || entry.status === 'expired') return
    const rawId = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `grt_${idx + 1}`
    const refCode = allocateUniqueRefCode(rawId, 'GRT', usedGrantRefs, idx)
    grants.push({
      refCode,
      scopeTitle: scrubUuidText(typeof entry.scopeTitle === 'string' ? entry.scopeTitle.trim() : refCode),
      capSummary: scrubUuidText(typeof entry.capSummary === 'string' ? entry.capSummary.trim() : ''),
      validUntilUtc: formatUtcTimestamp(typeof entry.validUntil === 'string' ? entry.validUntil : null),
      signerLabel: scrubUuidText(typeof entry.signer === 'string' ? entry.signer.trim() : ''),
      status: normalizeGrantStatus(entry.status),
    })
  })

  const rawAutonomy = isRecord(grObj.autonomy) ? grObj.autonomy : isRecord(wfObj.autonomy) ? wfObj.autonomy : {}
  const rawMetrics = isRecord(rawAutonomy.metrics) ? rawAutonomy.metrics : {}
  const currentLevel = rawAutonomy.currentLevel === undefined ? null : normalizeAutonomyLevel(rawAutonomy.currentLevel, 'L1')
  const metric = (raw: unknown) => (typeof raw === 'number' ? safeNonNegativeInt(raw, 0) : null)
  const recommendedLevel =
    rawAutonomy.recommendedLevel === null
      ? null
      : rawAutonomy.recommendedLevel !== undefined
        ? normalizeAutonomyLevel(rawAutonomy.recommendedLevel, 'L2')
        : null

  return {
    snapshot: {
      approvals,
      runs,
      grants,
      autonomy: {
        currentLevel,
        recommendedLevel,
        recommendationAvailable: rawAutonomy.recommendationAvailable !== false,
        firstReplyUndoWindowMinutes: safeNonNegativeInt(rawAutonomy.firstReplyUndoWindowMinutes, 0),
        metrics: {
          consecutivePassCount: metric(rawMetrics.consecutivePassCount),
          zeroBlockDays: metric(rawMetrics.zeroBlockDays),
          avgReviewMinutes: metric(rawMetrics.avgReviewMinutes),
        },
      },
    },
    targetIdByRef,
  }
}

export function buildStandbyApprovalsWorkspace(locale: EnabledAdminLocale): {
  readonly snapshot: ApprovalsWorkspaceSnapshot
  readonly targetIdByRef: Readonly<Record<string, string>>
} {
  const isEn = locale === 'en'
  return parseApprovalsWorkspacePayload({
    workflowsPayload: {
      approvals: [
        {
          id: 'standby_site_01',
          title: isEn ? 'Sync verified MOQ & lead-time facts to /en landing hero' : '将已核实起订量与交期事实同步至英文站首屏草稿',
          category: 'SITE_PATCH',
          riskTier: 'HIGH',
          proposedAction: isEn
            ? 'Stage draft patch updating MOQ 200 pcs and 15-day lead time on /en product landing page'
            : '在英文产品落地页写入 MOQ 200 件与 15 天交期的草稿补丁（不直接上线）',
          impactScope: isEn ? '1 public landing page draft · requires release QA gate before live' : '1 个公开落地页草稿 · 正式上线前仍需通过发布质检',
          affectedTargetSummary: isEn ? 'Landing page /en/industrial-led' : '落地页 /en/industrial-led',
          expiresAt: '2026-12-16T09:30:00.000Z',
          createdAt: '2026-12-16T07:15:00.000Z',
          requestedBy: isEn ? 'Catalog Fact Sync Rule' : '目录事实同步规则',
          status: 'PENDING',
        },
        {
          id: 'standby_quote_02',
          title: isEn ? 'Send quote validity reminder 48h before expiry' : '发送报价单有效期截止前 48 小时提醒邮件',
          category: 'QUOTE_FOLLOW_UP',
          riskTier: 'HIGH',
          proposedAction: isEn
            ? 'Dispatch external validity reminder email for Q-2026-0142 without changing unit prices'
            : '向报价单 Q-2026-0142 买家联系人发送有效期提醒邮件（不修改任何单价与条款）',
          impactScope: isEn ? '1 external buyer recipient · quote total USD 18,400.00' : '1 位外部买家联系人 · 关联报价总额 USD 18,400.00',
          affectedTargetSummary: isEn ? 'Quote Q-2026-0142' : '报价单 Q-2026-0142',
          expiresAt: '2026-12-16T09:00:00.000Z',
          createdAt: '2026-12-16T07:05:00.000Z',
          requestedBy: isEn ? 'Quote Follow-up Rule' : '报价到期跟进规则',
          status: 'PENDING',
        },
        {
          id: 'standby_social_03',
          title: isEn ? 'Queue weekly product highlight draft for LinkedIn' : '排期每周新品规格亮点 LinkedIn 草稿',
          category: 'SOCIAL_DRAFT',
          riskTier: 'MEDIUM',
          proposedAction: isEn
            ? 'Prepare scheduled post slot using confirmed IP65 waterproof specification facts'
            : '引用已确认的 IP65 防护等级事实生成排期帖子草稿',
          impactScope: isEn ? '1 social channel slot · cancellable anytime before publish time' : '1 个社媒排期槽位 · 到点发布前可随时撤回',
          affectedTargetSummary: isEn ? 'LinkedIn Company Page' : 'LinkedIn 企业主页',
          expiresAt: '2026-12-16T15:00:00.000Z',
          createdAt: '2026-12-16T06:40:00.000Z',
          requestedBy: isEn ? 'Content Plan Scheduler' : '内容计划排期助手',
          status: 'PENDING',
        },
        {
          id: 'standby_inquiry_04',
          title: isEn ? 'Escalate 4h-unanswered inquiry to backup sales lead' : '将超 4 小时未回复询盘升级提醒至备选销售主管',
          category: 'INQUIRY_ESCALATION',
          riskTier: 'LOW',
          proposedAction: isEn
            ? 'Send internal workspace notification to backup sales lead and attach SLA badge'
            : '向内部备选销售主管发送工作台通知并标记优先响应',
          impactScope: isEn ? 'Internal team alert only · zero external buyer message' : '仅内部团队提醒 · 不向外部买家发送任何邮件',
          affectedTargetSummary: isEn ? 'Inquiry INQ-2026-0189' : '询盘 INQ-2026-0189',
          expiresAt: '2026-12-16T18:00:00.000Z',
          createdAt: '2026-12-16T07:35:00.000Z',
          requestedBy: isEn ? 'Inquiry SLA Escalation' : '询盘超时升级规则',
          status: 'PENDING',
        },
      ],
      runs: [
        {
          id: 'standby_run_01',
          title: isEn ? 'Catalog Fact Site Patch Pipeline' : '目录事实站点补丁流水线',
          category: 'SITE_PATCH',
          currentStep: isEn ? 'Paused at human approval gate' : '已在人工审批门禁处暂停等待确认',
          status: 'AWAITING_APPROVAL',
          updatedAt: '2026-12-16T07:15:00.000Z',
        },
        {
          id: 'standby_run_02',
          title: isEn ? 'Inquiry Response SLA Monitor' : '询盘响应时限巡检任务',
          category: 'INQUIRY_ESCALATION',
          currentStep: isEn ? 'Monitoring unanswered threshold windows' : '巡检未回复询盘超时窗口',
          status: 'RUNNING',
          updatedAt: '2026-12-16T07:40:00.000Z',
        },
      ],
    },
    grantsPayload: {
      autonomy: {
        currentLevel: 'L1',
        recommendedLevel: 'L2',
        firstReplyUndoWindowMinutes: 15,
        metrics: {
          consecutivePassCount: 24,
          zeroBlockDays: 14,
          avgReviewMinutes: 7,
        },
      },
      grants: [
        {
          id: 'standby_grant_01',
          scopeTitle: isEn ? 'Internal Inquiry SLA Alerts' : '询盘超时内部升级通知',
          capSummary: isEn ? 'Up to 20 internal alerts / day' : '每日上限 20 次内部提醒',
          validUntil: '2027-03-31T00:00:00.000Z',
          signer: isEn ? 'Workspace Owner' : '店铺所有者',
          status: 'ACTIVE',
        },
      ],
    },
  })
}
