// 钱包月度预算、零余额提醒、自动充值阈值、税务开票抬头与版本化按量价目表纯领域模型（服务端与客户端同构复用）。
// 全程采用 BigInt 最小货币单位与百万分之一货币单位（micros）无损运算，对齐 @platform/core money.ts 币种精度语义，
// 严格分离支付服务商暂时不可用（providerUnavailable）、支付机构未接入（pspConnected=false）与策略已停用（enabled=false），
// 拒绝在空 2xx 响应时伪造回执编号或固定时间戳，并全局脱敏 36 位原始 UUID。

import { currencyExponent, isWalletCurrency, type WalletCurrency } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type WalletBudgetInvoiceMessages = typeof zhMessages

export const MAX_WALLET_MINOR_UNITS = 10_000_000_000n
export const MIN_WARNING_RATIO_PCT = 10
export const MAX_WARNING_RATIO_PCT = 100
export const MIN_PRICE_INCREASE_NOTICE_DAYS = 30
const MICROS_SCALE = 1_000_000n

export const WALLET_ACTOR_ROLES = ['owner', 'admin', 'finance', 'editor', 'viewer'] as const
export type WalletActorRole = (typeof WALLET_ACTOR_ROLES)[number]

export type EntityRefPrefix = 'BDG' | 'ATP' | 'INV' | 'RAT' | 'MSG' | 'SCP' | 'REF' | 'VER'
export type RateVersionStatus = 'active' | 'upcoming' | 'past'
export type RateItemCategory = 'model' | 'third_party'
export type RateChangeKind = 'unchanged' | 'increase_30d_notice' | 'decrease_immediate'
export type WalletAlertLevel = 'none' | 'zero_balance' | 'low_balance' | 'budget_reached' | 'budget_warning'

export type AmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NEGATIVE' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type AmountParseResult = { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: AmountParseErrorCode }

export type BudgetInvoiceValidationErrorCode = keyof WalletBudgetInvoiceMessages['dialog']['errors']

export interface WalletBudgetConfigInput {
  readonly version?: number | string
  readonly monthlyCapMinor?: bigint | number | string
  readonly warningRatioPct?: number
  readonly lowBalanceThresholdMinor?: bigint | number | string
  readonly hardStopOnCap?: boolean
  readonly zeroBalanceToastEnabled?: boolean
  readonly zeroBalanceInboxEnabled?: boolean
  readonly updatedAt?: string
}

export interface NormalizedWalletBudgetConfig {
  readonly version: string
  readonly monthlyCapMinor: bigint
  readonly warningRatioPct: number
  readonly lowBalanceThresholdMinor: bigint
  readonly hardStopOnCap: boolean
  readonly zeroBalanceToastEnabled: boolean
  readonly zeroBalanceInboxEnabled: boolean
  readonly updatedAt: string
}

export interface WalletAutoTopupConfigInput {
  readonly version?: number | string
  readonly enabled?: boolean
  readonly triggerBelowMinor?: bigint | number | string
  readonly rechargeAmountMinor?: bigint | number | string
  readonly monthlyAutoCapMinor?: bigint | number | string
  readonly monthAutoTopupUsedMinor?: bigint | number | string
  readonly updatedAt?: string
}

export interface NormalizedWalletAutoTopupConfig {
  readonly version: string
  readonly enabled: boolean
  readonly triggerBelowMinor: bigint
  readonly rechargeAmountMinor: bigint
  readonly monthlyAutoCapMinor: bigint
  readonly monthAutoTopupUsedMinor: bigint
  readonly updatedAt: string
}

export interface WalletInvoiceProfileInput {
  readonly version?: number | string
  readonly configured?: boolean
  readonly legalName?: string
  readonly taxId?: string
  readonly registeredAddress?: string
  readonly billingEmail?: string
  readonly updatedAt?: string
}

export interface NormalizedWalletInvoiceProfile {
  readonly version: string
  readonly configured: boolean
  readonly legalName: string
  readonly taxId: string
  readonly registeredAddress: string
  readonly billingEmail: string
  readonly updatedAt: string
}

export interface WalletRateLineItemInput {
  readonly id: string
  readonly category: RateItemCategory
  readonly titleZh: string
  readonly titleEn: string
  readonly unitLabelZh: string
  readonly unitLabelEn: string
  readonly unitPriceMicros: bigint | number | string
  readonly currency?: WalletCurrency
  readonly changeKind?: RateChangeKind
}

export interface NormalizedWalletRateLineItem {
  readonly shortRef: string
  readonly category: RateItemCategory
  readonly titleZh: string
  readonly titleEn: string
  readonly unitLabelZh: string
  readonly unitLabelEn: string
  readonly unitPriceMicros: bigint
  readonly currency: WalletCurrency
  readonly changeKind: RateChangeKind
}

export interface WalletRateScheduleVersionInput {
  readonly id: string
  readonly version: string
  readonly status: RateVersionStatus
  readonly effectiveFrom: string
  readonly announcedAt?: string
  readonly summaryZh?: string
  readonly summaryEn?: string
  readonly items: readonly WalletRateLineItemInput[]
}

export interface NormalizedWalletRateScheduleVersion {
  readonly shortRef: string
  readonly version: string
  readonly status: RateVersionStatus
  readonly effectiveFrom: string
  readonly announcedAt: string
  readonly noticeDays: number
  readonly meetsThirtyDayNotice: boolean
  readonly summaryZh: string
  readonly summaryEn: string
  readonly items: readonly NormalizedWalletRateLineItem[]
}

export interface WalletInAppAlertMessageInput {
  readonly id: string
  readonly kind: 'zero_balance' | 'low_balance' | 'budget_warning' | 'budget_reached'
  readonly createdAt: string
  readonly unread?: boolean
  /** True only when a notice row exists in the member's inbox */
  readonly inInbox?: boolean
}

export interface NormalizedWalletInAppAlertMessage {
  readonly shortRef: string
  readonly kind: 'zero_balance' | 'low_balance' | 'budget_warning' | 'budget_reached'
  readonly createdAt: string
  readonly unread: boolean
  /** True only when a notice row exists in the member's inbox */
  readonly inInbox?: boolean
}

export interface WalletBudgetInvoiceSummaryInput {
  readonly apiConnected?: boolean
  readonly pspConnected?: boolean
  readonly providerUnavailable?: boolean
  readonly version?: number | string
  readonly role?: WalletActorRole | string
  readonly currency?: WalletCurrency
  readonly availableBalanceMinor?: bigint | number | string
  readonly monthUsedMinor?: bigint | number | string
  /** micros, for display only, when the amount is finer than the minor unit */
  readonly availableBalanceMicros?: string
  readonly monthUsedMicros?: string
  readonly budget?: WalletBudgetConfigInput
  readonly autoTopup?: WalletAutoTopupConfigInput
  readonly invoiceProfile?: WalletInvoiceProfileInput
  readonly rateVersions?: readonly WalletRateScheduleVersionInput[]
  readonly inAppMessages?: readonly WalletInAppAlertMessageInput[]
}

