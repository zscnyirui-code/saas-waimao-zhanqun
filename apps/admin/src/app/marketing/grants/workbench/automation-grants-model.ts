// 纯同构常设授权、自主度分级与工作流审批领域模型。
// 严禁声明客户端指令或引入 Node 专属模块，保证服务端渲染、客户端交互与单测行为完全一致。

export type AutomationLocale = 'zh-CN' | 'en'

export type AutomationShortRefPrefix = 'ORG' | 'ACT' | 'MND' | 'WFR' | 'APV' | 'RPL' | 'RCP' | 'REF'

export type AutonomyTier = 0 | 1 | 2 | 3

export type GrantScopeKey = 'social_publish' | 'inquiry_first_reply' | 'comment_faq' | 'fact_sync'

export type GrantChannelKey = 'linkedin' | 'facebook' | 'instagram' | 'email_inquiry' | 'site_content'

export type StandingGrantStatus = 'active' | 'expiring_soon' | 'expired' | 'revoked'

export type WorkflowRunStatus = 'running' | 'awaiting_approval' | 'paused' | 'failed' | 'completed'

export type AutonomyMissingMetricCode = 'APPROVAL_RATE_LOW' | 'ZERO_INTERCEPTION_DAYS_LOW' | 'BUDGET_HEADROOM_LOW'

export const GRANT_SCOPE_KEYS: readonly GrantScopeKey[] = ['social_publish', 'inquiry_first_reply', 'comment_faq', 'fact_sync'] as const

export const GRANT_CHANNEL_KEYS: readonly GrantChannelKey[] = ['linkedin', 'facebook', 'instagram', 'email_inquiry', 'site_content'] as const

export const AUTOMATION_GRANTS_API_ENDPOINTS = {
  grants: '/api/merchant/automation/grants',
  revokeGrant: (grantId: string) => `/api/merchant/automation/grants/${encodeURIComponent(grantId)}/revoke`,
  withdrawFirstReply: (replyId: string) => `/api/merchant/automation/first-replies/${encodeURIComponent(replyId)}/withdraw`,
  workflowRuns: '/api/merchant/workflows/runs',
  workflowApproval: (approvalId: string) => `/api/merchant/workflows/approvals/${encodeURIComponent(approvalId)}`,
} as const

export const MAX_STEP_UP_ATTEMPTS = 5
export const MIN_REJECTION_REASON_LENGTH = 5
export const MAX_REJECTION_REASON_LENGTH = 500
export const EXPIRING_SOON_DAYS_THRESHOLD = 7

export const AUTONOMY_UPGRADE_THRESHOLDS = {
  minApprovalRatePct: 98,
  minZeroInterceptionDays: 14,
  minBudgetHeadroomPct: 25,
} as const

export interface ActorAutomationAccess {
  readonly actorRole: 'owner' | 'admin' | 'member' | 'viewer'
  readonly isReadOnly: boolean
  readonly canManageGrants: boolean
  readonly canApproveWorkflows: boolean
}

export interface NormalizedStandingGrant {
  readonly id: string
  readonly shortRef: string
  readonly scope: GrantScopeKey
  readonly channels: readonly GrantChannelKey[]
  readonly dailyLimit: number
  readonly monthlyBudgetUsd: number
  readonly usedBudgetUsd: number
  /** Replaces the numeric caps when the stored authorization has none of them. */
  readonly capsNote: string | null
  readonly signerName: string
  readonly signerShortRef: string
  readonly signedAtIso: string | null
  readonly expiresAtIso: string | null
  readonly remainingDays: number | null
  readonly status: StandingGrantStatus
}

export interface NormalizedFirstReplyUndoItem {
  readonly id: string
  readonly shortRef: string
  readonly inquiryShortRef: string
  readonly buyerLabel: string
  readonly subjectSummary: string
  readonly remainingSeconds: number
  readonly windowMinutes: number
  readonly status: 'buffered' | 'withdrawn' | 'dispatched'
}

export interface NormalizedFirstReplyWindowPolicy {
  readonly enabled: boolean
  readonly windowMinutes: number
  readonly items: readonly NormalizedFirstReplyUndoItem[]
}

