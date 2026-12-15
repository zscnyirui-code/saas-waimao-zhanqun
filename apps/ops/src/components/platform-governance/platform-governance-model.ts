// 平台治理纯状态机模型（RSC 安全边界，严禁添加 use client）：
// 1. 平台自动化紧急总开关：社媒自动发帖 / 外发邮件序列 / AI 自动回复 / Webhook 派发四通道，全平台 / 行业 / 单租户三范围，
//    >=10 字事故原因校验，全平台动作强制接入 ReviewGate 双人 TOTP / 延时复核，恢复资格核验与已取消排期防复活保护，吉隆坡 UTC+8 审计回执；
// 2. 功能开关渐进灰度控制器：0% -> 5% Canary -> 25% -> 100% GA 顺序晋级、错误预算守卫与任意阶段一键紧急回退 0%；
// 3. 模型网关端点准入与提示词攻击回归门禁：数据驻留分级 L1-L3、零数据留存 DPA 核验、异构降级路由绑定、单日成本上限与 >=98% 攻击回归通过率门禁。

import {
  formatKualaLumpurDateTime,
  KUALA_LUMPUR_OFFSET_MS,
  type ReviewGateRecord,
  type ReviewMode,
  submitReviewGateAction,
} from '@/components/review-gate/review-gate-model'

export const AUTOMATION_CHANNELS = ['SOCIAL_AUTO_PUBLISH', 'OUTBOUND_EMAIL_SEQUENCE', 'AI_AUTO_REPLY', 'WEBHOOK_DISPATCH'] as const
export type AutomationChannel = (typeof AUTOMATION_CHANNELS)[number]

export const AUTOMATION_SCOPES = ['PLATFORM_ALL', 'INDUSTRY', 'TENANT'] as const
export type AutomationScope = (typeof AUTOMATION_SCOPES)[number]

export const AUTOMATION_OPERATIONS = ['PAUSE', 'RESUME'] as const
export type AutomationOperation = (typeof AUTOMATION_OPERATIONS)[number]

export const MIN_AUTOMATION_REASON_LENGTH = 10

export const ROLLOUT_STAGES = ['STAGE_0_OFF', 'STAGE_5_CANARY', 'STAGE_25_RING', 'STAGE_100_GA'] as const
export type RolloutStage = (typeof ROLLOUT_STAGES)[number]

export const ROLLOUT_STAGE_PERCENTAGES: Readonly<Record<RolloutStage, 0 | 5 | 25 | 100>> = {
  STAGE_0_OFF: 0,
  STAGE_5_CANARY: 5,
  STAGE_25_RING: 25,
  STAGE_100_GA: 100,
}

export const DEFAULT_ERROR_BUDGET_THRESHOLD_PCT = 1.0

export const DATA_RESIDENCY_TIERS = ['L1_PUBLIC', 'L2_BUSINESS', 'L3_CONFIDENTIAL'] as const
export type DataResidencyTier = (typeof DATA_RESIDENCY_TIERS)[number]

export const PROMPT_ATTACK_PASS_RATE_THRESHOLD = 98
export const MAX_DAILY_COST_CAP_USD = 50_000

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const RAW_SPEC_CODE_RE = /\b(?:UI-OP-\d+[a-z]?|O04|O08|O09|O19|O24|O25|O28|O29|O34|O40|O42|B-005|OPS-AUTOMATION-KILLSWITCH-GATEWAY-UI)\b/gi