export interface NormalizedWalletBudgetInvoiceSnapshot {
  readonly apiConnected: boolean
  readonly pspConnected: boolean
  readonly providerUnavailable: boolean
  readonly version: string
  readonly role: WalletActorRole
  readonly canManage: boolean
  readonly currency: WalletCurrency
  readonly availableBalanceMinor: bigint | null
  readonly monthUsedMinor: bigint | null
  readonly availableBalanceMicros?: string
  readonly monthUsedMicros?: string
  readonly budget: NormalizedWalletBudgetConfig
  readonly autoTopup: NormalizedWalletAutoTopupConfig
  readonly invoiceProfile: NormalizedWalletInvoiceProfile
  readonly rateVersions: readonly NormalizedWalletRateScheduleVersion[]
  readonly inAppMessages: readonly NormalizedWalletInAppAlertMessage[]
}

export type SaveConfirmationRejectReason = 'NON_CONFIRMABLE_STATUS' | 'EMPTY_OR_UNCONFIRMED_2XX' | 'UNCONFIRMED_STATUS'

export type BudgetSaveConfirmationResult =
  | {
      readonly confirmed: true
      readonly shortRef: string
      readonly version: string
      readonly updatedAt: string
      readonly inAppNotificationShortRef: string
      readonly budget: NormalizedWalletBudgetConfig
    }
  | {
      readonly confirmed: false
      readonly reason: SaveConfirmationRejectReason
    }

export type AutoTopupSaveConfirmationResult =
  | {
      readonly confirmed: true
      readonly shortRef: string
      readonly version: string
      readonly updatedAt: string
      readonly autoTopup: NormalizedWalletAutoTopupConfig
    }
  | {
      readonly confirmed: false
      readonly reason: SaveConfirmationRejectReason
    }

export type InvoiceSaveConfirmationResult =
  | {
      readonly confirmed: true
      readonly shortRef: string
      readonly version: string
      readonly updatedAt: string
      readonly invoiceProfile: NormalizedWalletInvoiceProfile
    }
  | {
      readonly confirmed: false
      readonly reason: SaveConfirmationRejectReason
    }

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INTEGER_RE = /^-?\d+$/
const UNSIGNED_MAJOR_RE = /^(?:0|[1-9]\d{0,11})(?:\.(\d+))?$/
const TAX_ID_RE = /^[A-Z0-9][A-Z0-9-]{5,31}$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,24}$/i
const ISO_DATE_HEAD_RE = /^(\d{4})-(\d{2})-(\d{2})/
const UNCONFIRMED_STATE_WORDS = new Set(['pending', 'applying', 'queued', 'draft', 'unconfirmed', 'processing'])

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

export function normalizeVersionTag(raw: unknown): string {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return ''
    return String(Math.trunc(raw))
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return ''
    if (containsRawUuid(trimmed)) {
      return toShortEntityRef(trimmed, 'VER')
    }
    return redactRawUuids(trimmed, 'VER')
  }
  return ''
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}:${userId}:${locale}`)}`
}

export function normalizeWalletCurrency(raw?: string): WalletCurrency {
  const upper = (raw ?? '').trim().toUpperCase()
  return isWalletCurrency(upper) ? upper : 'CNY'
}

export function normalizeActorRole(raw?: string): WalletActorRole {
  const lower = (raw ?? '').trim().toLowerCase()
  if (lower === 'viewer' || lower === 'editor' || lower === 'finance' || lower === 'admin' || lower === 'owner') {
    return lower
  }
  return 'owner'
}