export interface NormalizedAutonomyUpgradeEvaluation {
  readonly currentTier: AutonomyTier
  readonly recommendedTier: AutonomyTier | null
  readonly recommendedScope: GrantScopeKey
  readonly consecutiveApprovalRatePct: number | null
  readonly zeroInterceptionDays: number | null
  readonly budgetHeadroomPct: number | null
  readonly eligible: boolean
  readonly missingMetrics: readonly AutonomyMissingMetricCode[]
}

export interface NormalizedGrantsSnapshot {
  readonly state: 'ready' | 'forbidden' | 'load_error'
  readonly access: ActorAutomationAccess
  readonly grants: readonly NormalizedStandingGrant[]
  readonly autonomy: NormalizedAutonomyUpgradeEvaluation
  /** False when the server computes no promotion metrics, so there is no recommendation to show */
  readonly recommendationAvailable?: boolean
  readonly firstReplyPolicy: NormalizedFirstReplyWindowPolicy
  readonly signingAvailable: boolean
  /** The FAQ auto-reply authorization can be signed now */
  readonly faqSignable: boolean
  readonly stepUpRequired: boolean
}

export interface NormalizedWorkflowRun {
  readonly id: string
  readonly shortRef: string
  readonly workflowName: string
  readonly grantShortRef: string | null
  readonly status: WorkflowRunStatus
  readonly currentStepLabel: string
  readonly stepIndex: number
  readonly totalSteps: number
  readonly updatedAtIso: string | null
}

export interface NormalizedWorkflowApprovalItem {
  readonly id: string
  readonly shortRef: string
  readonly workflowRunShortRef: string
  readonly actionTitle: string
  readonly triggerReason: string
  readonly impactSummary: string
  readonly requestedByLabel: string
  readonly submittedAtIso: string | null
}

export interface NormalizedWorkflowsSnapshot {
  readonly state: 'ready' | 'forbidden' | 'load_error'
  readonly runs: readonly NormalizedWorkflowRun[]
  readonly approvals: readonly NormalizedWorkflowApprovalItem[]
}

export interface GrantSignOrRenewDraftInput {
  readonly intent: 'sign' | 'renew'
  readonly renewFromId: string | null
  readonly scope: GrantScopeKey
  readonly channels: readonly GrantChannelKey[]
  readonly dailyLimit: string
  readonly monthlyBudgetUsd: string
  readonly durationDays: 30 | 60 | 90
  readonly acknowledgedTerms: boolean
  readonly stepUpCode: string
}

export type GrantDraftField = 'channels' | 'dailyLimit' | 'monthlyBudgetUsd' | 'acknowledgedTerms' | 'stepUpCode'

export type GrantDraftErrorCode =
  | 'CHANNELS_REQUIRED'
  | 'INVALID_DAILY_LIMIT'
  | 'INVALID_MONTHLY_BUDGET'
  | 'TERMS_REQUIRED'
  | 'STEP_UP_REQUIRED'
  | 'STEP_UP_INVALID_SIX_DIGITS'

export interface ValidatedGrantSubmission {
  readonly intent: 'sign' | 'renew'
  readonly renewFromId: string | null
  readonly scope: GrantScopeKey
  readonly channels: readonly GrantChannelKey[]
  readonly dailyLimit: number
  readonly monthlyBudgetUsd: number
  readonly durationDays: 30 | 60 | 90
  readonly stepUpCode: string
}

export type GrantDraftValidationResult =
  | { readonly ok: true; readonly cleaned: ValidatedGrantSubmission }
  | {
      readonly ok: false
      readonly fieldErrors: Partial<Record<GrantDraftField, GrantDraftErrorCode>>
      readonly firstInvalidField: GrantDraftField
    }

export type StepUpCodeValidationResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly code: 'STEP_UP_REQUIRED' | 'STEP_UP_INVALID_SIX_DIGITS' }

export type RejectionReasonValidationResult =
  | { readonly ok: true; readonly cleanedReason: string }
  | { readonly ok: false; readonly code: 'REASON_REQUIRED' | 'REASON_TOO_SHORT' | 'REASON_TOO_LONG' }

export type OperationReceiptKind = 'signed' | 'renewed' | 'revoked' | 'first_reply_withdrawn' | 'approval_approved' | 'approval_rejected'