let governanceSeq = 0

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function nextGovernanceIds(prefix: string, nowMs: number, customId?: string): { id: string; receiptRef: string; auditRef: string } {
  governanceSeq = (governanceSeq + 1) % 100_000
  const kl = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${kl.getUTCFullYear()}${pad2(kl.getUTCMonth() + 1)}${pad2(kl.getUTCDate())}`
  const seq = String(governanceSeq).padStart(4, '0')
  return {
    id: customId && customId.trim() !== '' ? customId.trim() : `${prefix}-${ymd}-${seq}`,
    receiptRef: `RCP-${prefix.toUpperCase()}-${ymd}-${seq}`,
    auditRef: `AUD-${prefix.toUpperCase()}-${ymd}-${seq}`,
  }
}

export function containsRawInternalIdentifier(text: string): boolean {
  if (typeof text !== 'string' || text.trim() === '') return false
  RAW_UUID_RE.lastIndex = 0
  RAW_SPEC_CODE_RE.lastIndex = 0
  return RAW_UUID_RE.test(text) || RAW_SPEC_CODE_RE.test(text)
}

export function sanitizeGovernanceText(text: string): string {
  if (typeof text !== 'string') return ''
  return text
    .replace(RAW_UUID_RE, '[redacted-ref]')
    .replace(RAW_SPEC_CODE_RE, '[policy-ref]')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function isValidAutomationReason(reason: string): boolean {
  if (typeof reason !== 'string') return false
  return reason.trim().length >= MIN_AUTOMATION_REASON_LENGTH
}

export interface AutomationTenantResumeCandidate {
  readonly tenantCode: string
  readonly tenantDisplayName: string
  readonly eligibleForResume: boolean
  readonly ineligibleReason?: string
  readonly activeScheduleCount: number
  readonly canceledScheduleCount: number
}

export interface AutomationResumeEligibilitySummary {
  readonly eligibleTenants: readonly AutomationTenantResumeCandidate[]
  readonly blockedTenants: readonly AutomationTenantResumeCandidate[]
  readonly totalResumableSchedules: number
  readonly preservedCanceledSchedules: number
}

export function evaluateAutomationResumeEligibility(candidates: readonly (AutomationTenantResumeCandidate | undefined)[]): AutomationResumeEligibilitySummary {
  const eligibleTenants: AutomationTenantResumeCandidate[] = []
  const blockedTenants: AutomationTenantResumeCandidate[] = []
  let totalResumableSchedules = 0
  let preservedCanceledSchedules = 0

  for (const item of candidates) {
    if (!item) continue
    const active = Number.isFinite(item.activeScheduleCount) && item.activeScheduleCount > 0 ? Math.floor(item.activeScheduleCount) : 0
    const canceled = Number.isFinite(item.canceledScheduleCount) && item.canceledScheduleCount > 0 ? Math.floor(item.canceledScheduleCount) : 0
    preservedCanceledSchedules += canceled
    if (item.eligibleForResume) {
      eligibleTenants.push(item)
      totalResumableSchedules += active
    } else {
      blockedTenants.push(item)
    }
  }

  return {
    eligibleTenants,
    blockedTenants,
    totalResumableSchedules,
    preservedCanceledSchedules,
  }
}

export type AutomationSwitchStatus = 'AWAITING_REVIEW_GATE' | 'ACTIVE' | 'REVOKED'

export interface AutomationAuditReceipt {
  readonly receiptRef: string
  readonly auditRef: string
  readonly operation: AutomationOperation
  readonly scope: AutomationScope
  readonly scopeTargetDisplay: string
  readonly channels: readonly AutomationChannel[]
  readonly reason: string
  readonly effectiveAtIso: string
  readonly effectiveAtUtc8: string
  readonly reviewerDisplay: string
  readonly resumedTenantCodes: readonly string[]
  readonly blockedTenantCodes: readonly string[]
  readonly canceledSchedulesStayCanceled: true
}

export interface AutomationSwitchRecord {
  readonly id: string
  readonly operation: AutomationOperation
  readonly scope: AutomationScope
  readonly scopeTargetDisplay: string
  readonly channels: readonly AutomationChannel[]
  readonly reason: string
  readonly requiresReviewGate: boolean
  readonly status: AutomationSwitchStatus
  readonly initiatorStaffId: string
  readonly initiatorDisplay: string
  readonly createdAtIso: string
  readonly createdAtUtc8: string
  readonly reviewGateRecord?: ReviewGateRecord
  readonly receipt?: AutomationAuditReceipt
  readonly revokedReason?: string
  readonly revokedAtUtc8?: string
}

export type AutomationSwitchValidationError =
  | 'channels_required'
  | 'invalid_channel'
  | 'invalid_scope'
  | 'scope_target_required'
  | 'reason_too_short'
  | 'initiator_required'
  | 'review_bypass_forbidden'
  | 'no_eligible_tenants_to_resume'
  | 'review_gate_rejected'

export interface SubmitAutomationSwitchInput {
  readonly id?: string
  readonly operation: AutomationOperation
  readonly scope: AutomationScope
  readonly scopeTarget?: string
  readonly channels: readonly string[]
  readonly reason: string
  readonly initiatorStaffId: string
  readonly initiatorDisplay?: string
  readonly reviewMode?: ReviewMode
  readonly delayMinutes?: number
  readonly resumeCandidates?: readonly (AutomationTenantResumeCandidate | undefined)[]
  readonly nowMs?: number
}

export type SubmitAutomationSwitchResult =
  | { readonly ok: true; readonly record: AutomationSwitchRecord }
  | { readonly ok: false; readonly errorCode: AutomationSwitchValidationError }

function normalizeChannels(
  rawChannels: readonly string[],
): { ok: true; channels: AutomationChannel[] } | { ok: false; errorCode: AutomationSwitchValidationError } {
  if (!Array.isArray(rawChannels) || rawChannels.length === 0) {
    return { ok: false, errorCode: 'channels_required' }
  }
  const selected = new Set<AutomationChannel>()
  for (const ch of rawChannels) {
    if (!(AUTOMATION_CHANNELS as readonly string[]).includes(ch)) {
      return { ok: false, errorCode: 'invalid_channel' }
    }
    selected.add(ch as AutomationChannel)
  }
  const ordered = AUTOMATION_CHANNELS.filter((ch) => selected.has(ch))
  if (ordered.length === 0) {
    return { ok: false, errorCode: 'channels_required' }
  }
  return { ok: true, channels: ordered }
}

export function submitAutomationSwitchAction(input: SubmitAutomationSwitchInput): SubmitAutomationSwitchResult {
  const normalizedChannels = normalizeChannels(input.channels)
  if (!normalizedChannels.ok) {
    return normalizedChannels
  }

  if (!(AUTOMATION_SCOPES as readonly string[]).includes(input.scope)) {
    return { ok: false, errorCode: 'invalid_scope' }
  }

  let scopeTargetDisplay = 'PLATFORM_ALL'
  if (input.scope === 'INDUSTRY' || input.scope === 'TENANT') {
    const rawTarget = typeof input.scopeTarget === 'string' ? sanitizeGovernanceText(input.scopeTarget) : ''
    if (rawTarget === '' || rawTarget === '[redacted-ref]') {
      return { ok: false, errorCode: 'scope_target_required' }
    }
    scopeTargetDisplay = rawTarget
  }

  if (!isValidAutomationReason(input.reason)) {
    return { ok: false, errorCode: 'reason_too_short' }
  }

  const initiatorStaffId = typeof input.initiatorStaffId === 'string' ? input.initiatorStaffId.trim() : ''
  if (initiatorStaffId === '') {
    return { ok: false, errorCode: 'initiator_required' }
  }

  const candidates = (input.resumeCandidates ?? []).filter((item): item is AutomationTenantResumeCandidate => Boolean(item))
  const eligibility = evaluateAutomationResumeEligibility(candidates)
  if (input.operation === 'RESUME' && candidates.length > 0 && eligibility.eligibleTenants.length === 0) {
    return { ok: false, errorCode: 'no_eligible_tenants_to_resume' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const nowUtc8 = formatKualaLumpurDateTime(nowMs)
  const sanitizedReason = sanitizeGovernanceText(input.reason)
  const initiatorDisplay = input.initiatorDisplay?.trim() ? sanitizeGovernanceText(input.initiatorDisplay) : 'Duty Operator'
  const ids = nextGovernanceIds('auto', nowMs, input.id)
  const requiresReviewGate = input.scope === 'PLATFORM_ALL'

  if (requiresReviewGate) {
    if (input.reviewMode === 'NONE') {
      return { ok: false, errorCode: 'review_bypass_forbidden' }
    }
    const mode: 'SECOND_PERSON' | 'DELAYED' = input.reviewMode === 'DELAYED' ? 'DELAYED' : 'SECOND_PERSON'
    const delayMin = Number.isFinite(input.delayMinutes) && (input.delayMinutes ?? 0) > 0 ? Number(input.delayMinutes) : 15
    const effectiveAt = mode === 'DELAYED' ? new Date(nowMs + delayMin * 60_000).toISOString() : undefined

    const gateRes = submitReviewGateAction({
      id: `rg-${ids.id}`,
      auditRef: ids.auditRef,
      tenantId: 'platform-automation-global',
      actionType: 'SITE_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: mode,
      initiatorStaffId,
      initiatorDisplayName: initiatorDisplay,
      reason: sanitizedReason,
      effectiveAt,
      nowMs,
    })

    if (!gateRes.ok) {
      return { ok: false, errorCode: 'review_gate_rejected' }
    }

    return {
      ok: true,
      record: {
        id: ids.id,
        operation: input.operation,
        scope: input.scope,
        scopeTargetDisplay,
        channels: normalizedChannels.channels,
        reason: sanitizedReason,
        requiresReviewGate: true,
        status: 'AWAITING_REVIEW_GATE',
        initiatorStaffId,
        initiatorDisplay,
        createdAtIso: nowIso,
        createdAtUtc8: nowUtc8,
        reviewGateRecord: gateRes.record,
      },
    }
  }

  const receipt: AutomationAuditReceipt = {
    receiptRef: ids.receiptRef,
    auditRef: ids.auditRef,
    operation: input.operation,
    scope: input.scope,
    scopeTargetDisplay,
    channels: normalizedChannels.channels,
    reason: sanitizedReason,
    effectiveAtIso: nowIso,
    effectiveAtUtc8: nowUtc8,
    reviewerDisplay: initiatorDisplay,
    resumedTenantCodes: input.operation === 'RESUME' ? eligibility.eligibleTenants.map((t) => t.tenantCode) : [],
    blockedTenantCodes: input.operation === 'RESUME' ? eligibility.blockedTenants.map((t) => t.tenantCode) : [],
    canceledSchedulesStayCanceled: true,
  }

  return {
    ok: true,
    record: {
      id: ids.id,
      operation: input.operation,
      scope: input.scope,
      scopeTargetDisplay,
      channels: normalizedChannels.channels,
      reason: sanitizedReason,
      requiresReviewGate: false,
      status: 'ACTIVE',
      initiatorStaffId,
      initiatorDisplay,
      createdAtIso: nowIso,
      createdAtUtc8: nowUtc8,
      receipt,
    },
  }
}

export type FinalizeAutomationSwitchResult =
  | { readonly ok: true; readonly record: AutomationSwitchRecord }
  | { readonly ok: false; readonly errorCode: 'record_mismatch' | 'review_gate_not_effective' | 'self_review_forbidden' }

export function finalizeAutomationSwitchViaReviewGate(
  record: AutomationSwitchRecord,
  gateRecord: ReviewGateRecord,
  options?: {
    readonly reviewerDisplay?: string
    readonly resumeCandidates?: readonly (AutomationTenantResumeCandidate | undefined)[]
  },
): FinalizeAutomationSwitchResult {
  if (!record.reviewGateRecord || record.reviewGateRecord.id !== gateRecord.id) {
    return { ok: false, errorCode: 'record_mismatch' }
  }

  if (gateRecord.reviewMode === 'SECOND_PERSON') {
    if (gateRecord.status !== 'EFFECTIVE' || !gateRecord.reviewerStaffId) {
      return { ok: false, errorCode: 'review_gate_not_effective' }
    }
    if (gateRecord.reviewerStaffId === record.initiatorStaffId) {
      return { ok: false, errorCode: 'self_review_forbidden' }
    }
  } else if (gateRecord.reviewMode === 'DELAYED') {
    if ((gateRecord.status !== 'POST_REVIEW_REQUIRED' && gateRecord.status !== 'EFFECTIVE') || !gateRecord.effectiveAt) {
      return { ok: false, errorCode: 'review_gate_not_effective' }
    }
  } else {
    return { ok: false, errorCode: 'review_gate_not_effective' }
  }

  const effectiveIso = gateRecord.effectiveAt ?? new Date().toISOString()
  const effectiveUtc8 = formatKualaLumpurDateTime(effectiveIso)
  const eligibility = evaluateAutomationResumeEligibility(options?.resumeCandidates ?? [])
  const reviewerDisplay =
    options?.reviewerDisplay?.trim() ||
    gateRecord.reviewerDisplayName?.trim() ||
    (gateRecord.reviewMode === 'DELAYED' ? `${record.initiatorDisplay} (Delayed Window)` : 'Second Reviewer')

  const receipt: AutomationAuditReceipt = {
    receiptRef: `RCP-${gateRecord.auditRef}`,
    auditRef: gateRecord.auditRef,
    operation: record.operation,
    scope: record.scope,
    scopeTargetDisplay: record.scopeTargetDisplay,
    channels: record.channels,
    reason: record.reason,
    effectiveAtIso: effectiveIso,
    effectiveAtUtc8: effectiveUtc8,
    reviewerDisplay: sanitizeGovernanceText(reviewerDisplay),
    resumedTenantCodes: record.operation === 'RESUME' ? eligibility.eligibleTenants.map((t) => t.tenantCode) : [],
    blockedTenantCodes: record.operation === 'RESUME' ? eligibility.blockedTenants.map((t) => t.tenantCode) : [],
    canceledSchedulesStayCanceled: true,
  }

  return {
    ok: true,
    record: {
      ...record,
      status: 'ACTIVE',
      reviewGateRecord: gateRecord,
      receipt,
    },
  }
}

export type RevokeAutomationSwitchResult =
  | { readonly ok: true; readonly record: AutomationSwitchRecord }
  | { readonly ok: false; readonly errorCode: 'record_mismatch' | 'review_gate_not_revoked' }

export function revokeAutomationSwitchViaReviewGate(record: AutomationSwitchRecord, revokedGateRecord: ReviewGateRecord): RevokeAutomationSwitchResult {
  if (!record.reviewGateRecord || record.reviewGateRecord.id !== revokedGateRecord.id) {
    return { ok: false, errorCode: 'record_mismatch' }
  }
  if (revokedGateRecord.status !== 'REVOKED' || !revokedGateRecord.revokedAt) {
    return { ok: false, errorCode: 'review_gate_not_revoked' }
  }
  return {
    ok: true,
    record: {
      ...record,
      status: 'REVOKED',
      reviewGateRecord: revokedGateRecord,
      revokedReason: revokedGateRecord.revokeReason ? sanitizeGovernanceText(revokedGateRecord.revokeReason) : undefined,
      revokedAtUtc8: formatKualaLumpurDateTime(revokedGateRecord.revokedAt),
    },
  }
}

// ============================================================================
// 功能开关渐进灰度控制器（0% -> 5% -> 25% -> 100% + 错误预算守卫 + 一键回滚 0%）
// ============================================================================

export interface FeatureFlagRolloutState {
  readonly flagKey: string
  readonly displayName: string
  readonly stage: RolloutStage
  readonly percentage: 0 | 5 | 25 | 100
  readonly observedErrorRatePct: number | null
  readonly errorBudgetThresholdPct: number
  readonly updatedAtIso: string
  readonly updatedAtUtc8: string
  readonly lastAuditRef: string
}

export interface RolloutTransitionReceipt {
  readonly auditRef: string
  readonly flagKey: string
  readonly previousStage: RolloutStage
  readonly nextStage: RolloutStage
  readonly percentage: 0 | 5 | 25 | 100
  readonly transitionKind: 'PROMOTE' | 'INSTANT_ROLLBACK'
  readonly observedErrorRatePct: number | null
  readonly errorBudgetThresholdPct: number
  readonly reason: string
  readonly effectiveAtIso: string
  readonly effectiveAtUtc8: string
}

export type RolloutErrorCode =
  | 'reason_too_short'
  | 'already_at_full_ga'
  | 'non_sequential_stage_promotion'
  | 'telemetry_unavailable'
  | 'error_budget_exceeded'
  | 'already_at_zero'

export function createInitialRolloutState(input?: {
  readonly flagKey?: string
  readonly displayName?: string
  readonly stage?: RolloutStage
  readonly observedErrorRatePct?: number | null
  readonly errorBudgetThresholdPct?: number
  readonly nowMs?: number
}): FeatureFlagRolloutState {
  const nowMs = input?.nowMs ?? Date.now()
  const stage = input?.stage ?? 'STAGE_0_OFF'
  const ids = nextGovernanceIds('flag', nowMs)
  return {
    flagKey: input?.flagKey?.trim() || 'industry-pack-canary-gate',
    displayName: input?.displayName?.trim() || 'Industry Capability Progressive Gate',
    stage,
    percentage: ROLLOUT_STAGE_PERCENTAGES[stage],
    observedErrorRatePct: input?.observedErrorRatePct === undefined ? null : input.observedErrorRatePct,
    errorBudgetThresholdPct: input?.errorBudgetThresholdPct ?? DEFAULT_ERROR_BUDGET_THRESHOLD_PCT,
    updatedAtIso: new Date(nowMs).toISOString(),
    updatedAtUtc8: formatKualaLumpurDateTime(nowMs),
    lastAuditRef: ids.auditRef,
  }
}

export function getNextRolloutStage(current: RolloutStage): RolloutStage | null {
  const idx = ROLLOUT_STAGES.indexOf(current)
  if (idx < 0 || idx >= ROLLOUT_STAGES.length - 1) return null
  return ROLLOUT_STAGES[idx + 1] ?? null
}

export function evaluateErrorBudgetGuard(
  observedErrorRatePct: number | null,
  thresholdPct: number,
): { readonly allowed: boolean; readonly reasonCode: 'ok' | 'telemetry_unavailable' | 'error_budget_exceeded' } {
  if (observedErrorRatePct === null || !Number.isFinite(observedErrorRatePct) || observedErrorRatePct < 0) {
    return { allowed: false, reasonCode: 'telemetry_unavailable' }
  }
  if (!Number.isFinite(thresholdPct) || thresholdPct < 0 || observedErrorRatePct > thresholdPct) {
    return { allowed: false, reasonCode: 'error_budget_exceeded' }
  }
  return { allowed: true, reasonCode: 'ok' }
}

export type RolloutTransitionResult =
  | { readonly ok: true; readonly state: FeatureFlagRolloutState; readonly receipt: RolloutTransitionReceipt }
  | { readonly ok: false; readonly errorCode: RolloutErrorCode; readonly state: FeatureFlagRolloutState }

export function promoteRolloutStage(
  state: FeatureFlagRolloutState,
  input: {
    readonly targetStage?: RolloutStage
    readonly reason: string
    readonly nowMs?: number
  },
): RolloutTransitionResult {
  if (!isValidAutomationReason(input.reason)) {
    return { ok: false, errorCode: 'reason_too_short', state }
  }

  const expectedNext = getNextRolloutStage(state.stage)
  if (!expectedNext) {
    return { ok: false, errorCode: 'already_at_full_ga', state }
  }

  if (input.targetStage && input.targetStage !== expectedNext) {
    return { ok: false, errorCode: 'non_sequential_stage_promotion', state }
  }

  const guard = evaluateErrorBudgetGuard(state.observedErrorRatePct, state.errorBudgetThresholdPct)
  if (!guard.allowed) {
    return {
      ok: false,
      errorCode: guard.reasonCode === 'telemetry_unavailable' ? 'telemetry_unavailable' : 'error_budget_exceeded',
      state,
    }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const nowUtc8 = formatKualaLumpurDateTime(nowMs)
  const ids = nextGovernanceIds('roll', nowMs)
  const sanitizedReason = sanitizeGovernanceText(input.reason)
  const percentage = ROLLOUT_STAGE_PERCENTAGES[expectedNext]

  const nextState: FeatureFlagRolloutState = {
    ...state,
    stage: expectedNext,
    percentage,
    updatedAtIso: nowIso,
    updatedAtUtc8: nowUtc8,
    lastAuditRef: ids.auditRef,
  }

  return {
    ok: true,
    state: nextState,
    receipt: {
      auditRef: ids.auditRef,
      flagKey: state.flagKey,
      previousStage: state.stage,
      nextStage: expectedNext,
      percentage,
      transitionKind: 'PROMOTE',
      observedErrorRatePct: state.observedErrorRatePct,
      errorBudgetThresholdPct: state.errorBudgetThresholdPct,
      reason: sanitizedReason,
      effectiveAtIso: nowIso,
      effectiveAtUtc8: nowUtc8,
    },
  }
}

export function rollbackRolloutToZero(
  state: FeatureFlagRolloutState,
  input: {
    readonly reason: string
    readonly nowMs?: number
  },
): RolloutTransitionResult {
  if (state.stage === 'STAGE_0_OFF') {
    return { ok: false, errorCode: 'already_at_zero', state }
  }
  if (!isValidAutomationReason(input.reason)) {
    return { ok: false, errorCode: 'reason_too_short', state }
  }

  const nowMs = input.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const nowUtc8 = formatKualaLumpurDateTime(nowMs)
  const ids = nextGovernanceIds('rbk', nowMs)
  const sanitizedReason = sanitizeGovernanceText(input.reason)

  const nextState: FeatureFlagRolloutState = {
    ...state,
    stage: 'STAGE_0_OFF',
    percentage: 0,
    updatedAtIso: nowIso,
    updatedAtUtc8: nowUtc8,
    lastAuditRef: ids.auditRef,
  }

  return {
    ok: true,
    state: nextState,
    receipt: {
      auditRef: ids.auditRef,
      flagKey: state.flagKey,
      previousStage: state.stage,
      nextStage: 'STAGE_0_OFF',
      percentage: 0,
      transitionKind: 'INSTANT_ROLLBACK',
      observedErrorRatePct: state.observedErrorRatePct,
      errorBudgetThresholdPct: state.errorBudgetThresholdPct,
      reason: sanitizedReason,
      effectiveAtIso: nowIso,
      effectiveAtUtc8: nowUtc8,
    },
  }
}

// ============================================================================
// 模型网关端点准入清单与提示词攻击回归评测门禁（>= 98% 通过率门槛）
// ============================================================================

export interface ModelEndpointAdmissionDraft {
  readonly endpointAlias: string
  readonly providerRegion: string
  readonly residencyTier: string
  readonly zeroDataRetentionDpaVerified: boolean
  readonly fallbackRouteAlias: string
  readonly dailyCostCapUsd: number
  readonly telemetryConnected: boolean
  readonly attackRegressionPassRatePct: number | null
  readonly operatorNote: string
}

export type ModelAdmissionBlockerCode =
  | 'endpoint_alias_required'
  | 'provider_region_required'
  | 'invalid_residency_tier'
  | 'dpa_unverified'
  | 'fallback_route_required'
  | 'fallback_route_self_reference'
  | 'invalid_daily_cost_cap'
  | 'eval_telemetry_unconnected'
  | 'attack_regression_below_threshold'
  | 'operator_note_too_short'

export interface ModelAdmissionEvaluation {
  readonly admissible: boolean
  readonly blockers: readonly ModelAdmissionBlockerCode[]
  readonly checklist: {
    readonly residencyValid: boolean
    readonly dpaVerified: boolean
    readonly fallbackBound: boolean
    readonly costCapValid: boolean
    readonly telemetryReady: boolean
    readonly attackRegressionPassed: boolean
  }
}

export interface ModelAdmissionReceipt {
  readonly receiptRef: string
  readonly auditRef: string
  readonly endpointAlias: string
  readonly providerRegion: string
  readonly residencyTier: DataResidencyTier
  readonly fallbackRouteAlias: string
  readonly dailyCostCapUsd: number
  readonly attackRegressionPassRatePct: number
  readonly operatorNote: string
  readonly activatedAtIso: string
  readonly activatedAtUtc8: string
}

export function evaluateModelEndpointAdmission(draft: ModelEndpointAdmissionDraft): ModelAdmissionEvaluation {
  const blockers: ModelAdmissionBlockerCode[] = []

  const alias = typeof draft.endpointAlias === 'string' ? draft.endpointAlias.trim() : ''
  const region = typeof draft.providerRegion === 'string' ? draft.providerRegion.trim() : ''
  const fallback = typeof draft.fallbackRouteAlias === 'string' ? draft.fallbackRouteAlias.trim() : ''

  if (alias === '') blockers.push('endpoint_alias_required')
  if (region === '') blockers.push('provider_region_required')

  const residencyValid = (DATA_RESIDENCY_TIERS as readonly string[]).includes(draft.residencyTier)
  if (!residencyValid) blockers.push('invalid_residency_tier')

  const dpaVerified = draft.zeroDataRetentionDpaVerified === true
  if (!dpaVerified) blockers.push('dpa_unverified')

  let fallbackBound = false
  if (fallback === '') {
    blockers.push('fallback_route_required')
  } else if (alias !== '' && fallback.toLowerCase() === alias.toLowerCase()) {
    blockers.push('fallback_route_self_reference')
  } else {
    fallbackBound = true
  }

  const costCapValid =
    typeof draft.dailyCostCapUsd === 'number' &&
    Number.isFinite(draft.dailyCostCapUsd) &&
    draft.dailyCostCapUsd > 0 &&
    draft.dailyCostCapUsd <= MAX_DAILY_COST_CAP_USD
  if (!costCapValid) blockers.push('invalid_daily_cost_cap')

  const telemetryReady =
    draft.telemetryConnected === true &&
    typeof draft.attackRegressionPassRatePct === 'number' &&
    Number.isFinite(draft.attackRegressionPassRatePct) &&
    draft.attackRegressionPassRatePct >= 0 &&
    draft.attackRegressionPassRatePct <= 100

  let attackRegressionPassed = false
  if (!telemetryReady) {
    blockers.push('eval_telemetry_unconnected')
  } else if ((draft.attackRegressionPassRatePct ?? 0) < PROMPT_ATTACK_PASS_RATE_THRESHOLD) {
    blockers.push('attack_regression_below_threshold')
  } else {
    attackRegressionPassed = true
  }

  if (!isValidAutomationReason(draft.operatorNote)) {
    blockers.push('operator_note_too_short')
  }

  return {
    admissible: blockers.length === 0,
    blockers,
    checklist: {
      residencyValid,
      dpaVerified,
      fallbackBound,
      costCapValid,
      telemetryReady,
      attackRegressionPassed,
    },
  }
}

export type ActivatePrimaryModelRouteResult =
  | { readonly ok: true; readonly evaluation: ModelAdmissionEvaluation; readonly receipt: ModelAdmissionReceipt }
  | {
      readonly ok: false
      readonly errorCode: ModelAdmissionBlockerCode
      readonly blockers: readonly ModelAdmissionBlockerCode[]
      readonly evaluation: ModelAdmissionEvaluation
    }

export function activatePrimaryModelRoute(
  draft: ModelEndpointAdmissionDraft,
  options?: { readonly nowMs?: number; readonly id?: string },
): ActivatePrimaryModelRouteResult {
  const evaluation = evaluateModelEndpointAdmission(draft)
  if (!evaluation.admissible) {
    return {
      ok: false,
      errorCode: evaluation.blockers[0] ?? 'eval_telemetry_unconnected',
      blockers: evaluation.blockers,
      evaluation,
    }
  }

  const nowMs = options?.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const nowUtc8 = formatKualaLumpurDateTime(nowMs)
  const ids = nextGovernanceIds('mdl', nowMs, options?.id)

  return {
    ok: true,
    evaluation,
    receipt: {
      receiptRef: ids.receiptRef,
      auditRef: ids.auditRef,
      endpointAlias: sanitizeGovernanceText(draft.endpointAlias),
      providerRegion: sanitizeGovernanceText(draft.providerRegion),
      residencyTier: draft.residencyTier as DataResidencyTier,
      fallbackRouteAlias: sanitizeGovernanceText(draft.fallbackRouteAlias),
      dailyCostCapUsd: Math.round(draft.dailyCostCapUsd * 100) / 100,
      attackRegressionPassRatePct: Math.round((draft.attackRegressionPassRatePct ?? 0) * 100) / 100,
      operatorNote: sanitizeGovernanceText(draft.operatorNote),
      activatedAtIso: nowIso,
      activatedAtUtc8: nowUtc8,
    },
  }
}
