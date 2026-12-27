// 钱包未用余额原路退回、已结算单笔消耗账单争议与任务超额预算授权纯领域模型（RSC 服务端与客户端同构复用，零客户端指令）。
// 全程采用 BigInt 最小货币单位精确运算，待到账与冻结额严禁计入可退余额，并全局拦截 36 位原始 UUID 泄漏。

import { currencyExponent, isWalletCurrency, type WalletCurrency } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type RefundDisputeMessages = typeof zhMessages

export const MAX_REFUND_MINOR_UNITS = 10_000_000_000n // 最小货币单位安全上限

export const REFUND_REASON_CODES = ['UNUSED_PROJECT_BALANCE', 'WORKSPACE_DOWNSIZE', 'DUPLICATE_TOPUP', 'OTHER_SETTLEMENT'] as const
export type RefundReasonCode = (typeof REFUND_REASON_CODES)[number]

export const DISPUTE_REASON_CATEGORIES = ['DUPLICATE_CHARGE', 'FAILED_JOB_BILLED', 'USAGE_QUANTITY_MISMATCH', 'UNEXPECTED_AUTO_RUN'] as const
export type DisputeReasonCategory = (typeof DISPUTE_REASON_CATEGORIES)[number]

export type UsageChargeStatus = 'SETTLED' | 'PENDING_HOLD' | 'DISPUTED' | 'DECLINED' | 'REFUNDED'
export type OverageHoldStatus = 'PENDING_AUTH' | 'AUTHORIZED' | 'REJECTED_ABORTED'
export type OverageDecisionAction = 'AUTHORIZE_OVERAGE' | 'REJECT_RELEASE_HOLD'
export type EntityRefPrefix = 'RFD' | 'DSP' | 'HLD' | 'CHG' | 'SRC' | 'RCP' | 'SCP' | 'REF'

export type RefundAmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type RefundAmountParseResult = { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: RefundAmountParseErrorCode }

export type RefundValidationErrorCode =
  | 'PSP_UNCONNECTED'
  | 'NO_REFUNDABLE_BALANCE'
  | 'ROUTE_REQUIRED'
  | 'AMOUNT_EMPTY'
  | 'AMOUNT_INVALID_FORMAT'
  | 'AMOUNT_NON_POSITIVE'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'AMOUNT_EXCEEDS_REFUNDABLE_CAP'
  | 'REASON_REQUIRED'

export type DisputeValidationErrorCode = 'CHARGE_NOT_DISPUTABLE' | 'CATEGORY_REQUIRED' | 'DETAIL_TOO_SHORT' | 'DETAIL_TOO_LONG'

export type OverageValidationErrorCode = 'RISK_NOT_ACCEPTED' | 'CAP_EMPTY' | 'CAP_INVALID_FORMAT' | 'CAP_BELOW_REQUESTED' | 'CAP_OUT_OF_RANGE'

export interface WalletBalanceSnapshotInput {
  readonly settledBalanceMinor: bigint | number | string
  readonly pendingArrivalMinor?: bigint | number | string
  readonly frozenHoldMinor?: bigint | number | string
  readonly nonRefundableGrantMinor?: bigint | number | string
  readonly availableMinor?: bigint | number | string
  readonly refundableMinor?: bigint | number | string
  readonly sandboxMinor?: bigint | number | string
  readonly currency?: WalletCurrency
}

export interface ComputedWalletBalanceBreakdown {
  readonly currency: WalletCurrency
  readonly settledBalanceMinor: bigint
  readonly pendingArrivalMinor: bigint
  readonly frozenHoldMinor: bigint
  readonly nonRefundableGrantMinor: bigint
  readonly availableMinor: bigint
  readonly refundableMinor: bigint
  readonly authoritativeRefundable: boolean
}

export interface RefundSourceRouteInput {
  readonly id: string
  readonly channelLabel: string
  readonly maskedAccount: string
  readonly maxRouteRefundableMinor?: bigint | number | string
}

export interface NormalizedRefundSourceRoute {
  readonly shortRef: string
  readonly channelLabel: string
  readonly maskedAccount: string
  readonly maxRouteRefundableMinor: bigint | null
}

export interface UsageChargeItemInput {
  readonly id: string
  readonly title: string
  readonly moduleLabel?: string
  readonly settledAt: string
  readonly amountMinor: bigint | number | string
  readonly currency?: WalletCurrency
  readonly status?: UsageChargeStatus
  readonly staffReply?: string
  /** false when the signed-in member may not file a dispute */
  readonly canDispute?: boolean
}