export interface OperationReceipt {
  readonly receiptShortRef: string
  readonly kind: OperationReceiptKind
  readonly targetShortRef: string
  readonly timestampIso: string
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const EXACT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHex8(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return UUID_SINGLE_RE.test(value)
}

export function toShortAutomationRef(rawId: string, prefix: AutomationShortRefPrefix = 'REF'): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return `${prefix}-00000000`
  if (EXACT_UUID_RE.test(trimmed)) {
    const head = trimmed.slice(0, 4).toUpperCase()
    const tail = trimmed.slice(-4).toUpperCase()
    return `${prefix}-${head}${tail}`
  }
  const cleaned = trimmed.replace(UUID_GLOBAL_RE, (m) => fnv1aHex8(m))
  const alphaNum = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (alphaNum.length === 8) {
    return `${prefix}-${alphaNum}`
  }
  return `${prefix}-${fnv1aHex8(trimmed)}`
}

export function redactRawUuids(value: string, prefix: AutomationShortRefPrefix = 'REF'): string {
  if (!value) return ''
  return value.replace(UUID_GLOBAL_RE, (matched) => toShortAutomationRef(matched, prefix))
}

export function buildAutomationScopeKey(
  rawTenantId: string,
  rawUserId: string,
  locale?: string,
): {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly scopeKey: string
} {
  const workspaceShortRef = toShortAutomationRef(rawTenantId, 'ORG')
  const accountShortRef = toShortAutomationRef(rawUserId, 'ACT')
  const safeLocale: AutomationLocale = locale === 'en' ? 'en' : 'zh-CN'
  return {
    workspaceShortRef,
    accountShortRef,
    scopeKey: `${workspaceShortRef}:${accountShortRef}:${safeLocale}`,
  }
}

function sanitizeIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ms = Date.parse(raw.trim())
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

function sanitizeText(raw: unknown, fallback: string, prefix: AutomationShortRefPrefix = 'REF', maxLen = 200): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  return redactRawUuids(trimmed, prefix).slice(0, maxLen)
}

function normalizeScopeKey(raw: unknown): GrantScopeKey {
  if (raw === 'social_publish' || raw === 'inquiry_first_reply' || raw === 'comment_faq' || raw === 'fact_sync') {
    return raw
  }
  return 'social_publish'
}

export function defaultChannelsForScope(scope: GrantScopeKey): readonly GrantChannelKey[] {
  switch (scope) {
    case 'inquiry_first_reply':
      return ['email_inquiry']
    case 'fact_sync':
      return ['site_content']
    case 'comment_faq':
      return ['linkedin', 'facebook']
    default:
      return ['linkedin', 'facebook']
  }
}

function normalizeChannels(raw: unknown, fallbackScope: GrantScopeKey): readonly GrantChannelKey[] {
  if (!Array.isArray(raw)) return defaultChannelsForScope(fallbackScope)
  const valid = raw.filter(
    (item): item is GrantChannelKey =>
      item === 'linkedin' || item === 'facebook' || item === 'instagram' || item === 'email_inquiry' || item === 'site_content',
  )
  return valid.length > 0 ? Array.from(new Set(valid)) : defaultChannelsForScope(fallbackScope)
}

function normalizeAutonomyTier(raw: unknown): AutonomyTier {
  if (raw === 0 || raw === 1 || raw === 2 || raw === 3) return raw
  if (typeof raw === 'string') {
    const parsed = Number.parseInt(raw.replace(/[^0-9]/g, ''), 10)
    if (parsed === 0 || parsed === 1 || parsed === 2 || parsed === 3) return parsed
  }
  return 1
}

function normalizeFiniteMetric(raw: unknown, min: number, max: number): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  return Math.max(min, Math.min(max, Math.round(raw * 10) / 10))
}