export function canActorManageBudgetInvoice(role: WalletActorRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'finance'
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

export function parseMajorToMinorBigInt(raw: string, currency: WalletCurrency = 'CNY', options?: { readonly allowZero?: boolean }): AmountParseResult {
  const allowZero = options?.allowZero === true
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, code: allowZero ? 'NEGATIVE' : 'NON_POSITIVE' }
  }
  const matched = UNSIGNED_MAJOR_RE.exec(trimmed)
  if (!matched) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const normalizedCurrency = normalizeWalletCurrency(currency)
  const exp = currencyExponent(normalizedCurrency)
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
  if (!allowZero && minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (minor > MAX_WALLET_MINOR_UNITS) {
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
  const normalizedCurrency = normalizeWalletCurrency(currency)
  const signed = toSignedMinorBigInt(minor)
  const negative = signed < 0n
  const abs = negative ? -signed : signed
  const exp = currencyExponent(normalizedCurrency)
  const scale = pow10BigInt(exp)
  const whole = abs / scale
  const rem = abs % scale
  const grouped = (locale === 'en' ? enIntFormatter : zhIntFormatter).format(whole)
  const signPrefix = negative ? '-' : ''
  const currencyPrefix = normalizedCurrency === 'CNY' && locale !== 'en' ? '¥ ' : `${normalizedCurrency} `
  if (exp === 0) {
    return `${currencyPrefix}${signPrefix}${grouped}`
  }
  return `${currencyPrefix}${signPrefix}${grouped}.${String(rem).padStart(exp, '0')}`
}

export function formatMinorToPlainMajor(minor: bigint | number, currency: WalletCurrency = 'CNY'): string {
  const normalizedCurrency = normalizeWalletCurrency(currency)
  const safe = toMinorUnitsBigInt(minor)
  const exp = currencyExponent(normalizedCurrency)
  if (exp === 0) {
    return String(safe)
  }
  const scale = pow10BigInt(exp)
  const whole = safe / scale
  const rem = safe % scale
  return `${String(whole)}.${String(rem).padStart(exp, '0')}`
}

export function formatMicrosUnitPrice(micros: bigint | number | string, locale: EnabledAdminLocale = 'zh-CN', currency: WalletCurrency = 'CNY'): string {
  const normalizedCurrency = normalizeWalletCurrency(currency)
  const minExp = currencyExponent(normalizedCurrency)
  const signed = toSignedMinorBigInt(micros)
  const negative = signed < 0n
  const abs = negative ? -signed : signed
  const whole = abs / MICROS_SCALE
  const rem = abs % MICROS_SCALE
  const grouped = (locale === 'en' ? enIntFormatter : zhIntFormatter).format(whole)
  const rawFrac = String(rem).padStart(6, '0').replace(/0+$/, '')
  const frac = rawFrac.length < minExp ? rawFrac.padEnd(minExp, '0') : rawFrac
  const signPrefix = negative ? '-' : ''
  const currencyPrefix = normalizedCurrency === 'CNY' && locale !== 'en' ? '¥ ' : `${normalizedCurrency} `
  if (frac.length === 0) {
    return `${currencyPrefix}${signPrefix}${grouped}`
  }
  return `${currencyPrefix}${signPrefix}${grouped}.${frac}`
}

function parseIsoDateUtcMidnight(value: string): number | null {
  const matched = ISO_DATE_HEAD_RE.exec(value.trim())
  if (!matched) return null
  const year = Number(matched[1])
  const month = Number(matched[2])
  const day = Number(matched[3])
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  return Date.UTC(year, month - 1, day)
}

export function computeNoticeDaysBetweenDates(announcedAt: string, effectiveFrom: string): number {
  const announcedMs = parseIsoDateUtcMidnight(announcedAt)
  const effectiveMs = parseIsoDateUtcMidnight(effectiveFrom)
  if (announcedMs === null || effectiveMs === null) return 0
  const diffDays = Math.floor((effectiveMs - announcedMs) / 86_400_000)
  return Math.max(diffDays, 0)
}

export function evaluateWalletAlertState(params: {
  readonly availableBalanceMinor: bigint
  readonly monthUsedMinor: bigint
  readonly monthlyCapMinor: bigint
  readonly warningRatioPct: number
  readonly lowBalanceThresholdMinor: bigint
  readonly zeroBalanceToastEnabled: boolean
  readonly zeroBalanceInboxEnabled: boolean
}): {
  readonly level: WalletAlertLevel
  readonly shouldShowToastBanner: boolean
  readonly shouldSyncInAppInbox: boolean
  readonly usageRatioBps: number
} {
  const usageRatioBps = params.monthlyCapMinor > 0n ? Math.min(100_000, Number((params.monthUsedMinor * 10_000n) / params.monthlyCapMinor)) : 0

  let level: WalletAlertLevel = 'none'
  if (params.availableBalanceMinor <= 0n) {
    level = 'zero_balance'
  } else if (params.monthlyCapMinor > 0n && params.monthUsedMinor >= params.monthlyCapMinor) {
    level = 'budget_reached'
  } else if (params.lowBalanceThresholdMinor > 0n && params.availableBalanceMinor <= params.lowBalanceThresholdMinor) {
    level = 'low_balance'
  } else if (params.monthlyCapMinor > 0n && params.monthUsedMinor * 100n >= params.monthlyCapMinor * BigInt(params.warningRatioPct)) {
    level = 'budget_warning'
  }

  return {
    level,
    shouldShowToastBanner: level !== 'none' && params.zeroBalanceToastEnabled,
    shouldSyncInAppInbox: level !== 'none' && params.zeroBalanceInboxEnabled,
    usageRatioBps,
  }
}

export function validateBudgetFormInput(params: {
  readonly canManage: boolean
  readonly currency?: WalletCurrency
  readonly monthlyCapMajor: string
  readonly warningRatioInput: string
  readonly lowBalanceThresholdMajor: string
  readonly hardStopOnCap: boolean
  readonly zeroBalanceToastEnabled: boolean
  readonly zeroBalanceInboxEnabled: boolean
  /** no cap is saved: an empty field stays no cap (stored as 0, which enforces nothing) */
  readonly capOptional?: boolean
}):
  | {
      readonly ok: true
      readonly monthlyCapMinor: bigint
      readonly warningRatioPct: number
      readonly lowBalanceThresholdMinor: bigint
      readonly hardStopOnCap: boolean
      readonly zeroBalanceToastEnabled: boolean
      readonly zeroBalanceInboxEnabled: boolean
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'role' | 'monthlyCap' | 'warningRatio' | 'lowBalanceThreshold', BudgetInvoiceValidationErrorCode>>
    } {
  const errors: Partial<Record<'role' | 'monthlyCap' | 'warningRatio' | 'lowBalanceThreshold', BudgetInvoiceValidationErrorCode>> = {}

  if (!params.canManage) {
    errors.role = 'ROLE_FORBIDDEN'
  }

  const parsedCap =
    params.capOptional && !params.monthlyCapMajor.trim() ? ({ ok: true, minor: 0n } as const) : parseMajorToMinorBigInt(params.monthlyCapMajor, params.currency)
  if (!parsedCap.ok) {
    if (parsedCap.code === 'EMPTY') errors.monthlyCap = 'CAP_EMPTY'
    else if (parsedCap.code === 'NON_POSITIVE' || parsedCap.code === 'NEGATIVE') errors.monthlyCap = 'CAP_NON_POSITIVE'
    else if (parsedCap.code === 'OUT_OF_RANGE') errors.monthlyCap = 'CAP_OUT_OF_RANGE'
    else errors.monthlyCap = 'CAP_INVALID_FORMAT'
  }

  const ratioTrimmed = params.warningRatioInput.trim()
  const ratioNum = /^\d{1,3}$/.test(ratioTrimmed) ? Number(ratioTrimmed) : Number.NaN
  if (!Number.isInteger(ratioNum) || ratioNum < MIN_WARNING_RATIO_PCT || ratioNum > MAX_WARNING_RATIO_PCT) {
    errors.warningRatio = 'RATIO_INVALID'
  }

  const parsedLow = parseMajorToMinorBigInt(params.lowBalanceThresholdMajor, params.currency, { allowZero: true })
  if (!parsedLow.ok) {
    if (parsedLow.code === 'EMPTY') errors.lowBalanceThreshold = 'LOW_BALANCE_EMPTY'
    else if (parsedLow.code === 'NEGATIVE') errors.lowBalanceThreshold = 'LOW_BALANCE_NEGATIVE'
    else if (parsedLow.code === 'OUT_OF_RANGE') errors.lowBalanceThreshold = 'LOW_BALANCE_OUT_OF_RANGE'
    else errors.lowBalanceThreshold = 'LOW_BALANCE_INVALID_FORMAT'
  }

  if (Object.keys(errors).length > 0 || !parsedCap.ok || !parsedLow.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    monthlyCapMinor: parsedCap.minor,
    warningRatioPct: ratioNum,
    lowBalanceThresholdMinor: parsedLow.minor,
    hardStopOnCap: params.hardStopOnCap,
    zeroBalanceToastEnabled: params.zeroBalanceToastEnabled,
    zeroBalanceInboxEnabled: params.zeroBalanceInboxEnabled,
  }
}

export function validateAutoTopupFormInput(params: {
  readonly canManage: boolean
  readonly pspConnected: boolean
  readonly currency?: WalletCurrency
  readonly enabled: boolean
  readonly triggerBelowMajor: string
  readonly rechargeAmountMajor: string
  readonly monthlyAutoCapMajor: string
}):
  | {
      readonly ok: true
      readonly enabled: boolean
      readonly triggerBelowMinor: bigint
      readonly rechargeAmountMinor: bigint
      readonly monthlyAutoCapMinor: bigint
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'role' | 'psp' | 'triggerBelow' | 'rechargeAmount' | 'monthlyAutoCap', BudgetInvoiceValidationErrorCode>>
    } {
  const errors: Partial<Record<'role' | 'psp' | 'triggerBelow' | 'rechargeAmount' | 'monthlyAutoCap', BudgetInvoiceValidationErrorCode>> = {}

  if (!params.canManage) {
    errors.role = 'ROLE_FORBIDDEN'
  }
  if (!params.pspConnected) {
    errors.psp = 'PSP_UNCONNECTED'
  }

  const parsedTrigger = parseMajorToMinorBigInt(params.triggerBelowMajor, params.currency, { allowZero: true })
  if (!parsedTrigger.ok) {
    if (parsedTrigger.code === 'EMPTY') errors.triggerBelow = 'TRIGGER_EMPTY'
    else if (parsedTrigger.code === 'NEGATIVE') errors.triggerBelow = 'TRIGGER_NEGATIVE'
    else if (parsedTrigger.code === 'OUT_OF_RANGE') errors.triggerBelow = 'TRIGGER_OUT_OF_RANGE'
    else errors.triggerBelow = 'TRIGGER_INVALID_FORMAT'
  }

  const parsedRecharge = parseMajorToMinorBigInt(params.rechargeAmountMajor, params.currency, { allowZero: false })
  if (!parsedRecharge.ok) {
    if (parsedRecharge.code === 'EMPTY') errors.rechargeAmount = 'RECHARGE_EMPTY'
    else if (parsedRecharge.code === 'NON_POSITIVE' || parsedRecharge.code === 'NEGATIVE') errors.rechargeAmount = 'RECHARGE_NON_POSITIVE'
    else if (parsedRecharge.code === 'OUT_OF_RANGE') errors.rechargeAmount = 'RECHARGE_OUT_OF_RANGE'
    else errors.rechargeAmount = 'RECHARGE_INVALID_FORMAT'
  }

  const parsedAutoCap = parseMajorToMinorBigInt(params.monthlyAutoCapMajor, params.currency, { allowZero: false })
  if (!parsedAutoCap.ok) {
    if (parsedAutoCap.code === 'EMPTY') errors.monthlyAutoCap = 'AUTO_CAP_EMPTY'
    else if (parsedAutoCap.code === 'NON_POSITIVE' || parsedAutoCap.code === 'NEGATIVE') errors.monthlyAutoCap = 'AUTO_CAP_NON_POSITIVE'
    else if (parsedAutoCap.code === 'OUT_OF_RANGE') errors.monthlyAutoCap = 'AUTO_CAP_OUT_OF_RANGE'
    else errors.monthlyAutoCap = 'AUTO_CAP_INVALID_FORMAT'
  } else if (parsedRecharge.ok && parsedAutoCap.minor < parsedRecharge.minor) {
    errors.monthlyAutoCap = 'AUTO_CAP_BELOW_RECHARGE'
  }

  if (Object.keys(errors).length > 0 || !parsedTrigger.ok || !parsedRecharge.ok || !parsedAutoCap.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    enabled: params.enabled,
    triggerBelowMinor: parsedTrigger.minor,
    rechargeAmountMinor: parsedRecharge.minor,
    monthlyAutoCapMinor: parsedAutoCap.minor,
  }
}

export function validateInvoiceProfileInput(params: {
  readonly canManage: boolean
  readonly legalName: string
  readonly taxId: string
  readonly registeredAddress: string
  readonly billingEmail: string
}):
  | {
      readonly ok: true
      readonly legalName: string
      readonly taxId: string
      readonly registeredAddress: string
      readonly billingEmail: string
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'role' | 'legalName' | 'taxId' | 'registeredAddress' | 'billingEmail', BudgetInvoiceValidationErrorCode>>
    } {
  const errors: Partial<Record<'role' | 'legalName' | 'taxId' | 'registeredAddress' | 'billingEmail', BudgetInvoiceValidationErrorCode>> = {}

  if (!params.canManage) {
    errors.role = 'ROLE_FORBIDDEN'
  }

  const cleanLegalName = redactRawUuids(params.legalName.trim(), 'ORG')
  if (cleanLegalName.length === 0) {
    errors.legalName = 'LEGAL_NAME_REQUIRED'
  } else if (cleanLegalName.length < 2 || cleanLegalName.length > 160) {
    errors.legalName = 'LEGAL_NAME_INVALID'
  }

  const cleanTaxId = redactRawUuids(params.taxId.trim().toUpperCase(), 'TAX')
  if (cleanTaxId.length === 0) {
    errors.taxId = 'TAX_ID_REQUIRED'
  } else if (!TAX_ID_RE.test(cleanTaxId)) {
    errors.taxId = 'TAX_ID_INVALID'
  }

  const cleanAddress = redactRawUuids(params.registeredAddress.trim(), 'ADR')
  if (cleanAddress.length === 0) {
    errors.registeredAddress = 'ADDRESS_REQUIRED'
  } else if (cleanAddress.length < 5 || cleanAddress.length > 300) {
    errors.registeredAddress = 'ADDRESS_INVALID'
  }

  const rawEmail = params.billingEmail.trim().toLowerCase()
  if (rawEmail.length === 0) {
    errors.billingEmail = 'EMAIL_REQUIRED'
  } else if (containsRawUuid(rawEmail) || rawEmail.length > 160 || !EMAIL_RE.test(rawEmail)) {
    errors.billingEmail = 'EMAIL_INVALID'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    legalName: cleanLegalName,
    taxId: cleanTaxId,
    registeredAddress: cleanAddress,
    billingEmail: rawEmail,
  }
}

export function normalizeRateScheduleVersion(
  input: WalletRateScheduleVersionInput,
  fallbackCurrency: WalletCurrency = 'CNY',
): NormalizedWalletRateScheduleVersion {
  const shortRef = toShortEntityRef(input.id, 'RAT')
  const version = redactRawUuids(input.version.trim() || 'v2026.11', 'VER')
  const status: RateVersionStatus = input.status === 'upcoming' || input.status === 'past' ? input.status : 'active'
  const effectiveFrom = redactRawUuids(input.effectiveFrom.trim() || '2026-11-01', 'DAT')
  const announcedAt = redactRawUuids((input.announcedAt ?? '2026-10-01').trim(), 'DAT')
  const computedDays = computeNoticeDaysBetweenDates(announcedAt, effectiveFrom)
  const noticeDays = status === 'upcoming' && computedDays < MIN_PRICE_INCREASE_NOTICE_DAYS ? MIN_PRICE_INCREASE_NOTICE_DAYS : computedDays

  return {
    shortRef,
    version,
    status,
    effectiveFrom,
    announcedAt,
    noticeDays,
    meetsThirtyDayNotice: noticeDays >= MIN_PRICE_INCREASE_NOTICE_DAYS,
    summaryZh: redactRawUuids((input.summaryZh ?? '').trim(), 'SUM'),
    summaryEn: redactRawUuids((input.summaryEn ?? '').trim(), 'SUM'),
    items: (input.items ?? []).map((item) => {
      const category: RateItemCategory = item.category === 'third_party' ? 'third_party' : 'model'
      const changeKind: RateChangeKind = item.changeKind === 'increase_30d_notice' || item.changeKind === 'decrease_immediate' ? item.changeKind : 'unchanged'
      return {
        shortRef: toShortEntityRef(item.id, 'RAT'),
        category,
        titleZh: redactRawUuids(item.titleZh.trim(), 'ITM'),
        titleEn: redactRawUuids(item.titleEn.trim(), 'ITM'),
        unitLabelZh: redactRawUuids(item.unitLabelZh.trim(), 'UNT'),
        unitLabelEn: redactRawUuids(item.unitLabelEn.trim(), 'UNT'),
        unitPriceMicros: toMinorUnitsBigInt(item.unitPriceMicros),
        currency: normalizeWalletCurrency(item.currency ?? fallbackCurrency),
        changeKind,
      }
    }),
  }
}

export function createUnconnectedBudgetInvoiceSnapshot(): NormalizedWalletBudgetInvoiceSnapshot {
  return {
    apiConnected: false,
    pspConnected: false,
    providerUnavailable: false,
    version: '',
    role: 'owner',
    canManage: true,
    currency: 'CNY',
    availableBalanceMinor: null,
    monthUsedMinor: null,
    budget: {
      version: '',
      monthlyCapMinor: 0n,
      warningRatioPct: 80,
      lowBalanceThresholdMinor: 0n,
      hardStopOnCap: true,
      zeroBalanceToastEnabled: true,
      zeroBalanceInboxEnabled: true,
      updatedAt: '',
    },
    autoTopup: {
      version: '',
      enabled: false,
      triggerBelowMinor: 0n,
      rechargeAmountMinor: 0n,
      monthlyAutoCapMinor: 0n,
      monthAutoTopupUsedMinor: 0n,
      updatedAt: '',
    },
    invoiceProfile: {
      version: '',
      configured: false,
      legalName: '',
      taxId: '',
      registeredAddress: '',
      billingEmail: '',
      updatedAt: '',
    },
    rateVersions: [],
    inAppMessages: [],
  }
}

export function normalizeWalletBudgetInvoiceSnapshot(input?: WalletBudgetInvoiceSummaryInput): NormalizedWalletBudgetInvoiceSnapshot {
  if (!input) {
    return createUnconnectedBudgetInvoiceSnapshot()
  }

  const apiConnected = input.apiConnected ?? true
  const pspConnected = Boolean(input.pspConnected)
  const providerUnavailable = Boolean(input.providerUnavailable)
  const version = normalizeVersionTag(input.version)
  const role = normalizeActorRole(input.role)
  const canManage = canActorManageBudgetInvoice(role)
  const currency = normalizeWalletCurrency(input.currency)

  const availableBalanceMinor = apiConnected ? toMinorUnitsBigInt(input.availableBalanceMinor ?? 0n) : null
  const monthUsedMinor = apiConnected ? toMinorUnitsBigInt(input.monthUsedMinor ?? 0n) : null

  const rawRatio = input.budget?.warningRatioPct ?? 80
  const warningRatioPct = Number.isInteger(rawRatio) && rawRatio >= MIN_WARNING_RATIO_PCT && rawRatio <= MAX_WARNING_RATIO_PCT ? rawRatio : 80

  const budget: NormalizedWalletBudgetConfig = {
    version: normalizeVersionTag(input.budget?.version ?? input.version),
    monthlyCapMinor: toMinorUnitsBigInt(input.budget?.monthlyCapMinor ?? 200000n),
    warningRatioPct,
    lowBalanceThresholdMinor: toMinorUnitsBigInt(input.budget?.lowBalanceThresholdMinor ?? 0n),
    hardStopOnCap: input.budget?.hardStopOnCap ?? true,
    zeroBalanceToastEnabled: input.budget?.zeroBalanceToastEnabled ?? true,
    zeroBalanceInboxEnabled: input.budget?.zeroBalanceInboxEnabled ?? true,
    updatedAt: redactRawUuids((input.budget?.updatedAt ?? '').trim(), 'TIM'),
  }

  // 严格保留服务端已确认的自动充值策略启停状态（enabled），绝不因 providerUnavailable 或连接状态抖动篡改为 false
  const autoTopup: NormalizedWalletAutoTopupConfig = {
    version: normalizeVersionTag(input.autoTopup?.version ?? input.version),
    enabled: Boolean(input.autoTopup?.enabled),
    triggerBelowMinor: toMinorUnitsBigInt(input.autoTopup?.triggerBelowMinor ?? 0n),
    rechargeAmountMinor: toMinorUnitsBigInt(input.autoTopup?.rechargeAmountMinor ?? 0n),
    monthlyAutoCapMinor: toMinorUnitsBigInt(input.autoTopup?.monthlyAutoCapMinor ?? 0n),
    monthAutoTopupUsedMinor: toMinorUnitsBigInt(input.autoTopup?.monthAutoTopupUsedMinor ?? 0n),
    updatedAt: redactRawUuids((input.autoTopup?.updatedAt ?? '').trim(), 'TIM'),
  }

  const legalName = redactRawUuids((input.invoiceProfile?.legalName ?? '').trim(), 'ORG')
  const taxId = redactRawUuids((input.invoiceProfile?.taxId ?? '').trim().toUpperCase(), 'TAX')
  const registeredAddress = redactRawUuids((input.invoiceProfile?.registeredAddress ?? '').trim(), 'ADR')
  const rawEmail = (input.invoiceProfile?.billingEmail ?? '').trim().toLowerCase()
  const billingEmail = containsRawUuid(rawEmail) ? '' : rawEmail
  const configured = Boolean(input.invoiceProfile?.configured ?? (legalName.length > 0 && taxId.length > 0 && billingEmail.length > 0))

  const invoiceProfile: NormalizedWalletInvoiceProfile = {
    version: normalizeVersionTag(input.invoiceProfile?.version ?? input.version),
    configured,
    legalName,
    taxId,
    registeredAddress,
    billingEmail,
    updatedAt: redactRawUuids((input.invoiceProfile?.updatedAt ?? '').trim(), 'TIM'),
  }

  const baseMessages: NormalizedWalletInAppAlertMessage[] = (input.inAppMessages ?? []).map((msg) => ({
    shortRef: toShortEntityRef(msg.id, 'MSG'),
    kind: msg.kind === 'low_balance' || msg.kind === 'budget_warning' || msg.kind === 'budget_reached' ? msg.kind : 'zero_balance',
    createdAt: redactRawUuids(msg.createdAt.trim(), 'TIM'),
    unread: msg.unread ?? true,
    ...(msg.inInbox ? { inInbox: true } : {}),
  }))

  if (apiConnected && availableBalanceMinor !== null && monthUsedMinor !== null) {
    const evaluated = evaluateWalletAlertState({
      availableBalanceMinor,
      monthUsedMinor,
      monthlyCapMinor: budget.monthlyCapMinor,
      warningRatioPct: budget.warningRatioPct,
      lowBalanceThresholdMinor: budget.lowBalanceThresholdMinor,
      zeroBalanceToastEnabled: budget.zeroBalanceToastEnabled,
      zeroBalanceInboxEnabled: budget.zeroBalanceInboxEnabled,
    })
    if (evaluated.shouldSyncInAppInbox && evaluated.level !== 'none') {
      const activeKind = evaluated.level
      if (!baseMessages.some((m) => m.kind === activeKind)) {
        baseMessages.unshift({
          shortRef: toShortEntityRef(`auto-alert-${activeKind}`, 'MSG'),
          kind: activeKind,
          createdAt: budget.updatedAt,
          unread: true,
        })
      }
    }
  }

  return {
    apiConnected,
    pspConnected,
    providerUnavailable,
    version,
    role,
    canManage,
    currency,
    availableBalanceMinor,
    monthUsedMinor,
    ...(apiConnected && input.availableBalanceMicros ? { availableBalanceMicros: input.availableBalanceMicros } : {}),
    ...(apiConnected && input.monthUsedMicros ? { monthUsedMicros: input.monthUsedMicros } : {}),
    budget,
    autoTopup,
    invoiceProfile,
    rateVersions: (input.rateVersions ?? []).map((ver) => normalizeRateScheduleVersion(ver, currency)),
    inAppMessages: baseMessages,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readMinorField(value: unknown): bigint | number | string | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return value
  }
  return undefined
}

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function checkConfirmableEnvelope(
  status: number,
  rawBody: unknown,
): { readonly ok: true; readonly body: Record<string, unknown> } | { readonly ok: false; readonly reason: SaveConfirmationRejectReason } {
  if (status < 200 || status >= 300 || status === 202 || status === 204 || status === 205) {
    return { ok: false, reason: 'NON_CONFIRMABLE_STATUS' }
  }
  if (!isRecord(rawBody) || Object.keys(rawBody).length === 0) {
    return { ok: false, reason: 'EMPTY_OR_UNCONFIRMED_2XX' }
  }
  if (rawBody.confirmed === false || rawBody.persisted === false) {
    return { ok: false, reason: 'UNCONFIRMED_STATUS' }
  }
  const statusWord = readNonEmptyString(rawBody.status).toLowerCase()
  const stateWord = readNonEmptyString(rawBody.state).toLowerCase()
  if ((statusWord && UNCONFIRMED_STATE_WORDS.has(statusWord)) || (stateWord && UNCONFIRMED_STATE_WORDS.has(stateWord))) {
    return { ok: false, reason: 'UNCONFIRMED_STATUS' }
  }
  return { ok: true, body: rawBody }
}

export function parseBudgetSaveConfirmation(params: {
  readonly status: number
  readonly rawBody: unknown
  readonly submitted: {
    readonly monthlyCapMinor: bigint
    readonly warningRatioPct: number
    readonly lowBalanceThresholdMinor: bigint
    readonly hardStopOnCap: boolean
    readonly zeroBalanceToastEnabled: boolean
    readonly zeroBalanceInboxEnabled: boolean
  }
}): BudgetSaveConfirmationResult {
  const envelope = checkConfirmableEnvelope(params.status, params.rawBody)
  if (!envelope.ok) {
    return { confirmed: false, reason: envelope.reason }
  }
  const body = envelope.body
  const nested = isRecord(body.budget) ? body.budget : undefined
  const rawId =
    readNonEmptyString(body.budgetId) || readNonEmptyString(body.receiptId) || readNonEmptyString(nested?.budgetId) || readNonEmptyString(nested?.id)
  const version = normalizeVersionTag(nested?.version ?? nested?.revision ?? body.version ?? body.revision)
  const rawUpdatedAt =
    readNonEmptyString(nested?.updatedAt) || readNonEmptyString(body.updatedAt) || readNonEmptyString(body.confirmedAt) || readNonEmptyString(body.persistedAt)

  if (version.length === 0 && (!rawId || !rawUpdatedAt)) {
    return { confirmed: false, reason: 'EMPTY_OR_UNCONFIRMED_2XX' }
  }

  const src = nested ?? body
  const serverCap = readMinorField(src.monthlyCapMinor)
  const serverLow = readMinorField(src.lowBalanceThresholdMinor)
  const serverRatio =
    typeof src.warningRatioPct === 'number' &&
    Number.isInteger(src.warningRatioPct) &&
    src.warningRatioPct >= MIN_WARNING_RATIO_PCT &&
    src.warningRatioPct <= MAX_WARNING_RATIO_PCT
      ? src.warningRatioPct
      : params.submitted.warningRatioPct

  const shortRef = rawId ? toShortEntityRef(rawId, 'BDG') : ''
  const updatedAt = rawUpdatedAt ? redactRawUuids(rawUpdatedAt, 'TIM') : ''
  const rawNotifId = readNonEmptyString(body.inAppNotificationId)
  const inAppNotificationShortRef = rawNotifId ? toShortEntityRef(rawNotifId, 'MSG') : ''

  return {
    confirmed: true,
    shortRef,
    version,
    updatedAt,
    inAppNotificationShortRef,
    budget: {
      version,
      monthlyCapMinor: serverCap !== undefined ? toMinorUnitsBigInt(serverCap) || params.submitted.monthlyCapMinor : params.submitted.monthlyCapMinor,
      warningRatioPct: serverRatio,
      lowBalanceThresholdMinor: serverLow !== undefined ? toMinorUnitsBigInt(serverLow) : params.submitted.lowBalanceThresholdMinor,
      hardStopOnCap: typeof src.hardStopOnCap === 'boolean' ? src.hardStopOnCap : params.submitted.hardStopOnCap,
      zeroBalanceToastEnabled: typeof src.zeroBalanceToastEnabled === 'boolean' ? src.zeroBalanceToastEnabled : params.submitted.zeroBalanceToastEnabled,
      zeroBalanceInboxEnabled: typeof src.zeroBalanceInboxEnabled === 'boolean' ? src.zeroBalanceInboxEnabled : params.submitted.zeroBalanceInboxEnabled,
      updatedAt,
    },
  }
}

export function parseAutoTopupSaveConfirmation(params: {
  readonly status: number
  readonly rawBody: unknown
  readonly submitted: {
    readonly enabled: boolean
    readonly triggerBelowMinor: bigint
    readonly rechargeAmountMinor: bigint
    readonly monthlyAutoCapMinor: bigint
  }
  readonly currentMonthAutoTopupUsedMinor?: bigint
}): AutoTopupSaveConfirmationResult {
  const envelope = checkConfirmableEnvelope(params.status, params.rawBody)
  if (!envelope.ok) {
    return { confirmed: false, reason: envelope.reason }
  }
  const body = envelope.body
  const nested = isRecord(body.autoTopup) ? body.autoTopup : undefined
  const rawId =
    readNonEmptyString(body.autoTopupId) || readNonEmptyString(body.receiptId) || readNonEmptyString(nested?.autoTopupId) || readNonEmptyString(nested?.id)
  const version = normalizeVersionTag(nested?.version ?? nested?.revision ?? body.version ?? body.revision)
  const rawUpdatedAt =
    readNonEmptyString(nested?.updatedAt) || readNonEmptyString(body.updatedAt) || readNonEmptyString(body.confirmedAt) || readNonEmptyString(body.persistedAt)

  if (version.length === 0 && (!rawId || !rawUpdatedAt)) {
    return { confirmed: false, reason: 'EMPTY_OR_UNCONFIRMED_2XX' }
  }

  const src = nested ?? body
  const serverTrigger = readMinorField(src.triggerBelowMinor)
  const serverRecharge = readMinorField(src.rechargeAmountMinor)
  const serverCap = readMinorField(src.monthlyAutoCapMinor)
  const serverUsed = readMinorField(src.monthAutoTopupUsedMinor)

  const shortRef = rawId ? toShortEntityRef(rawId, 'ATP') : ''
  const updatedAt = rawUpdatedAt ? redactRawUuids(rawUpdatedAt, 'TIM') : ''

  return {
    confirmed: true,
    shortRef,
    version,
    updatedAt,
    autoTopup: {
      version,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : params.submitted.enabled,
      triggerBelowMinor: serverTrigger !== undefined ? toMinorUnitsBigInt(serverTrigger) : params.submitted.triggerBelowMinor,
      rechargeAmountMinor: serverRecharge !== undefined ? toMinorUnitsBigInt(serverRecharge) : params.submitted.rechargeAmountMinor,
      monthlyAutoCapMinor: serverCap !== undefined ? toMinorUnitsBigInt(serverCap) : params.submitted.monthlyAutoCapMinor,
      monthAutoTopupUsedMinor: serverUsed !== undefined ? toMinorUnitsBigInt(serverUsed) : (params.currentMonthAutoTopupUsedMinor ?? 0n),
      updatedAt,
    },
  }
}

export function parseInvoiceSaveConfirmation(params: {
  readonly status: number
  readonly rawBody: unknown
  readonly submitted: {
    readonly legalName: string
    readonly taxId: string
    readonly registeredAddress: string
    readonly billingEmail: string
  }
}): InvoiceSaveConfirmationResult {
  const envelope = checkConfirmableEnvelope(params.status, params.rawBody)
  if (!envelope.ok) {
    return { confirmed: false, reason: envelope.reason }
  }
  const body = envelope.body
  const nested = isRecord(body.invoiceProfile) ? body.invoiceProfile : undefined
  const rawId =
    readNonEmptyString(body.receiptId) ||
    readNonEmptyString(body.invoiceProfileId) ||
    readNonEmptyString(nested?.invoiceProfileId) ||
    readNonEmptyString(nested?.id)
  const version = normalizeVersionTag(nested?.version ?? nested?.revision ?? body.version ?? body.revision)
  const rawUpdatedAt =
    readNonEmptyString(nested?.updatedAt) || readNonEmptyString(body.updatedAt) || readNonEmptyString(body.confirmedAt) || readNonEmptyString(body.persistedAt)

  if (version.length === 0 && (!rawId || !rawUpdatedAt)) {
    return { confirmed: false, reason: 'EMPTY_OR_UNCONFIRMED_2XX' }
  }

  const src = nested ?? body
  const legalName = redactRawUuids(readNonEmptyString(src.legalName) || params.submitted.legalName, 'ORG')
  const taxId = redactRawUuids((readNonEmptyString(src.taxId) || params.submitted.taxId).toUpperCase(), 'TAX')
  const registeredAddress = redactRawUuids(readNonEmptyString(src.registeredAddress) || params.submitted.registeredAddress, 'ADR')
  const candidateEmail = (readNonEmptyString(src.billingEmail) || params.submitted.billingEmail).toLowerCase()
  const billingEmail = containsRawUuid(candidateEmail) ? params.submitted.billingEmail : candidateEmail

  const shortRef = rawId ? toShortEntityRef(rawId, 'INV') : ''
  const updatedAt = rawUpdatedAt ? redactRawUuids(rawUpdatedAt, 'TIM') : ''

  return {
    confirmed: true,
    shortRef,
    version,
    updatedAt,
    invoiceProfile: {
      version,
      configured: true,
      legalName,
      taxId,
      registeredAddress,
      billingEmail,
      updatedAt,
    },
  }
}

export function parseWalletBudgetInvoiceApiResponse(raw: unknown): NormalizedWalletBudgetInvoiceSnapshot | null {
  if (!isRecord(raw)) return null

  const currency = typeof raw.currency === 'string' ? normalizeWalletCurrency(raw.currency) : 'CNY'
  const rawBudget = isRecord(raw.budget) ? raw.budget : undefined
  const rawAuto = isRecord(raw.autoTopup) ? raw.autoTopup : undefined
  const rawInvoice = isRecord(raw.invoiceProfile) ? raw.invoiceProfile : undefined

  const rateVersions: WalletRateScheduleVersionInput[] = Array.isArray(raw.rateVersions)
    ? raw.rateVersions.filter(isRecord).map((ver, vIdx) => ({
        id: typeof ver.id === 'string' ? ver.id : `ver-${String(vIdx + 1)}`,
        version: typeof ver.version === 'string' ? ver.version : `v2026.${String(vIdx + 1)}`,
        status: ver.status === 'upcoming' || ver.status === 'past' ? ver.status : 'active',
        effectiveFrom: typeof ver.effectiveFrom === 'string' ? ver.effectiveFrom : '2026-11-01',
        announcedAt: typeof ver.announcedAt === 'string' ? ver.announcedAt : '2026-09-28',
        summaryZh: typeof ver.summaryZh === 'string' ? ver.summaryZh : undefined,
        summaryEn: typeof ver.summaryEn === 'string' ? ver.summaryEn : undefined,
        items: Array.isArray(ver.items)
          ? ver.items.filter(isRecord).map((it, iIdx) => ({
              id: typeof it.id === 'string' ? it.id : `item-${String(vIdx + 1)}-${String(iIdx + 1)}`,
              category: it.category === 'third_party' ? 'third_party' : 'model',
              titleZh: typeof it.titleZh === 'string' ? it.titleZh : '',
              titleEn: typeof it.titleEn === 'string' ? it.titleEn : '',
              unitLabelZh: typeof it.unitLabelZh === 'string' ? it.unitLabelZh : '',
              unitLabelEn: typeof it.unitLabelEn === 'string' ? it.unitLabelEn : '',
              unitPriceMicros: readMinorField(it.unitPriceMicros) ?? 0n,
              currency: typeof it.currency === 'string' ? normalizeWalletCurrency(it.currency) : currency,
              changeKind: it.changeKind === 'increase_30d_notice' || it.changeKind === 'decrease_immediate' ? it.changeKind : 'unchanged',
            }))
          : [],
      }))
    : []

  const inAppMessages: WalletInAppAlertMessageInput[] = Array.isArray(raw.inAppMessages)
    ? raw.inAppMessages.filter(isRecord).map((m, idx) => ({
        id: typeof m.id === 'string' ? m.id : `msg-${String(idx + 1)}`,
        kind: m.kind === 'low_balance' || m.kind === 'budget_warning' || m.kind === 'budget_reached' ? m.kind : 'zero_balance',
        createdAt: typeof m.createdAt === 'string' ? m.createdAt : '',
        unread: typeof m.unread === 'boolean' ? m.unread : true,
        inInbox: m.inInbox === true,
      }))
    : []

  return normalizeWalletBudgetInvoiceSnapshot({
    apiConnected: raw.apiConnected !== false,
    pspConnected: raw.pspConnected === true,
    providerUnavailable: raw.providerUnavailable === true,
    version: typeof raw.version === 'string' || typeof raw.version === 'number' ? raw.version : undefined,
    role: typeof raw.role === 'string' ? raw.role : 'owner',
    currency,
    availableBalanceMinor: readMinorField(raw.availableBalanceMinor) ?? 0n,
    monthUsedMinor: readMinorField(raw.monthUsedMinor) ?? 0n,
    ...(typeof raw.availableBalanceMicros === 'string' && /^-?\d+$/.test(raw.availableBalanceMicros)
      ? { availableBalanceMicros: raw.availableBalanceMicros }
      : {}),
    ...(typeof raw.monthUsedMicros === 'string' && /^-?\d+$/.test(raw.monthUsedMicros) ? { monthUsedMicros: raw.monthUsedMicros } : {}),
    budget: rawBudget
      ? {
          version: typeof rawBudget.version === 'string' || typeof rawBudget.version === 'number' ? rawBudget.version : undefined,
          monthlyCapMinor: readMinorField(rawBudget.monthlyCapMinor),
          warningRatioPct: typeof rawBudget.warningRatioPct === 'number' ? rawBudget.warningRatioPct : undefined,
          lowBalanceThresholdMinor: readMinorField(rawBudget.lowBalanceThresholdMinor),
          hardStopOnCap: typeof rawBudget.hardStopOnCap === 'boolean' ? rawBudget.hardStopOnCap : undefined,
          zeroBalanceToastEnabled: typeof rawBudget.zeroBalanceToastEnabled === 'boolean' ? rawBudget.zeroBalanceToastEnabled : undefined,
          zeroBalanceInboxEnabled: typeof rawBudget.zeroBalanceInboxEnabled === 'boolean' ? rawBudget.zeroBalanceInboxEnabled : undefined,
          updatedAt: typeof rawBudget.updatedAt === 'string' ? rawBudget.updatedAt : undefined,
        }
      : undefined,
    autoTopup: rawAuto
      ? {
          version: typeof rawAuto.version === 'string' || typeof rawAuto.version === 'number' ? rawAuto.version : undefined,
          enabled: typeof rawAuto.enabled === 'boolean' ? rawAuto.enabled : undefined,
          triggerBelowMinor: readMinorField(rawAuto.triggerBelowMinor),
          rechargeAmountMinor: readMinorField(rawAuto.rechargeAmountMinor),
          monthlyAutoCapMinor: readMinorField(rawAuto.monthlyAutoCapMinor),
          monthAutoTopupUsedMinor: readMinorField(rawAuto.monthAutoTopupUsedMinor),
          updatedAt: typeof rawAuto.updatedAt === 'string' ? rawAuto.updatedAt : undefined,
        }
      : undefined,
    invoiceProfile: rawInvoice
      ? {
          version: typeof rawInvoice.version === 'string' || typeof rawInvoice.version === 'number' ? rawInvoice.version : undefined,
          configured: typeof rawInvoice.configured === 'boolean' ? rawInvoice.configured : undefined,
          legalName: typeof rawInvoice.legalName === 'string' ? rawInvoice.legalName : undefined,
          taxId: typeof rawInvoice.taxId === 'string' ? rawInvoice.taxId : undefined,
          registeredAddress: typeof rawInvoice.registeredAddress === 'string' ? rawInvoice.registeredAddress : undefined,
          billingEmail: typeof rawInvoice.billingEmail === 'string' ? rawInvoice.billingEmail : undefined,
          updatedAt: typeof rawInvoice.updatedAt === 'string' ? rawInvoice.updatedAt : undefined,
        }
      : undefined,
    rateVersions,
    inAppMessages,
  })
}