export interface NormalizedUsageChargeItem {
  readonly shortRef: string
  readonly title: string
  readonly moduleLabel: string
  readonly settledAt: string
  readonly amountMinor: bigint
  readonly currency: WalletCurrency
  readonly status: UsageChargeStatus
  readonly canDispute: boolean
  readonly staffReply?: string
}

export interface OverageHoldItemInput {
  readonly id: string
  readonly taskTitle: string
  readonly scopeLabel?: string
  readonly approvedBudgetMinor: bigint | number | string
  readonly requestedTotalMinor: bigint | number | string
  readonly frozenHoldMinor?: bigint | number | string
  readonly authorizedCeilingMinor?: bigint | number | string | null
  readonly status?: OverageHoldStatus
  readonly updatedAt?: string
  readonly currency?: WalletCurrency
}

export interface NormalizedOverageHoldItem {
  readonly shortRef: string
  readonly taskTitle: string
  readonly scopeLabel: string
  readonly approvedBudgetMinor: bigint
  readonly requestedTotalMinor: bigint
  readonly overageDeltaMinor: bigint
  readonly frozenHoldMinor: bigint
  readonly authorizedCeilingMinor: bigint | null
  readonly status: OverageHoldStatus
  readonly updatedAt: string
  readonly currency: WalletCurrency
}

export interface WalletRefundDisputeSnapshotInput {
  readonly pspConnected?: boolean
  readonly ledgerConnected?: boolean
  readonly balance?: WalletBalanceSnapshotInput | null
  readonly sourceRoutes?: readonly RefundSourceRouteInput[]
  readonly usageCharges?: readonly UsageChargeItemInput[]
  readonly overageHolds?: readonly OverageHoldItemInput[]
}

export interface NormalizedWalletRefundDisputeSnapshot {
  readonly pspConnected: boolean
  readonly ledgerConnected: boolean
  readonly balance: ComputedWalletBalanceBreakdown | null
  readonly sourceRoutes: readonly NormalizedRefundSourceRoute[]
  readonly usageCharges: readonly NormalizedUsageChargeItem[]
  readonly overageHolds: readonly NormalizedOverageHoldItem[]
}

export interface RefundSubmittedReceipt {
  readonly refundRef: string
  readonly sourceRouteLabel: string
  readonly amountMinor: bigint
  readonly currency: WalletCurrency
  readonly submittedAt: string
}

export interface DisputeSubmittedReceipt {
  readonly disputeRef: string
  readonly chargeShortRef: string
  readonly category: DisputeReasonCategory
  readonly submittedAt: string
}