export function evaluateAutonomyUpgrade(input: {
  readonly currentTier: unknown
  readonly recommendedScope?: unknown
  readonly consecutiveApprovalRatePct: unknown
  readonly zeroInterceptionDays: unknown
  readonly budgetHeadroomPct: unknown
}): NormalizedAutonomyUpgradeEvaluation {
  const currentTier = normalizeAutonomyTier(input.currentTier)
  const recommendedScope = normalizeScopeKey(input.recommendedScope)
  const consecutiveApprovalRatePct = normalizeFiniteMetric(input.consecutiveApprovalRatePct, 0, 100)
  const zeroInterceptionDays =
    typeof input.zeroInterceptionDays === 'number' && Number.isFinite(input.zeroInterceptionDays) ? Math.max(0, Math.trunc(input.zeroInterceptionDays)) : null
  const budgetHeadroomPct = normalizeFiniteMetric(input.budgetHeadroomPct, 0, 100)

  const missing: AutonomyMissingMetricCode[] = []
  if (consecutiveApprovalRatePct === null || consecutiveApprovalRatePct < AUTONOMY_UPGRADE_THRESHOLDS.minApprovalRatePct) {
    missing.push('APPROVAL_RATE_LOW')
  }
  if (zeroInterceptionDays === null || zeroInterceptionDays < AUTONOMY_UPGRADE_THRESHOLDS.minZeroInterceptionDays) {
    missing.push('ZERO_INTERCEPTION_DAYS_LOW')
  }
  if (budgetHeadroomPct === null || budgetHeadroomPct < AUTONOMY_UPGRADE_THRESHOLDS.minBudgetHeadroomPct) {
    missing.push('BUDGET_HEADROOM_LOW')
  }

  const recommendedTier: AutonomyTier | null = currentTier < 3 ? ((currentTier + 1) as AutonomyTier) : null
  const eligible = recommendedTier !== null && missing.length === 0

  return {
    currentTier,
    recommendedTier,
    recommendedScope,
    consecutiveApprovalRatePct,
    zeroInterceptionDays,
    budgetHeadroomPct,
    eligible,
    missingMetrics: Object.freeze(missing),
  }
}

function normalizeAccess(raw: unknown): ActorAutomationAccess {
  if (!isRecord(raw)) {
    return {
      actorRole: 'owner',
      isReadOnly: false,
      canManageGrants: true,
      canApproveWorkflows: true,
    }
  }
  const roleRaw = raw.actorRole
  const actorRole: ActorAutomationAccess['actorRole'] =
    roleRaw === 'owner' || roleRaw === 'admin' || roleRaw === 'member' || roleRaw === 'viewer' ? roleRaw : 'owner'
  const explicitReadOnly = raw.isReadOnly === true || actorRole === 'viewer'
  const canManageGrants = !explicitReadOnly && raw.canManageGrants !== false && (actorRole === 'owner' || actorRole === 'admin')
  const canApproveWorkflows = !explicitReadOnly && raw.canApproveWorkflows !== false && (actorRole === 'owner' || actorRole === 'admin')
  return {
    actorRole,
    isReadOnly: explicitReadOnly || (!canManageGrants && !canApproveWorkflows),
    canManageGrants,
    canApproveWorkflows,
  }
}

export function normalizeStandingGrantRow(raw: unknown, index: number, nowMs: number = Date.now()): NormalizedStandingGrant | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `mandate-${String(index + 1)}`
  const scope = normalizeScopeKey(raw.scope)
  const channels = normalizeChannels(raw.channels, scope)
  const dailyLimit = typeof raw.dailyLimit === 'number' && Number.isFinite(raw.dailyLimit) ? Math.max(1, Math.trunc(raw.dailyLimit)) : 5
  const monthlyBudgetUsd =
    typeof raw.monthlyBudgetUsd === 'number' && Number.isFinite(raw.monthlyBudgetUsd) ? Math.max(1, Math.round(raw.monthlyBudgetUsd * 100) / 100) : 100
  const usedBudgetUsd = typeof raw.usedBudgetUsd === 'number' && Number.isFinite(raw.usedBudgetUsd) ? Math.max(0, Math.round(raw.usedBudgetUsd * 100) / 100) : 0
  const signerName = sanitizeText(raw.signerName, 'Authorized Signer', 'ACT', 80)
  const signerRawId = typeof raw.signerId === 'string' && raw.signerId.trim() ? raw.signerId.trim() : signerName
  const signedAtIso = sanitizeIsoTimestamp(raw.signedAt ?? raw.signedAtIso)
  const expiresAtIso = sanitizeIsoTimestamp(raw.expiresAt ?? raw.expiresAtIso)

  let remainingDays: number | null = null
  if (expiresAtIso) {
    const diffMs = Date.parse(expiresAtIso) - nowMs
    remainingDays = Math.ceil(diffMs / (24 * 60 * 60 * 1000))
  }

  let status: StandingGrantStatus = 'active'
  if (raw.status === 'revoked') {
    status = 'revoked'
  } else if (raw.status === 'expired' || (remainingDays !== null && remainingDays <= 0)) {
    status = 'expired'
  } else if (raw.status === 'expiring_soon' || (remainingDays !== null && remainingDays <= EXPIRING_SOON_DAYS_THRESHOLD)) {
    status = 'expiring_soon'
  }

  return {
    id,
    shortRef: toShortAutomationRef(id, 'MND'),
    scope,
    channels,
    dailyLimit,
    monthlyBudgetUsd,
    usedBudgetUsd,
    capsNote: typeof raw.capsNote === 'string' && raw.capsNote.trim() ? sanitizeText(raw.capsNote, '', 'REF', 200) : null,
    signerName,
    signerShortRef: toShortAutomationRef(signerRawId, 'ACT'),
    signedAtIso,
    expiresAtIso,
    remainingDays,
    status,
  }
}

