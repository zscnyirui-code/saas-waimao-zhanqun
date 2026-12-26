// 长耗时按量任务 1.5x 成本上限熔断、一键暂停/中止释放冻结额与恢复放行回执纯领域模型（RSC 服务端与客户端切片同构复用，零客户端指令）。
// 全程采用 BigInt 整数分（CNY minor units）精确运算，彻底消除 IEEE-754 浮点舍入误差，并全局拦截 36 位原始 UUID 泄漏。

import type { EnabledAdminLocale } from '@platform/i18n'

export const MAX_COST_CAP_CENTS = 10_000_000_000n // 人民币一亿元安全上限（整数分）
export const COST_CAP_MULTIPLIER_NUM = 3n
export const COST_CAP_MULTIPLIER_DEN = 2n

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const STRICT_YUAN_PATTERN = /^(?:0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/
const SIGNED_INTEGER_PATTERN = /^-?\d+$/

export type CostCapRefPrefix = 'JOB' | 'CAP' | 'RCP' | 'SCP' | 'REF'

export type CostCapJobStatus = 'RUNNING_WITHIN_CAP' | 'BREACHED_PENDING_CONFIRM' | 'PAUSED' | 'RESUMED_AT_NEW_CAP' | 'ABORTED_RELEASED'

export type CostCapDecisionAction = 'APPROVE_NEW_CAP' | 'PAUSE_IMMEDIATE' | 'ABORT_RELEASE_HOLD' | 'RESUME_WITHIN_CAP'

export type CostCapAmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE'

export type CostCapAmountParseResult = { readonly ok: true; readonly cents: bigint } | { readonly ok: false; readonly code: CostCapAmountParseErrorCode }

export type CostCapApprovalErrorCode = 'RISK_NOT_ACCEPTED' | 'CAP_EMPTY' | 'CAP_INVALID_FORMAT' | 'CAP_BELOW_ESTIMATE' | 'CAP_OUT_OF_RANGE'

export interface CostCapJobInput {
  readonly id: string
  readonly title: string
  readonly scopeLabel?: string
  readonly originalBudgetCents: bigint | number
  readonly estimatedCostCents: bigint | number
  readonly frozenHoldCents?: bigint | number
  readonly approvedOverrideCapCents?: bigint | number | null
  readonly status?: CostCapJobStatus
  readonly updatedAt?: string
}

export interface NormalizedCostCapJob {
  readonly shortRef: string
  readonly title: string
  readonly scopeLabel: string
  readonly originalBudgetCents: bigint
  readonly cap150Cents: bigint
  readonly estimatedCostCents: bigint
  readonly effectiveCapCents: bigint
  readonly approvedOverrideCapCents: bigint | null
  readonly frozenHoldCents: bigint
  readonly overCap150Cents: bigint
  readonly exceeds150Threshold: boolean
  readonly requiresSecondaryConfirm: boolean
  readonly multiplierLabel: string
  readonly status: CostCapJobStatus
  readonly updatedAt: string
}

export interface CostCapActionReceipt {
  readonly receiptRef: string
  readonly jobShortRef: string
  readonly jobTitle: string
  readonly action: CostCapDecisionAction
  readonly resultingStatus: CostCapJobStatus
  readonly originalBudgetCents: bigint
  readonly cap150Cents: bigint
  readonly effectiveCapCents: bigint
  readonly estimatedCostCents: bigint
  readonly frozenHoldCents: bigint
  readonly actedAt: string
  readonly externalBillingConnected: boolean
  readonly settlementHonestyMode: 'UNCONNECTED_NO_CHARGE' | 'PREAUTH_HOLD_ONLY'
}

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix: string = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortJobRef(rawId: string, prefix: 'JOB' | 'CAP' | 'RCP' | 'SCP' = 'JOB'): string {
  const trimmed = rawId.trim()
  if (trimmed.length === 0) {
    return `${prefix}-000000`
  }
  if (!containsRawUuid(trimmed) && /^[A-Z0-9][A-Z0-9_-]{2,23}$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  return `${prefix}-${fnv1aShortCode(trimmed.toLowerCase())}`
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}:${userId}:${locale}`)}`
}

export function buildDeterministicCostCapReceiptRef(jobShortRef: string, action: CostCapDecisionAction, capCents: bigint): string {
  return `RCP-CAP-${fnv1aShortCode(`${jobShortRef}:${action}:${String(capCents)}`)}`
}

function toSignedMinorCentsBigInt(raw: bigint | number | string): bigint {
  if (typeof raw === 'bigint') {
    return raw
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0n
    return BigInt(Math.trunc(raw))
  }
  const trimmed = raw.trim()
  if (!SIGNED_INTEGER_PATTERN.test(trimmed)) {
    return 0n
  }
  return BigInt(trimmed)
}

export function toMinorCentsBigInt(raw: bigint | number | string): bigint {
  const signed = toSignedMinorCentsBigInt(raw)
  return signed < 0n ? 0n : signed
}

export function parseYuanToMinorCentsBigInt(raw: string): CostCapAmountParseResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  if (!STRICT_YUAN_PATTERN.test(trimmed)) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const [wholePart = '0', fracPart = ''] = trimmed.split('.')
  const cents = BigInt(wholePart) * 100n + BigInt(fracPart.padEnd(2, '0'))
  if (cents <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (cents > MAX_COST_CAP_CENTS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, cents }
}

const zhIntegerFormatter = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

const enIntegerFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

export function formatMinorCents(cents: bigint | number, locale: EnabledAdminLocale = 'zh-CN', currency = 'CNY'): string {
  const signed = toSignedMinorCentsBigInt(cents)
  const negative = signed < 0n
  const abs = negative ? -signed : signed
  const yuanWhole = abs / 100n
  const remCents = abs % 100n
  const grouped = (locale === 'en' ? enIntegerFormatter : zhIntegerFormatter).format(yuanWhole)
  const signPrefix = negative ? '-' : ''
  const currencyPrefix = currency !== 'CNY' ? `${currency} ` : locale === 'en' ? 'CNY ' : '¥ '
  return `${currencyPrefix}${signPrefix}${grouped}.${String(remCents).padStart(2, '0')}`
}

export function formatMinorCentsToPlainYuan(cents: bigint | number): string {
  const safe = toMinorCentsBigInt(cents)
  const yuanWhole = safe / 100n
  const remCents = safe % 100n
  return `${String(yuanWhole)}.${String(remCents).padStart(2, '0')}`
}

/**
 * 计算原预算的 1.5 倍整数分熔断上限：
 * 对任意非负整数分 B 与预估分 E，E > (B * 3n) / 2n 与交叉相乘 E * 2n > B * 3n 完全等价。
 */
export function computeCap150Cents(originalBudgetCents: bigint | number): bigint {
  const budget = toMinorCentsBigInt(originalBudgetCents)
  return (budget * COST_CAP_MULTIPLIER_NUM) / COST_CAP_MULTIPLIER_DEN
}

export function isExceeding150Cap(estimatedCostCents: bigint | number, originalBudgetCents: bigint | number): boolean {
  const estimated = toMinorCentsBigInt(estimatedCostCents)
  const budget = toMinorCentsBigInt(originalBudgetCents)
  return estimated * COST_CAP_MULTIPLIER_DEN > budget * COST_CAP_MULTIPLIER_NUM
}

export function formatCostMultiplier(estimatedCostCents: bigint | number, originalBudgetCents: bigint | number): string {
  const estimated = toMinorCentsBigInt(estimatedCostCents)
  const budget = toMinorCentsBigInt(originalBudgetCents)
  if (budget <= 0n) {
    return '—'
  }
  const scaledHundredths = (estimated * 100n) / budget
  const whole = scaledHundredths / 100n
  const frac = scaledHundredths % 100n
  return `${String(whole)}.${String(frac).padStart(2, '0')}x`
}

export function normalizeCostCapJob(input: CostCapJobInput, _options?: { readonly externalBillingConnected?: boolean }): NormalizedCostCapJob {
  const shortRef = toShortJobRef(input.id, 'JOB')
  const title = redactRawUuids(input.title.trim(), 'REF')
  const scopeLabel = redactRawUuids((input.scopeLabel ?? '').trim(), 'SCP')
  const updatedAt = redactRawUuids((input.updatedAt ?? '2026-12-16 08:00 UTC').trim(), 'TIM')

  const originalBudgetCents = toMinorCentsBigInt(input.originalBudgetCents)
  const cap150Cents = computeCap150Cents(originalBudgetCents)
  const estimatedCostCents = toMinorCentsBigInt(input.estimatedCostCents)
  const rawOverride =
    input.approvedOverrideCapCents !== null && input.approvedOverrideCapCents !== undefined ? toMinorCentsBigInt(input.approvedOverrideCapCents) : 0n
  const approvedOverrideCapCents = rawOverride > 0n ? rawOverride : null
  const effectiveCapCents = approvedOverrideCapCents ?? originalBudgetCents

  const exceeds150Threshold = isExceeding150Cap(estimatedCostCents, originalBudgetCents)
  const overCap150Cents = estimatedCostCents > cap150Cents ? estimatedCostCents - cap150Cents : 0n
  const requiresSecondaryConfirm = exceeds150Threshold && (approvedOverrideCapCents === null || estimatedCostCents > approvedOverrideCapCents)

  let status: CostCapJobStatus
  if (input.status === 'ABORTED_RELEASED') {
    status = 'ABORTED_RELEASED'
  } else if (input.status === 'PAUSED') {
    status = 'PAUSED'
  } else if (requiresSecondaryConfirm) {
    status = 'BREACHED_PENDING_CONFIRM'
  } else if (approvedOverrideCapCents !== null && approvedOverrideCapCents >= estimatedCostCents) {
    status = 'RESUMED_AT_NEW_CAP'
  } else {
    status = 'RUNNING_WITHIN_CAP'
  }

  const rawFrozen = input.frozenHoldCents !== undefined ? toMinorCentsBigInt(input.frozenHoldCents) : 0n
  const frozenHoldCents = status === 'ABORTED_RELEASED' || status === 'PAUSED' ? 0n : rawFrozen

  return {
    shortRef,
    title,
    scopeLabel,
    originalBudgetCents,
    cap150Cents,
    estimatedCostCents,
    effectiveCapCents,
    approvedOverrideCapCents,
    frozenHoldCents,
    overCap150Cents,
    exceeds150Threshold,
    requiresSecondaryConfirm,
    multiplierLabel: formatCostMultiplier(estimatedCostCents, originalBudgetCents),
    status,
    updatedAt,
  }
}

export type CapApprovalValidationResult =
  | { readonly ok: true; readonly approvedCapCents: bigint }
  | { readonly ok: false; readonly errors: Partial<Record<'riskAccepted' | 'adjustedCapYuan', CostCapApprovalErrorCode>> }

export function validateCapApprovalInput(params: {
  readonly riskAccepted: boolean
  readonly adjustedCapYuan: string
  readonly estimatedCostCents: bigint
}): CapApprovalValidationResult {
  const errors: Partial<Record<'riskAccepted' | 'adjustedCapYuan', CostCapApprovalErrorCode>> = {}

  if (!params.riskAccepted) {
    errors.riskAccepted = 'RISK_NOT_ACCEPTED'
  }

  const parsed = parseYuanToMinorCentsBigInt(params.adjustedCapYuan)
  if (!parsed.ok) {
    if (parsed.code === 'EMPTY') {
      errors.adjustedCapYuan = 'CAP_EMPTY'
    } else if (parsed.code === 'OUT_OF_RANGE') {
      errors.adjustedCapYuan = 'CAP_OUT_OF_RANGE'
    } else {
      errors.adjustedCapYuan = 'CAP_INVALID_FORMAT'
    }
  } else if (parsed.cents < params.estimatedCostCents) {
    errors.adjustedCapYuan = 'CAP_BELOW_ESTIMATE'
  }

  if (Object.keys(errors).length > 0 || !parsed.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    approvedCapCents: parsed.cents,
  }
}

export type CostCapTransitionResult =
  | { readonly ok: true; readonly job: NormalizedCostCapJob; readonly receipt: CostCapActionReceipt }
  | { readonly ok: false; readonly reason: 'REQUIRES_SECONDARY_CONFIRM' | 'CAP_BELOW_ESTIMATE' }

export function applyCostCapDecision(
  job: NormalizedCostCapJob,
  decision: {
    readonly action: CostCapDecisionAction
    readonly approvedCapCents?: bigint
    readonly actedAt: string
    readonly receiptRef?: string
    readonly externalBillingConnected: boolean
  },
): CostCapTransitionResult {
  const cleanActedAt = redactRawUuids(decision.actedAt.trim() || '2026-12-16T08:30:00Z', 'TIM')
  const settlementHonestyMode = decision.externalBillingConnected ? 'PREAUTH_HOLD_ONLY' : 'UNCONNECTED_NO_CHARGE'

  if (decision.action === 'APPROVE_NEW_CAP') {
    const nextCap = decision.approvedCapCents
    if (nextCap === undefined || nextCap < job.estimatedCostCents) {
      return { ok: false, reason: 'CAP_BELOW_ESTIMATE' }
    }
    const nextFrozen = decision.externalBillingConnected ? job.estimatedCostCents : 0n
    const updatedJob: NormalizedCostCapJob = {
      ...job,
      approvedOverrideCapCents: nextCap,
      effectiveCapCents: nextCap,
      frozenHoldCents: nextFrozen,
      requiresSecondaryConfirm: false,
      status: 'RESUMED_AT_NEW_CAP',
      updatedAt: cleanActedAt,
    }
    const receiptRef = decision.receiptRef?.trim()
      ? redactRawUuids(decision.receiptRef.trim(), 'RCP')
      : buildDeterministicCostCapReceiptRef(job.shortRef, 'APPROVE_NEW_CAP', nextCap)
    return {
      ok: true,
      job: updatedJob,
      receipt: {
        receiptRef,
        jobShortRef: job.shortRef,
        jobTitle: job.title,
        action: 'APPROVE_NEW_CAP',
        resultingStatus: 'RESUMED_AT_NEW_CAP',
        originalBudgetCents: job.originalBudgetCents,
        cap150Cents: job.cap150Cents,
        effectiveCapCents: nextCap,
        estimatedCostCents: job.estimatedCostCents,
        frozenHoldCents: nextFrozen,
        actedAt: cleanActedAt,
        externalBillingConnected: decision.externalBillingConnected,
        settlementHonestyMode,
      },
    }
  }

  if (decision.action === 'PAUSE_IMMEDIATE') {
    const updatedJob: NormalizedCostCapJob = {
      ...job,
      frozenHoldCents: 0n,
      status: 'PAUSED',
      updatedAt: cleanActedAt,
    }
    const receiptRef = decision.receiptRef?.trim()
      ? redactRawUuids(decision.receiptRef.trim(), 'RCP')
      : buildDeterministicCostCapReceiptRef(job.shortRef, 'PAUSE_IMMEDIATE', job.effectiveCapCents)
    return {
      ok: true,
      job: updatedJob,
      receipt: {
        receiptRef,
        jobShortRef: job.shortRef,
        jobTitle: job.title,
        action: 'PAUSE_IMMEDIATE',
        resultingStatus: 'PAUSED',
        originalBudgetCents: job.originalBudgetCents,
        cap150Cents: job.cap150Cents,
        effectiveCapCents: job.effectiveCapCents,
        estimatedCostCents: job.estimatedCostCents,
        frozenHoldCents: 0n,
        actedAt: cleanActedAt,
        externalBillingConnected: decision.externalBillingConnected,
        settlementHonestyMode,
      },
    }
  }

  if (decision.action === 'ABORT_RELEASE_HOLD') {
    const updatedJob: NormalizedCostCapJob = {
      ...job,
      frozenHoldCents: 0n,
      status: 'ABORTED_RELEASED',
      updatedAt: cleanActedAt,
    }
    const receiptRef = decision.receiptRef?.trim()
      ? redactRawUuids(decision.receiptRef.trim(), 'RCP')
      : buildDeterministicCostCapReceiptRef(job.shortRef, 'ABORT_RELEASE_HOLD', 0n)
    return {
      ok: true,
      job: updatedJob,
      receipt: {
        receiptRef,
        jobShortRef: job.shortRef,
        jobTitle: job.title,
        action: 'ABORT_RELEASE_HOLD',
        resultingStatus: 'ABORTED_RELEASED',
        originalBudgetCents: job.originalBudgetCents,
        cap150Cents: job.cap150Cents,
        effectiveCapCents: job.effectiveCapCents,
        estimatedCostCents: job.estimatedCostCents,
        frozenHoldCents: 0n,
        actedAt: cleanActedAt,
        externalBillingConnected: decision.externalBillingConnected,
        settlementHonestyMode,
      },
    }
  }

  // RESUME_WITHIN_CAP：若仍超 1.5x 未确认或超出已核定上限，必须强拦截返回 REQUIRES_SECONDARY_CONFIRM，禁止绕过弹窗
  if (job.requiresSecondaryConfirm || (job.exceeds150Threshold && job.estimatedCostCents > job.effectiveCapCents)) {
    return { ok: false, reason: 'REQUIRES_SECONDARY_CONFIRM' }
  }

  const resultingStatus: CostCapJobStatus = job.approvedOverrideCapCents !== null ? 'RESUMED_AT_NEW_CAP' : 'RUNNING_WITHIN_CAP'
  const nextFrozen = decision.externalBillingConnected ? job.estimatedCostCents : 0n
  const updatedJob: NormalizedCostCapJob = {
    ...job,
    frozenHoldCents: nextFrozen,
    status: resultingStatus,
    updatedAt: cleanActedAt,
  }
  const receiptRef = decision.receiptRef?.trim()
    ? redactRawUuids(decision.receiptRef.trim(), 'RCP')
    : buildDeterministicCostCapReceiptRef(job.shortRef, 'RESUME_WITHIN_CAP', job.effectiveCapCents)

  return {
    ok: true,
    job: updatedJob,
    receipt: {
      receiptRef,
      jobShortRef: job.shortRef,
      jobTitle: job.title,
      action: 'RESUME_WITHIN_CAP',
      resultingStatus,
      originalBudgetCents: job.originalBudgetCents,
      cap150Cents: job.cap150Cents,
      effectiveCapCents: job.effectiveCapCents,
      estimatedCostCents: job.estimatedCostCents,
      frozenHoldCents: nextFrozen,
      actedAt: cleanActedAt,
      externalBillingConnected: decision.externalBillingConnected,
      settlementHonestyMode,
    },
  }
}