export interface OverageDecisionReceipt {
  readonly receiptRef: string
  readonly holdShortRef: string
  readonly action: OverageDecisionAction
  readonly resultingStatus: OverageHoldStatus
  readonly authorizedCapMinor: bigint
  readonly frozenHoldMinor: bigint
  readonly currency: WalletCurrency
  readonly actedAt: string
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INTEGER_RE = /^-?\d+$/
const UNSIGNED_MAJOR_RE = /^(?:0|[1-9]\d{0,11})(?:\.(\d+))?$/

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function pow10BigInt(exp: number): bigint {
  let out = 1n
  for (let i = 0; i < exp; i += 1) {
    out *= 10n
  }
  return out
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix: string = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortEntityRef(rawId: string, prefix: EntityRefPrefix = 'REF'): string {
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

export function normalizeWalletCurrency(raw?: string): WalletCurrency {
  const upper = (raw ?? '').trim().toUpperCase()
  return isWalletCurrency(upper) ? upper : 'CNY'
}

function toSignedMinorBigInt(raw: bigint | number | string | null | undefined): bigint {
  if (raw === null || raw === undefined) return 0n
  if (typeof raw === 'bigint') return raw
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0n
    return BigInt(Math.trunc(raw))
  }
  const trimmed = raw.trim()
  if (!SIGNED_INTEGER_RE.test(trimmed)) return 0n
  return BigInt(trimmed)
}

export function toMinorUnitsBigInt(raw: bigint | number | string | null | undefined): bigint {
  const signed = toSignedMinorBigInt(raw)
  return signed < 0n ? 0n : signed
}

export function parseMajorToMinorBigInt(raw: string, currency: WalletCurrency = 'CNY'): RefundAmountParseResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  const matched = UNSIGNED_MAJOR_RE.exec(trimmed)
  if (!matched) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const exp = currencyExponent(currency)
  const fracPart = matched[1] ?? ''
  if (exp === 0 && fracPart.length > 0) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  if (fracPart.length > exp) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const [wholePart = '0'] = trimmed.split('.')
  const scale = pow10BigInt(exp)
  const minor = BigInt(wholePart) * scale + (exp > 0 ? BigInt(fracPart.padEnd(exp, '0')) : 0n)
  if (minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (minor > MAX_REFUND_MINOR_UNITS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, minor }
}

const zhIntFormatter = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

const enIntFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

export function formatMinorAmount(minor: bigint | number, locale: EnabledAdminLocale = 'zh-CN', currency: WalletCurrency = 'CNY'): string {
  const signed = toSignedMinorBigInt(minor)
  const negative = signed < 0n
  const abs = negative ? -signed : signed
  const exp = currencyExponent(currency)
  const scale = pow10BigInt(exp)
  const whole = abs / scale
  const rem = abs % scale
  const grouped = (locale === 'en' ? enIntFormatter : zhIntFormatter).format(whole)
  const signPrefix = negative ? '-' : ''
  const currencyPrefix = currency === 'CNY' && locale !== 'en' ? '¥ ' : `${currency} `
  if (exp === 0) {
    return `${currencyPrefix}${signPrefix}${grouped}`
  }
  return `${currencyPrefix}${signPrefix}${grouped}.${String(rem).padStart(exp, '0')}`
}

export function formatMinorToPlainMajor(minor: bigint | number, currency: WalletCurrency = 'CNY'): string {
  const safe = toMinorUnitsBigInt(minor)
  const exp = currencyExponent(currency)
  if (exp === 0) {
    return String(safe)
  }
  const scale = pow10BigInt(exp)
  const whole = safe / scale
  const rem = safe % scale
  return `${String(whole)}.${String(rem).padStart(exp, '0')}`
}

/**
 * 精确计算可用余额与可原路退回上限：
 * - 待到账金额（pendingArrivalMinor）严禁计入可用余额与可退余额；
 * - 任务与争议冻结额（frozenHoldMinor）严禁计入可用余额与可退余额；
 * - 不可退赠送/体验金（nonRefundableGrantMinor）严禁计入可退余额。
 */
export function computeWalletBalanceBreakdown(input: WalletBalanceSnapshotInput): ComputedWalletBalanceBreakdown {
  const currency = normalizeWalletCurrency(input.currency)
  const settledBalanceMinor = toMinorUnitsBigInt(input.settledBalanceMinor)
  const pendingArrivalMinor = toMinorUnitsBigInt(input.pendingArrivalMinor)
  const frozenHoldMinor = toMinorUnitsBigInt(input.frozenHoldMinor)
  const nonRefundableGrantMinor = toMinorUnitsBigInt(input.nonRefundableGrantMinor)
  const sandboxMinor = toMinorUnitsBigInt(input.sandboxMinor)

  const derivedAvailable = settledBalanceMinor > frozenHoldMinor ? settledBalanceMinor - frozenHoldMinor : 0n
  const availableMinor =
    input.availableMinor !== undefined
      ? toMinorUnitsBigInt(input.availableMinor) < derivedAvailable
        ? toMinorUnitsBigInt(input.availableMinor)
        : derivedAvailable
      : derivedAvailable
  const paidAvailable = availableMinor > sandboxMinor ? availableMinor - sandboxMinor : 0n

  let refundableMinor: bigint
  const authoritativeRefundable = input.refundableMinor !== undefined
  if (input.refundableMinor !== undefined) {
    const serverRefundable = toMinorUnitsBigInt(input.refundableMinor)
    refundableMinor = serverRefundable < paidAvailable ? serverRefundable : paidAvailable
  } else {
    refundableMinor = paidAvailable > nonRefundableGrantMinor ? paidAvailable - nonRefundableGrantMinor : 0n
  }

  return {
    currency,
    settledBalanceMinor,
    pendingArrivalMinor,
    frozenHoldMinor,
    nonRefundableGrantMinor,
    availableMinor,
    refundableMinor,
    authoritativeRefundable,
  }
}

export function normalizeRefundSourceRoute(input: RefundSourceRouteInput): NormalizedRefundSourceRoute {
  const shortRef = toShortEntityRef(input.id, 'SRC')
  const channelLabel = redactRawUuids(input.channelLabel.trim() || 'Payment Channel', 'SRC')
  const maskedAccount = redactRawUuids(input.maskedAccount.trim() || '****', 'ACC')
  const rawMax = input.maxRouteRefundableMinor !== undefined ? toMinorUnitsBigInt(input.maxRouteRefundableMinor) : null
  const maxRouteRefundableMinor = rawMax !== null && rawMax > 0n ? rawMax : null

  return {
    shortRef,
    channelLabel,
    maskedAccount,
    maxRouteRefundableMinor,
  }
}

export function computeEffectiveRouteRefundCap(refundableMinor: bigint, route: NormalizedRefundSourceRoute | null | undefined): bigint {
  if (!route || route.maxRouteRefundableMinor === null) {
    return refundableMinor
  }
  return route.maxRouteRefundableMinor < refundableMinor ? route.maxRouteRefundableMinor : refundableMinor
}

export function isRefundReasonCode(raw: string): raw is RefundReasonCode {
  return (REFUND_REASON_CODES as readonly string[]).includes(raw)
}

export function isDisputeReasonCategory(raw: string): raw is DisputeReasonCategory {
  return (DISPUTE_REASON_CATEGORIES as readonly string[]).includes(raw)
}

export function normalizeUsageChargeItem(input: UsageChargeItemInput, fallbackCurrency: WalletCurrency = 'CNY'): NormalizedUsageChargeItem {
  const shortRef = toShortEntityRef(input.id, 'CHG')
  const title = redactRawUuids(input.title.trim(), 'REF')
  const moduleLabel = redactRawUuids((input.moduleLabel ?? '').trim(), 'MOD')
  const settledAt = redactRawUuids(input.settledAt.trim() || '2026-12-16 08:00 UTC', 'TIM')
  const amountMinor = toMinorUnitsBigInt(input.amountMinor)
  const currency = normalizeWalletCurrency(input.currency ?? fallbackCurrency)
  const status: UsageChargeStatus =
    input.status === 'PENDING_HOLD' || input.status === 'DISPUTED' || input.status === 'DECLINED' || input.status === 'REFUNDED' ? input.status : 'SETTLED'

  return {
    shortRef,
    title,
    moduleLabel,
    settledAt,
    amountMinor,
    currency,
    status,
    canDispute: status === 'SETTLED' && input.canDispute !== false,
    staffReply: input.staffReply,
  }
}

export function normalizeOverageHoldItem(input: OverageHoldItemInput, fallbackCurrency: WalletCurrency = 'CNY'): NormalizedOverageHoldItem {
  const shortRef = toShortEntityRef(input.id, 'HLD')
  const taskTitle = redactRawUuids(input.taskTitle.trim(), 'REF')
  const scopeLabel = redactRawUuids((input.scopeLabel ?? '').trim(), 'SCP')
  const approvedBudgetMinor = toMinorUnitsBigInt(input.approvedBudgetMinor)
  const requestedTotalMinor = toMinorUnitsBigInt(input.requestedTotalMinor)
  const overageDeltaMinor = requestedTotalMinor > approvedBudgetMinor ? requestedTotalMinor - approvedBudgetMinor : 0n
  const status: OverageHoldStatus = input.status === 'AUTHORIZED' || input.status === 'REJECTED_ABORTED' ? input.status : 'PENDING_AUTH'
  const rawFrozen = input.frozenHoldMinor !== undefined ? toMinorUnitsBigInt(input.frozenHoldMinor) : approvedBudgetMinor
  const frozenHoldMinor = status === 'REJECTED_ABORTED' ? 0n : rawFrozen
  const rawCeiling = input.authorizedCeilingMinor !== null && input.authorizedCeilingMinor !== undefined ? toMinorUnitsBigInt(input.authorizedCeilingMinor) : 0n
  const authorizedCeilingMinor = rawCeiling > 0n ? rawCeiling : null
  const updatedAt = redactRawUuids((input.updatedAt ?? '2026-12-16 08:20 UTC').trim(), 'TIM')
  const currency = normalizeWalletCurrency(input.currency ?? fallbackCurrency)

  return {
    shortRef,
    taskTitle,
    scopeLabel,
    approvedBudgetMinor,
    requestedTotalMinor,
    overageDeltaMinor,
    frozenHoldMinor,
    authorizedCeilingMinor,
    status,
    updatedAt,
    currency,
  }
}

export function validateRefundRequestInput(params: {
  readonly pspConnected: boolean
  readonly amountMajor: string
  readonly currency?: WalletCurrency
  readonly refundableMinor: bigint
  readonly selectedRoute: NormalizedRefundSourceRoute | null
  readonly reasonCode: string
  readonly note?: string
}):
  | {
      readonly ok: true
      readonly amountMinor: bigint
      readonly effectiveCapMinor: bigint
      readonly sourceRouteRef: string
      readonly reasonCode: RefundReasonCode
      readonly cleanNote: string
    }
  | { readonly ok: false; readonly errors: Partial<Record<'psp' | 'route' | 'amount' | 'reason', RefundValidationErrorCode>> } {
  const errors: Partial<Record<'psp' | 'route' | 'amount' | 'reason', RefundValidationErrorCode>> = {}

  if (!params.pspConnected) {
    errors.psp = 'PSP_UNCONNECTED'
  }
  if (params.refundableMinor <= 0n) {
    errors.amount = 'NO_REFUNDABLE_BALANCE'
  }
  if (!params.selectedRoute) {
    errors.route = 'ROUTE_REQUIRED'
  }
  if (!isRefundReasonCode(params.reasonCode)) {
    errors.reason = 'REASON_REQUIRED'
  }

  const currency = normalizeWalletCurrency(params.currency)
  const effectiveCapMinor = computeEffectiveRouteRefundCap(params.refundableMinor, params.selectedRoute)
  const parsed = parseMajorToMinorBigInt(params.amountMajor, currency)

  if (!errors.amount) {
    if (!parsed.ok) {
      if (parsed.code === 'EMPTY') errors.amount = 'AMOUNT_EMPTY'
      else if (parsed.code === 'NON_POSITIVE') errors.amount = 'AMOUNT_NON_POSITIVE'
      else if (parsed.code === 'OUT_OF_RANGE') errors.amount = 'AMOUNT_OUT_OF_RANGE'
      else errors.amount = 'AMOUNT_INVALID_FORMAT'
    } else if (parsed.minor > effectiveCapMinor) {
      errors.amount = 'AMOUNT_EXCEEDS_REFUNDABLE_CAP'
    }
  }

  if (Object.keys(errors).length > 0 || !parsed.ok || !params.selectedRoute || !isRefundReasonCode(params.reasonCode)) {
    return { ok: false, errors }
  }

  const cleanNote = redactRawUuids((params.note ?? '').trim(), 'REF').slice(0, 300)
  return {
    ok: true,
    amountMinor: parsed.minor,
    effectiveCapMinor,
    sourceRouteRef: params.selectedRoute.shortRef,
    reasonCode: params.reasonCode,
    cleanNote,
  }
}

export function validateDisputeRequestInput(params: {
  readonly targetCharge: NormalizedUsageChargeItem | null
  readonly category: string
  readonly detail: string
}):
  | { readonly ok: true; readonly chargeShortRef: string; readonly category: DisputeReasonCategory; readonly cleanDetail: string }
  | { readonly ok: false; readonly errors: Partial<Record<'charge' | 'category' | 'detail', DisputeValidationErrorCode>> } {
  const errors: Partial<Record<'charge' | 'category' | 'detail', DisputeValidationErrorCode>> = {}

  if (!params.targetCharge?.canDispute || params.targetCharge.status !== 'SETTLED') {
    errors.charge = 'CHARGE_NOT_DISPUTABLE'
  }
  if (!isDisputeReasonCategory(params.category)) {
    errors.category = 'CATEGORY_REQUIRED'
  }

  const cleanDetail = redactRawUuids(params.detail.trim(), 'REF')
  if (cleanDetail.length < 8) {
    errors.detail = 'DETAIL_TOO_SHORT'
  } else if (cleanDetail.length > 1000) {
    errors.detail = 'DETAIL_TOO_LONG'
  }

  if (Object.keys(errors).length > 0 || !params.targetCharge || !isDisputeReasonCategory(params.category)) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    chargeShortRef: params.targetCharge.shortRef,
    category: params.category,
    cleanDetail,
  }
}

export function validateOverageAuthInput(params: {
  readonly riskAccepted: boolean
  readonly authorizedCapMajor: string
  readonly requestedTotalMinor: bigint
  readonly currency?: WalletCurrency
}):
  | { readonly ok: true; readonly authorizedCapMinor: bigint }
  | { readonly ok: false; readonly errors: Partial<Record<'riskAccepted' | 'authorizedCapMajor', OverageValidationErrorCode>> } {
  const errors: Partial<Record<'riskAccepted' | 'authorizedCapMajor', OverageValidationErrorCode>> = {}

  if (!params.riskAccepted) {
    errors.riskAccepted = 'RISK_NOT_ACCEPTED'
  }

  const currency = normalizeWalletCurrency(params.currency)
  const parsed = parseMajorToMinorBigInt(params.authorizedCapMajor, currency)
  if (!parsed.ok) {
    if (parsed.code === 'EMPTY') errors.authorizedCapMajor = 'CAP_EMPTY'
    else if (parsed.code === 'OUT_OF_RANGE') errors.authorizedCapMajor = 'CAP_OUT_OF_RANGE'
    else errors.authorizedCapMajor = 'CAP_INVALID_FORMAT'
  } else if (parsed.minor < params.requestedTotalMinor) {
    errors.authorizedCapMajor = 'CAP_BELOW_REQUESTED'
  }

  if (Object.keys(errors).length > 0 || !parsed.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    authorizedCapMinor: parsed.minor,
  }
}

export function applyApprovedRefundToBalance(balance: ComputedWalletBalanceBreakdown, refundedMinor: bigint): ComputedWalletBalanceBreakdown {
  const safeRefund = refundedMinor > 0n ? refundedMinor : 0n
  const nextSettled = balance.settledBalanceMinor > safeRefund ? balance.settledBalanceMinor - safeRefund : 0n
  const nextRefundable = balance.refundableMinor > safeRefund ? balance.refundableMinor - safeRefund : 0n
  return computeWalletBalanceBreakdown({
    settledBalanceMinor: nextSettled,
    pendingArrivalMinor: balance.pendingArrivalMinor,
    frozenHoldMinor: balance.frozenHoldMinor,
    nonRefundableGrantMinor: balance.nonRefundableGrantMinor,
    ...(balance.authoritativeRefundable ? { refundableMinor: nextRefundable } : {}),
    currency: balance.currency,
  })
}

export function applyOverageDecisionToState(params: {
  readonly hold: NormalizedOverageHoldItem
  readonly balance: ComputedWalletBalanceBreakdown | null
  readonly action: OverageDecisionAction
  readonly authorizedCapMinor?: bigint
  readonly actedAt: string
  readonly receiptRef?: string
  readonly pspConnected: boolean
}): {
  readonly ok: true
  readonly hold: NormalizedOverageHoldItem
  readonly balance: ComputedWalletBalanceBreakdown | null
  readonly receipt: OverageDecisionReceipt
} {
  const cleanActedAt = redactRawUuids(params.actedAt.trim() || '2026-12-16T10:30:00Z', 'TIM')
  const prevHoldFrozen = params.hold.frozenHoldMinor

  if (params.action === 'REJECT_RELEASE_HOLD') {
    const updatedHold: NormalizedOverageHoldItem = {
      ...params.hold,
      frozenHoldMinor: 0n,
      status: 'REJECTED_ABORTED',
      updatedAt: cleanActedAt,
    }
    const releasedDelta = params.balance ? (params.balance.frozenHoldMinor > prevHoldFrozen ? prevHoldFrozen : params.balance.frozenHoldMinor) : 0n
    const nextBalance = params.balance
      ? computeWalletBalanceBreakdown({
          settledBalanceMinor: params.balance.settledBalanceMinor,
          pendingArrivalMinor: params.balance.pendingArrivalMinor,
          frozenHoldMinor: params.balance.frozenHoldMinor > prevHoldFrozen ? params.balance.frozenHoldMinor - prevHoldFrozen : 0n,
          nonRefundableGrantMinor: params.balance.nonRefundableGrantMinor,
          ...(params.balance.authoritativeRefundable ? { refundableMinor: params.balance.refundableMinor + releasedDelta } : {}),
          currency: params.balance.currency,
        })
      : null
    const receiptRef = params.receiptRef?.trim()
      ? toShortEntityRef(params.receiptRef, 'RCP')
      : `RCP-HLD-${fnv1aShortCode(`${params.hold.shortRef}:REJECT:${cleanActedAt}`)}`

    return {
      ok: true,
      hold: updatedHold,
      balance: nextBalance,
      receipt: {
        receiptRef,
        holdShortRef: params.hold.shortRef,
        action: 'REJECT_RELEASE_HOLD',
        resultingStatus: 'REJECTED_ABORTED',
        authorizedCapMinor: params.hold.approvedBudgetMinor,
        frozenHoldMinor: 0n,
        currency: params.hold.currency,
        actedAt: cleanActedAt,
      },
    }
  }

  const nextCap =
    params.authorizedCapMinor && params.authorizedCapMinor >= params.hold.requestedTotalMinor ? params.authorizedCapMinor : params.hold.requestedTotalMinor
  const nextHoldFrozen = params.pspConnected ? params.hold.requestedTotalMinor : 0n
  const updatedHold: NormalizedOverageHoldItem = {
    ...params.hold,
    authorizedCeilingMinor: nextCap,
    frozenHoldMinor: nextHoldFrozen,
    status: 'AUTHORIZED',
    updatedAt: cleanActedAt,
  }

  let nextBalance: ComputedWalletBalanceBreakdown | null = null
  if (params.balance) {
    const baseWithoutPrev = params.balance.frozenHoldMinor > prevHoldFrozen ? params.balance.frozenHoldMinor - prevHoldFrozen : 0n
    nextBalance = computeWalletBalanceBreakdown({
      settledBalanceMinor: params.balance.settledBalanceMinor,
      pendingArrivalMinor: params.balance.pendingArrivalMinor,
      frozenHoldMinor: baseWithoutPrev + nextHoldFrozen,
      nonRefundableGrantMinor: params.balance.nonRefundableGrantMinor,
      ...(params.balance.authoritativeRefundable ? { refundableMinor: params.balance.refundableMinor } : {}),
      currency: params.balance.currency,
    })
  }

  const receiptRef = params.receiptRef?.trim()
    ? toShortEntityRef(params.receiptRef, 'RCP')
    : `RCP-HLD-${fnv1aShortCode(`${params.hold.shortRef}:AUTH:${String(nextCap)}`)}`

  return {
    ok: true,
    hold: updatedHold,
    balance: nextBalance,
    receipt: {
      receiptRef,
      holdShortRef: params.hold.shortRef,
      action: 'AUTHORIZE_OVERAGE',
      resultingStatus: 'AUTHORIZED',
      authorizedCapMinor: nextCap,
      frozenHoldMinor: nextHoldFrozen,
      currency: params.hold.currency,
      actedAt: cleanActedAt,
    },
  }
}

export function createUnconnectedWalletSnapshot(): NormalizedWalletRefundDisputeSnapshot {
  return {
    pspConnected: false,
    ledgerConnected: false,
    balance: null,
    sourceRoutes: [],
    usageCharges: [],
    overageHolds: [],
  }
}

export function normalizeWalletRefundDisputeSnapshot(input?: WalletRefundDisputeSnapshotInput): NormalizedWalletRefundDisputeSnapshot {
  if (!input) {
    return createUnconnectedWalletSnapshot()
  }
  const pspConnected = Boolean(input.pspConnected)
  const ledgerConnected = Boolean(input.ledgerConnected ?? input.balance !== undefined)
  const balance = ledgerConnected && input.balance ? computeWalletBalanceBreakdown(input.balance) : null
  const fallbackCurrency = balance?.currency ?? 'CNY'

  return {
    pspConnected,
    ledgerConnected,
    balance,
    sourceRoutes: (input.sourceRoutes ?? []).map((item) => normalizeRefundSourceRoute(item)),
    usageCharges: (input.usageCharges ?? []).map((item) => normalizeUsageChargeItem(item, fallbackCurrency)),
    overageHolds: (input.overageHolds ?? []).map((item) => normalizeOverageHoldItem(item, fallbackCurrency)),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseRefundDisputeApiResponse(raw: unknown): NormalizedWalletRefundDisputeSnapshot | null {
  if (!isRecord(raw)) return null
  const pspConnected = raw.pspConnected === true
  const rawBalance = isRecord(raw.balance) ? raw.balance : null
  const ledgerConnected = raw.ledgerConnected === true || rawBalance !== null

  let balanceInput: WalletBalanceSnapshotInput | null = null
  if (rawBalance) {
    const settledRaw = rawBalance.settledBalanceMinor
    if (typeof settledRaw === 'string' || typeof settledRaw === 'number' || typeof settledRaw === 'bigint') {
      balanceInput = {
        settledBalanceMinor: settledRaw,
        pendingArrivalMinor:
          typeof rawBalance.pendingArrivalMinor === 'string' ||
          typeof rawBalance.pendingArrivalMinor === 'number' ||
          typeof rawBalance.pendingArrivalMinor === 'bigint'
            ? rawBalance.pendingArrivalMinor
            : 0n,
        frozenHoldMinor:
          typeof rawBalance.frozenHoldMinor === 'string' || typeof rawBalance.frozenHoldMinor === 'number' || typeof rawBalance.frozenHoldMinor === 'bigint'
            ? rawBalance.frozenHoldMinor
            : 0n,
        nonRefundableGrantMinor:
          typeof rawBalance.nonRefundableGrantMinor === 'string' ||
          typeof rawBalance.nonRefundableGrantMinor === 'number' ||
          typeof rawBalance.nonRefundableGrantMinor === 'bigint'
            ? rawBalance.nonRefundableGrantMinor
            : 0n,
        ...(typeof rawBalance.availableMinor === 'string' || typeof rawBalance.availableMinor === 'number' || typeof rawBalance.availableMinor === 'bigint'
          ? { availableMinor: rawBalance.availableMinor }
          : {}),
        ...(typeof rawBalance.refundableMinor === 'string' || typeof rawBalance.refundableMinor === 'number' || typeof rawBalance.refundableMinor === 'bigint'
          ? { refundableMinor: rawBalance.refundableMinor }
          : {}),
        ...(typeof rawBalance.sandboxMinor === 'string' || typeof rawBalance.sandboxMinor === 'number' || typeof rawBalance.sandboxMinor === 'bigint'
          ? { sandboxMinor: rawBalance.sandboxMinor }
          : {}),
        currency: typeof rawBalance.currency === 'string' ? normalizeWalletCurrency(rawBalance.currency) : 'CNY',
      }
    }
  }

  const sourceRoutes: RefundSourceRouteInput[] = Array.isArray(raw.sourceRoutes)
    ? raw.sourceRoutes.filter(isRecord).map((r, idx) => ({
        id: typeof r.id === 'string' ? r.id : `src-${String(idx + 1)}`,
        channelLabel: typeof r.channelLabel === 'string' ? r.channelLabel : 'Payment Channel',
        maskedAccount: typeof r.maskedAccount === 'string' ? r.maskedAccount : '****',
        maxRouteRefundableMinor:
          typeof r.maxRouteRefundableMinor === 'string' || typeof r.maxRouteRefundableMinor === 'number' || typeof r.maxRouteRefundableMinor === 'bigint'
            ? r.maxRouteRefundableMinor
            : undefined,
      }))
    : []

  const usageCharges: UsageChargeItemInput[] = Array.isArray(raw.usageCharges)
    ? raw.usageCharges.filter(isRecord).map((c, idx) => ({
        id: typeof c.id === 'string' ? c.id : `chg-${String(idx + 1)}`,
        title: typeof c.title === 'string' ? c.title : 'Usage Charge',
        moduleLabel: typeof c.moduleLabel === 'string' ? c.moduleLabel : undefined,
        settledAt: typeof c.settledAt === 'string' ? c.settledAt : '2026-12-16 08:00 UTC',
        amountMinor: typeof c.amountMinor === 'string' || typeof c.amountMinor === 'number' || typeof c.amountMinor === 'bigint' ? c.amountMinor : 0n,
        currency: typeof c.currency === 'string' ? normalizeWalletCurrency(c.currency) : undefined,
        status: c.status === 'PENDING_HOLD' || c.status === 'DISPUTED' || c.status === 'DECLINED' || c.status === 'REFUNDED' ? c.status : 'SETTLED',
        staffReply: typeof c.staffReply === 'string' ? c.staffReply : undefined,
        canDispute: c.canDispute === false ? false : undefined,
      }))
    : []

  const overageHolds: OverageHoldItemInput[] = Array.isArray(raw.overageHolds)
    ? raw.overageHolds.filter(isRecord).map((o, idx) => ({
        id: typeof o.id === 'string' ? o.id : `hld-${String(idx + 1)}`,
        taskTitle: typeof o.taskTitle === 'string' ? o.taskTitle : 'Metered Task',
        scopeLabel: typeof o.scopeLabel === 'string' ? o.scopeLabel : undefined,
        approvedBudgetMinor:
          typeof o.approvedBudgetMinor === 'string' || typeof o.approvedBudgetMinor === 'number' || typeof o.approvedBudgetMinor === 'bigint'
            ? o.approvedBudgetMinor
            : 0n,
        requestedTotalMinor:
          typeof o.requestedTotalMinor === 'string' || typeof o.requestedTotalMinor === 'number' || typeof o.requestedTotalMinor === 'bigint'
            ? o.requestedTotalMinor
            : 0n,
        frozenHoldMinor:
          typeof o.frozenHoldMinor === 'string' || typeof o.frozenHoldMinor === 'number' || typeof o.frozenHoldMinor === 'bigint'
            ? o.frozenHoldMinor
            : undefined,
        authorizedCeilingMinor:
          typeof o.authorizedCeilingMinor === 'string' || typeof o.authorizedCeilingMinor === 'number' || typeof o.authorizedCeilingMinor === 'bigint'
            ? o.authorizedCeilingMinor
            : null,
        status: o.status === 'AUTHORIZED' || o.status === 'REJECTED_ABORTED' ? o.status : 'PENDING_AUTH',
        updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : undefined,
        currency: typeof o.currency === 'string' ? normalizeWalletCurrency(o.currency) : undefined,
      }))
    : []

  return normalizeWalletRefundDisputeSnapshot({
    pspConnected,
    ledgerConnected,
    balance: balanceInput,
    sourceRoutes,
    usageCharges,
    overageHolds,
  })
}