function normalizeFirstReplyPolicy(raw: unknown): NormalizedFirstReplyWindowPolicy {
  if (!isRecord(raw)) {
    return { enabled: true, windowMinutes: 15, items: [] }
  }
  const enabled = raw.enabled !== false
  const windowMinutes =
    typeof raw.windowMinutes === 'number' && Number.isFinite(raw.windowMinutes) ? Math.max(1, Math.min(120, Math.trunc(raw.windowMinutes))) : 15
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items: NormalizedFirstReplyUndoItem[] = []
  for (let i = 0; i < rawItems.length; i++) {
    const entry = rawItems[i]
    if (!isRecord(entry)) continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `reply-${String(i + 1)}`
    const inquiryId = typeof entry.inquiryId === 'string' && entry.inquiryId.trim() ? entry.inquiryId.trim() : id
    const remainingSeconds =
      typeof entry.remainingSeconds === 'number' && Number.isFinite(entry.remainingSeconds) ? Math.max(0, Math.trunc(entry.remainingSeconds)) : 0
    const rawStatus = entry.status
    const status: NormalizedFirstReplyUndoItem['status'] =
      rawStatus === 'withdrawn' ? 'withdrawn' : rawStatus === 'dispatched' || remainingSeconds <= 0 ? 'dispatched' : 'buffered'
    items.push({
      id,
      shortRef: toShortAutomationRef(id, 'RPL'),
      inquiryShortRef: toShortAutomationRef(inquiryId, 'RPL'),
      buyerLabel: sanitizeText(entry.buyerLabel, 'Buyer Inquiry', 'ORG', 100),
      subjectSummary: sanitizeText(entry.subjectSummary, 'Automated inquiry acknowledgment', 'REF', 160),
      remainingSeconds,
      windowMinutes,
      status,
    })
  }
  return {
    enabled,
    windowMinutes,
    items,
  }
}

const READ_ONLY_FORBIDDEN_ACCESS: ActorAutomationAccess = {
  actorRole: 'viewer',
  isReadOnly: true,
  canManageGrants: false,
  canApproveWorkflows: false,
}

const DEFAULT_AUTONOMY = evaluateAutonomyUpgrade({
  currentTier: 1,
  recommendedScope: 'social_publish',
  consecutiveApprovalRatePct: null,
  zeroInterceptionDays: null,
  budgetHeadroomPct: null,
})

export function resolveGrantsSnapshotFromHttp(httpStatus: number, payload: unknown, nowMs: number = Date.now()): NormalizedGrantsSnapshot {
  if (httpStatus === 403) {
    return {
      state: 'forbidden',
      access: READ_ONLY_FORBIDDEN_ACCESS,
      grants: [],
      autonomy: DEFAULT_AUTONOMY,
      firstReplyPolicy: { enabled: false, windowMinutes: 15, items: [] },
      signingAvailable: false,
      faqSignable: false,
      stepUpRequired: true,
    }
  }
  if (httpStatus < 200 || httpStatus >= 300 || !isRecord(payload)) {
    return {
      state: 'load_error',
      access: READ_ONLY_FORBIDDEN_ACCESS,
      grants: [],
      autonomy: DEFAULT_AUTONOMY,
      firstReplyPolicy: { enabled: false, windowMinutes: 15, items: [] },
      signingAvailable: false,
      faqSignable: false,
      stepUpRequired: true,
    }
  }

  const access = normalizeAccess(payload.access)
  const rawGrants = Array.isArray(payload.grants) ? payload.grants : []
  const grants: NormalizedStandingGrant[] = []
  for (let i = 0; i < rawGrants.length; i++) {
    const normalized = normalizeStandingGrantRow(rawGrants[i], i, nowMs)
    if (normalized) grants.push(normalized)
  }

  const rawAutonomy = isRecord(payload.autonomy) ? payload.autonomy : {}
  const autonomy = evaluateAutonomyUpgrade({
    currentTier: rawAutonomy.currentTier,
    recommendedScope: rawAutonomy.recommendedScope,
    consecutiveApprovalRatePct: rawAutonomy.consecutiveApprovalRatePct,
    zeroInterceptionDays: rawAutonomy.zeroInterceptionDays,
    budgetHeadroomPct: rawAutonomy.budgetHeadroomPct,
  })

  const firstReplyPolicy = normalizeFirstReplyPolicy(payload.firstReplyWindow ?? payload.firstReplyPolicy)

  return {
    state: access.isReadOnly ? 'forbidden' : 'ready',
    access,
    grants,
    autonomy,
    recommendationAvailable: rawAutonomy.recommendationAvailable !== false,
    firstReplyPolicy,
    signingAvailable: payload.signingAvailable !== false,
    faqSignable: payload.faqSignable === true,
    stepUpRequired: payload.stepUpRequired !== false,
  }
}

export function resolveWorkflowsSnapshotFromHttp(httpStatus: number, payload: unknown): NormalizedWorkflowsSnapshot {
  if (httpStatus === 403) {
    return { state: 'forbidden', runs: [], approvals: [] }
  }
  if (httpStatus < 200 || httpStatus >= 300 || !isRecord(payload)) {
    return { state: 'load_error', runs: [], approvals: [] }
  }

  const rawRuns = Array.isArray(payload.runs) ? payload.runs : []
  const runs: NormalizedWorkflowRun[] = []
  for (let i = 0; i < rawRuns.length; i++) {
    const entry = rawRuns[i]
    if (!isRecord(entry)) continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `run-${String(i + 1)}`
    const statusRaw = typeof entry.status === 'string' ? entry.status.toLowerCase() : ''
    const status: WorkflowRunStatus =
      statusRaw === 'running' || statusRaw === 'awaiting_approval' || statusRaw === 'paused' || statusRaw === 'failed' || statusRaw === 'completed'
        ? statusRaw
        : 'running'
    const totalSteps = typeof entry.totalSteps === 'number' && Number.isFinite(entry.totalSteps) ? Math.max(1, Math.trunc(entry.totalSteps)) : 1
    const stepIndex =
      typeof entry.stepIndex === 'number' && Number.isFinite(entry.stepIndex) ? Math.max(1, Math.min(totalSteps, Math.trunc(entry.stepIndex))) : 1
    const grantIdRaw = typeof entry.grantId === 'string' && entry.grantId.trim() ? entry.grantId.trim() : null

    runs.push({
      id,
      shortRef: toShortAutomationRef(id, 'WFR'),
      workflowName: sanitizeText(entry.workflowName, 'Automation Workflow', 'WFR', 120),
      grantShortRef: grantIdRaw ? toShortAutomationRef(grantIdRaw, 'MND') : null,
      status,
      currentStepLabel: sanitizeText(entry.currentStepLabel, 'Processing step', 'REF', 140),
      stepIndex,
      totalSteps,
      updatedAtIso: sanitizeIsoTimestamp(entry.updatedAt ?? entry.updatedAtIso),
    })
  }

  const rawApprovals = Array.isArray(payload.approvals) ? payload.approvals : []
  const approvals: NormalizedWorkflowApprovalItem[] = []
  for (let i = 0; i < rawApprovals.length; i++) {
    const entry = rawApprovals[i]
    // 报价审批只在 /automation/approvals 处理：那里显示只给一次的买家链接
    if (!isRecord(entry) || entry.target === 'QUOTE') continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `approval-${String(i + 1)}`
    const wfRunRaw = typeof entry.workflowRunId === 'string' && entry.workflowRunId.trim() ? entry.workflowRunId.trim() : id
    approvals.push({
      id,
      shortRef: toShortAutomationRef(id, 'APV'),
      workflowRunShortRef: toShortAutomationRef(wfRunRaw, 'WFR'),
      actionTitle: sanitizeText(entry.actionTitle, 'Pending outbound action', 'APV', 160),
      triggerReason: sanitizeText(entry.triggerReason, 'Policy threshold checkpoint', 'REF', 160),
      impactSummary: sanitizeText(entry.impactSummary, 'Requires authorized review', 'REF', 180),
      requestedByLabel: sanitizeText(entry.requestedBy ?? entry.requestedByLabel, 'Automation Draft', 'ACT', 100),
      submittedAtIso: sanitizeIsoTimestamp(entry.submittedAt ?? entry.submittedAtIso),
    })
  }

  return {
    state: 'ready',
    runs,
    approvals,
  }
}

export function validateSixDigitStepUpCode(raw: string): StepUpCodeValidationResult {
  const trimmed = String(raw ?? '').trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'STEP_UP_REQUIRED' }
  }
  if (!/^\d{6}$/.test(trimmed)) {
    return { ok: false, code: 'STEP_UP_INVALID_SIX_DIGITS' }
  }
  return { ok: true, code: trimmed }
}

export function validateGrantSignOrRenewDraft(draft: GrantSignOrRenewDraftInput): GrantDraftValidationResult {
  const fieldErrors: Partial<Record<GrantDraftField, GrantDraftErrorCode>> = {}
  const order: GrantDraftField[] = []

  if (!Array.isArray(draft.channels) || draft.channels.length === 0) {
    fieldErrors.channels = 'CHANNELS_REQUIRED'
    order.push('channels')
  }

  const parsedDaily = Number(String(draft.dailyLimit ?? '').trim())
  if (!Number.isInteger(parsedDaily) || parsedDaily < 1 || parsedDaily > 500) {
    fieldErrors.dailyLimit = 'INVALID_DAILY_LIMIT'
    order.push('dailyLimit')
  }

  const parsedBudget = Number(String(draft.monthlyBudgetUsd ?? '').trim())
  if (!Number.isFinite(parsedBudget) || parsedBudget < 1 || parsedBudget > 100000) {
    fieldErrors.monthlyBudgetUsd = 'INVALID_MONTHLY_BUDGET'
    order.push('monthlyBudgetUsd')
  }

  if (!draft.acknowledgedTerms) {
    fieldErrors.acknowledgedTerms = 'TERMS_REQUIRED'
    order.push('acknowledgedTerms')
  }

  const stepUpResult = validateSixDigitStepUpCode(draft.stepUpCode)
  if (!stepUpResult.ok) {
    fieldErrors.stepUpCode = stepUpResult.code
    order.push('stepUpCode')
  }

  const firstInvalidField = order[0]
  if (firstInvalidField || !stepUpResult.ok) {
    return {
      ok: false,
      fieldErrors,
      firstInvalidField: firstInvalidField ?? 'stepUpCode',
    }
  }

  return {
    ok: true,
    cleaned: {
      intent: draft.intent,
      renewFromId: draft.renewFromId,
      scope: draft.scope,
      channels: Array.from(new Set(draft.channels)),
      dailyLimit: parsedDaily,
      monthlyBudgetUsd: Math.round(parsedBudget * 100) / 100,
      durationDays: draft.durationDays,
      stepUpCode: stepUpResult.code,
    },
  }
}

export function validateApprovalRejectionReason(raw: string): RejectionReasonValidationResult {
  const trimmed = String(raw ?? '').trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'REASON_REQUIRED' }
  }
  if (trimmed.length < MIN_REJECTION_REASON_LENGTH) {
    return { ok: false, code: 'REASON_TOO_SHORT' }
  }
  if (trimmed.length > MAX_REJECTION_REASON_LENGTH) {
    return { ok: false, code: 'REASON_TOO_LONG' }
  }
  return {
    ok: true,
    cleanedReason: redactRawUuids(trimmed, 'REF'),
  }
}

export function evaluateStepUpLockout(failedAttempts: number, httpStatus?: number): { readonly locked: boolean; readonly remainingAttempts: number } {
  const safeCount = Math.max(0, Math.trunc(failedAttempts))
  const remainingAttempts = Math.max(0, MAX_STEP_UP_ATTEMPTS - safeCount)
  const locked = httpStatus === 429 || safeCount >= MAX_STEP_UP_ATTEMPTS
  return { locked, remainingAttempts }
}

export function formatUsdAmount(amount: number, locale: AutomationLocale): string {
  const safe = Number.isFinite(amount) ? amount : 0
  try {
    return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safe)
  } catch {
    return `USD ${safe.toFixed(2)}`
  }
}

export function formatUtcTimestamp(iso: string | null, locale: AutomationLocale): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
      hour12: false,
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
  }
}
