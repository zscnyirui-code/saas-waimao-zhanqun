// D26 收款单详情、6×4 操作态矩阵、角色/OX01 门禁与 RD26/B-008 通道状态纯领域模型（RSC 服务端与客户端同构复用，零客户端指令）。
// 全程使用 BigInt 整数最小货币单位无损运算，杜绝 IEEE-754 浮点误差，并对全部 36 位原始 UUID 做确定性短码脱敏。

import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type PaymentRequestDetailMessages = typeof zhMessages

export const PAYMENT_REQUEST_ACTIONS = ['copy', 'share', 'remind', 'edit', 'offline', 'cancel'] as const
export type PaymentRequestAction = (typeof PAYMENT_REQUEST_ACTIONS)[number]

export const PAYMENT_REQUEST_ACTION_STATES = ['confirm', 'loading', 'receipt', 'error'] as const
export type PaymentRequestActionState = (typeof PAYMENT_REQUEST_ACTION_STATES)[number]

export const FINANCE_CAPABLE_ROLES = ['OWNER', 'ADMIN', 'FINANCE'] as const
export type FinanceCapableRole = (typeof FINANCE_CAPABLE_ROLES)[number]

export const MUTATION_CAPABLE_ROLES = ['OWNER', 'ADMIN', 'FINANCE', 'SALES'] as const
export type ViewerRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'

export const MAX_PAYMENT_MINOR_UNITS = 9_999_999_999_999_999_999n

export type EntityRefPrefix = 'PRQ' | 'QTE' | 'EVT' | 'RCP' | 'SLP' | 'SCP' | 'REF'

export type PaymentRequestLifecycleStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'PARTIAL_PAID'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'REFUNDED'
  | 'DISPUTED'

export type SettlementEnvironment = 'PSP_LIVE' | 'PSP_SANDBOX' | 'OFFLINE_MANUAL'

export type TimelineStepKey = 'CREATED' | 'SENT' | 'VIEWED' | 'PAID' | 'PARTIAL_PAID' | 'EXPIRED' | 'CANCELLED'
export type TimelineStepState = 'completed' | 'current' | 'upcoming' | 'terminal-warn' | 'terminal-danger'

export interface DerivedTimelineStep {
  readonly step: TimelineStepKey
  readonly state: TimelineStepState
  readonly timestampDisplay: string | null
}

export type ActionGateReasonCode =
  | 'OK'
  | 'ROLE_READ_ONLY'
  | 'ROLE_FINANCE_REQUIRED'
  | 'RD26_CHANNEL_RESTRICTED'
  | 'B008_EMAIL_UNCONNECTED'
  | 'TERMINAL_STATUS'
  | 'NO_CHECKOUT_URL'

export interface ActionGateEvaluation {
  readonly allowed: boolean
  readonly reasonCode: ActionGateReasonCode
}

export type MinorAmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type MinorAmountParseResult = { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: MinorAmountParseErrorCode }

export interface PaymentRequestEventInput {
  readonly id: string
  readonly type: string
  readonly actorLabel?: string | null
  readonly summary?: string | null
  readonly occurredAtIso: string
}

export interface NormalizedPaymentRequestEvent {
  readonly shortRef: string
  readonly type: string
  readonly actorDisplay: string
  readonly summaryDisplay: string
  readonly occurredAtDisplay: string
}

export interface PaymentRequestLinkAttributesInput {
  readonly checkoutUrl?: string | null
  readonly domain?: string | null
  readonly method?: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly provider?: string | null
  readonly livemode?: boolean | null
  readonly transferReference?: string | null
  readonly idempotencyKey?: string | null
  readonly requiresManualRiskReview?: boolean
}

export interface NormalizedPaymentLinkAttributes {
  /** 库内原样链接，只用于复制到剪贴板；界面一律显示 checkoutUrlDisplay。 */
  readonly checkoutUrl: string
  readonly checkoutUrlDisplay: string
  readonly domainDisplay: string
  readonly method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly providerDisplay: string
  readonly livemode: boolean | null
  readonly environment: SettlementEnvironment
  readonly transferReferenceDisplay: string
  readonly idempotencyKeyDisplay: string
  readonly requiresManualRiskReview: boolean
}

export interface PaymentRequestDetailItemInput {
  readonly id: string
  readonly quoteId?: string | null
  readonly quoteNumber?: string | null
  readonly buyerName?: string | null
  readonly buyerEmail?: string | null
  readonly milestoneSeq?: number
  readonly milestoneKind?: 'SAMPLE_FEE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM' | string
  readonly label?: string | null
  readonly method?: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly provider?: string | null
  readonly status: string
  readonly currency: string
  readonly amountMinor: bigint | number | string
  readonly paidMinor?: bigint | number | string
  readonly livemode?: boolean | null
  readonly expiresAtIso: string
  readonly createdAtIso?: string | null
  readonly sentAtIso?: string | null
  readonly viewedAtIso?: string | null
  readonly statusChangedAtIso?: string | null
  readonly note?: string | null
  readonly linkAttributes?: PaymentRequestLinkAttributesInput | null
}

export interface NormalizedPaymentRequestDetailItem {
  readonly rawId: string
  readonly shortRef: string
  readonly quoteShortRef: string
  readonly quoteDisplay: string
  readonly buyerDisplay: string
  readonly buyerEmailDisplay: string
  readonly milestoneSeq: number
  readonly milestoneKind: 'SAMPLE_FEE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM'
  readonly labelDisplay: string
  readonly method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly providerDisplay: string
  readonly status: PaymentRequestLifecycleStatus
  /** A transfer proof is waiting for review; only the shown state follows it */
  readonly slipWaiting: boolean
  readonly currency: string
  readonly amountMinor: bigint
  readonly paidMinor: bigint
  readonly keptMinor?: bigint | null
  readonly remainingMinor: bigint
  readonly livemode: boolean | null
  readonly environment: SettlementEnvironment
  readonly expiresAtIso: string
  readonly expiresAtDisplay: string
  readonly createdAtIso: string | null
  readonly sentAtIso: string | null
  readonly viewedAtIso: string | null
  readonly statusChangedAtIso: string | null
  readonly statusChangedAtDisplay: string
  readonly noteDisplay: string
  readonly linkAttributes: NormalizedPaymentLinkAttributes
}

export interface PaymentRequestDetailSnapshotInput {
  readonly b007Connected?: boolean
  readonly b007RestrictionReason?: string | null
  readonly b008Connected?: boolean
  readonly detailEndpointConnected?: boolean
  readonly viewerRole?: string | null
  readonly paymentRequest?: PaymentRequestDetailItemInput | null
  readonly reconciliation?: { readonly submittedSlipCount?: number; readonly keptMinor?: string } | null
  readonly events?: readonly PaymentRequestEventInput[]
}

export interface NormalizedPaymentRequestDetailSnapshot {
  readonly b007Connected: boolean
  readonly b007RestrictionReason: string | null
  readonly b008Connected: boolean
  readonly detailEndpointConnected: boolean
  readonly viewerRole: ViewerRole
  readonly paymentRequest: NormalizedPaymentRequestDetailItem | null
  readonly events: readonly NormalizedPaymentRequestEvent[]
}

const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])

const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

const ZH_CN_CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  CNY: '¥',
  RMB: '¥',
  USD: 'US$',
  EUR: '€',
  GBP: '£',
  HKD: 'HK$',
  JPY: 'JP¥',
  SGD: 'S$',
  AUD: 'A$',
  CAD: 'CA$',
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIGNED_INTEGER_RE = /^-?\d+$/
const UNSIGNED_MAJOR_RE = /^(?:0|[1-9]\d{0,18})(?:\.(\d+))?$/
const TOTP_SIX_DIGITS_RE = /^\d{6}$/
const BANK_REF_RE = /^[A-Za-z0-9][A-Za-z0-9_/-]{4,63}$/

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function clampBigIntUpper(value: bigint, ceiling: bigint): bigint {
  if (value > ceiling) return ceiling
  return value
}

function groupDigitsWithCommas(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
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

export function buildScopeHashKey(tenantId: string, userId: string, requestId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}:${userId}:${requestId}:${locale}`)}`
}

export function normalizeCurrencyCode(raw?: string): string {
  const upper = (raw ?? '').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(upper) ? upper : 'USD'
}

export function getCurrencyExponent(currency: string): number {
  const code = normalizeCurrencyCode(currency)
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3
  return 2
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

export function toMinorBigInt(raw: bigint | number | string | null | undefined): bigint {
  const signed = toSignedMinorBigInt(raw)
  return signed < 0n ? 0n : signed
}

export function parseMajorToMinorBigInt(raw: string, currency: string = 'USD'): MinorAmountParseResult {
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

  const exponent = getCurrencyExponent(currency)
  const fracPart = matched[1] ?? ''
  if (exponent === 0 && fracPart.length > 0) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  if (fracPart.length > exponent) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }

  const dotIdx = trimmed.indexOf('.')
  const intText = dotIdx >= 0 ? trimmed.slice(0, dotIdx) : trimmed
  const paddedFrac = fracPart.padEnd(exponent, '0')
  const scale = 10n ** BigInt(exponent)
  const minor = BigInt(intText) * scale + (paddedFrac.length > 0 ? BigInt(paddedFrac) : 0n)

  if (minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (minor > MAX_PAYMENT_MINOR_UNITS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, minor }
}

export function formatMinorToPlainMajor(minor: bigint | number | string, currency: string = 'USD'): string {
  const code = normalizeCurrencyCode(currency)
  const clamped = toMinorBigInt(minor)
  const exponent = getCurrencyExponent(code)
  if (exponent === 0) {
    return clamped.toString()
  }
  const scale = 10n ** BigInt(exponent)
  const major = clamped / scale
  const fraction = (clamped % scale).toString().padStart(exponent, '0')
  return `${major.toString()}.${fraction}`
}

export function formatLocalizedMinorAmount(minor: bigint | number | string, currency: string, locale: EnabledAdminLocale): string {
  const code = normalizeCurrencyCode(currency)
  const signed = toSignedMinorBigInt(minor)
  const negative = signed < 0n
  const unsigned = negative ? -signed : signed
  const exponent = getCurrencyExponent(code)

  let formattedDigits: string
  if (exponent === 0) {
    formattedDigits = groupDigitsWithCommas(unsigned.toString())
  } else {
    const scale = 10n ** BigInt(exponent)
    const major = unsigned / scale
    const fraction = (unsigned % scale).toString().padStart(exponent, '0')
    formattedDigits = `${groupDigitsWithCommas(major.toString())}.${fraction}`
  }

  const signPrefix = negative ? '-' : ''
  if (locale === 'zh-CN') {
    const symbol = ZH_CN_CURRENCY_SYMBOLS[code]
    if (symbol) {
      return `${signPrefix}${symbol}${formattedDigits}`
    }
  }
  return `${code} ${signPrefix}${formattedDigits}`
}

export function formatUtcDisplay(iso: string | null | undefined): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return redactRawUuids(iso)
  const yyyy = d.getUTCFullYear()
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const min = String(d.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}

export function validateOx01TotpCode(
  raw: string,
): { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'EMPTY' }
  }
  if (!TOTP_SIX_DIGITS_RE.test(trimmed)) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }
  return { ok: true, code: trimmed }
}

export function isValidBankReference(raw: string): boolean {
  return BANK_REF_RE.test(raw.trim())
}

export function normalizeViewerRole(raw?: string | null): ViewerRole {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper === 'OWNER') return 'OWNER'
  if (upper === 'ADMIN') return 'ADMIN'
  if (upper === 'EDITOR') return 'EDITOR'
  if (upper === 'SALES') return 'SALES'
  if (upper === 'FINANCE') return 'FINANCE'
  if (upper === 'VIEWER') return 'VIEWER'
  return 'FINANCE'
}

export function isFinanceCapableRole(role?: string | null): boolean {
  const normalized = normalizeViewerRole(role)
  return normalized === 'OWNER' || normalized === 'ADMIN' || normalized === 'FINANCE'
}

export function canMutatePaymentRequestRole(role?: string | null): boolean {
  const normalized = normalizeViewerRole(role)
  return normalized === 'OWNER' || normalized === 'ADMIN' || normalized === 'FINANCE' || normalized === 'SALES'
}

export function normalizeLifecycleStatus(rawStatus: string, amountMinor: bigint, paidMinor: bigint): PaymentRequestLifecycleStatus {
  const upper = rawStatus.trim().toUpperCase()
  if (upper === 'CANCELLED' || upper === 'CANCELED') return 'CANCELLED'
  if (upper === 'EXPIRED') return 'EXPIRED'
  if (upper === 'REFUNDED') return 'REFUNDED'
  if (upper === 'DISPUTED') return 'DISPUTED'
  if (upper === 'FAILED') return 'FAILED'
  if (upper === 'PARTIAL_PAID' || upper === 'PARTIALLY_PAID') return 'PARTIAL_PAID'
  if (upper === 'SUCCEEDED' || upper === 'PAID') {
    if (amountMinor > 0n && paidMinor > 0n && paidMinor < amountMinor) {
      return 'PARTIAL_PAID'
    }
    return 'SUCCEEDED'
  }
  if (paidMinor > 0n && amountMinor > 0n && paidMinor < amountMinor) {
    return 'PARTIAL_PAID'
  }
  if (upper === 'PROCESSING') return 'PROCESSING'
  return 'PENDING'
}

export function isTerminalPaymentStatus(status: string): boolean {
  const upper = status.trim().toUpperCase()
  return upper === 'SUCCEEDED' || upper === 'PAID' || upper === 'CANCELLED' || upper === 'CANCELED' || upper === 'EXPIRED' || upper === 'REFUNDED'
}

export function resolveSettlementEnvironment(method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK', livemode: boolean | null | undefined): SettlementEnvironment {
  if (method === 'PSP') {
    return livemode === true ? 'PSP_LIVE' : 'PSP_SANDBOX'
  }
  return 'OFFLINE_MANUAL'
}

export function derivePaymentTimelineSteps(input: {
  readonly status: string
  readonly amountMinor: bigint
  readonly paidMinor?: bigint
  readonly createdAtIso?: string | null
  readonly sentAtIso?: string | null
  readonly viewedAtIso?: string | null
  readonly statusChangedAtIso?: string | null
}): readonly DerivedTimelineStep[] {
  const paidMinor = input.paidMinor ?? 0n
  const status = normalizeLifecycleStatus(input.status, input.amountMinor, paidMinor)
  const createdTime = input.createdAtIso ? formatUtcDisplay(input.createdAtIso) : null
  const sentTime = input.sentAtIso ? formatUtcDisplay(input.sentAtIso) : null
  const viewedTime = input.viewedAtIso ? formatUtcDisplay(input.viewedAtIso) : null
  const terminalTime = input.statusChangedAtIso ? formatUtcDisplay(input.statusChangedAtIso) : null

  if (status === 'CANCELLED') {
    return [
      { step: 'CREATED', state: 'completed', timestampDisplay: createdTime },
      { step: 'SENT', state: sentTime ? 'completed' : 'upcoming', timestampDisplay: sentTime },
      { step: 'VIEWED', state: viewedTime ? 'completed' : 'upcoming', timestampDisplay: viewedTime },
      { step: 'CANCELLED', state: 'terminal-danger', timestampDisplay: terminalTime },
    ]
  }

  if (status === 'EXPIRED') {
    return [
      { step: 'CREATED', state: 'completed', timestampDisplay: createdTime },
      { step: 'SENT', state: sentTime ? 'completed' : 'upcoming', timestampDisplay: sentTime },
      { step: 'VIEWED', state: viewedTime ? 'completed' : 'upcoming', timestampDisplay: viewedTime },
      { step: 'EXPIRED', state: 'terminal-warn', timestampDisplay: terminalTime },
    ]
  }

  if (status === 'PARTIAL_PAID') {
    return [
      { step: 'CREATED', state: 'completed', timestampDisplay: createdTime },
      { step: 'SENT', state: 'completed', timestampDisplay: sentTime },
      { step: 'VIEWED', state: 'completed', timestampDisplay: viewedTime },
      { step: 'PARTIAL_PAID', state: 'current', timestampDisplay: terminalTime },
    ]
  }

  if (status === 'SUCCEEDED' || status === 'REFUNDED' || status === 'DISPUTED') {
    return [
      { step: 'CREATED', state: 'completed', timestampDisplay: createdTime },
      { step: 'SENT', state: 'completed', timestampDisplay: sentTime },
      { step: 'VIEWED', state: 'completed', timestampDisplay: viewedTime },
      { step: 'PAID', state: 'completed', timestampDisplay: terminalTime },
    ]
  }

  const hasSent = Boolean(input.sentAtIso || input.viewedAtIso)
  const hasViewed = Boolean(input.viewedAtIso)

  return [
    { step: 'CREATED', state: 'completed', timestampDisplay: createdTime },
    { step: 'SENT', state: hasSent ? 'completed' : 'current', timestampDisplay: sentTime },
    { step: 'VIEWED', state: hasViewed ? 'completed' : hasSent ? 'current' : 'upcoming', timestampDisplay: viewedTime },
    { step: 'PAID', state: hasViewed ? 'current' : 'upcoming', timestampDisplay: null },
  ]
}

export function evaluatePaymentRequestActionGates(params: {
  readonly role?: string | null
  readonly status: string
  readonly method?: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly b007Connected: boolean
  readonly b008Connected: boolean
  readonly checkoutUrl?: string
}): Readonly<Record<PaymentRequestAction, ActionGateEvaluation>> {
  const canMutate = canMutatePaymentRequestRole(params.role)
  // recording money as received is `payment.reconcile`: owner and finance, not an administrator
  const canReconcile = ['OWNER', 'FINANCE'].includes(normalizeViewerRole(params.role))
  const terminal = isTerminalPaymentStatus(params.status)

  const evaluateStandardWrite = (action: 'share' | 'remind' | 'edit' | 'cancel'): ActionGateEvaluation => {
    if (!canMutate) {
      return { allowed: false, reasonCode: 'ROLE_READ_ONLY' }
    }
    // 收款通道限制只针对在线 PSP；银行转账与支付链接不依赖支付服务商。
    if ((action === 'share' || action === 'remind') && !params.b007Connected && (params.method ?? 'PSP') === 'PSP') {
      return { allowed: false, reasonCode: 'RD26_CHANNEL_RESTRICTED' }
    }
    if (action === 'remind' && !params.b008Connected) {
      return { allowed: false, reasonCode: 'B008_EMAIL_UNCONNECTED' }
    }
    if (terminal) {
      return { allowed: false, reasonCode: 'TERMINAL_STATUS' }
    }
    return { allowed: true, reasonCode: 'OK' }
  }

  const evaluateOffline = (): ActionGateEvaluation => {
    if (!canReconcile) {
      return { allowed: false, reasonCode: 'ROLE_FINANCE_REQUIRED' }
    }
    if (terminal) {
      return { allowed: false, reasonCode: 'TERMINAL_STATUS' }
    }
    return { allowed: true, reasonCode: 'OK' }
  }

  return {
    copy: params.checkoutUrl === '' ? { allowed: false, reasonCode: 'NO_CHECKOUT_URL' } : { allowed: true, reasonCode: 'OK' },
    share: evaluateStandardWrite('share'),
    remind: evaluateStandardWrite('remind'),
    edit: evaluateStandardWrite('edit'),
    offline: evaluateOffline(),
    cancel: evaluateStandardWrite('cancel'),
  }
}

function normalizeMilestoneKind(raw?: string | null): 'SAMPLE_FEE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM' {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper === 'SAMPLE_FEE' || upper === 'SAMPLE') return 'SAMPLE_FEE'
  if (upper === 'DEPOSIT') return 'DEPOSIT'
  if (upper === 'BALANCE') return 'BALANCE'
  return 'CUSTOM'
}

export function normalizePaymentRequestDetailSnapshot(
  input: PaymentRequestDetailSnapshotInput | null | undefined,
  fallbackRequestId: string,
): NormalizedPaymentRequestDetailSnapshot {
  const viewerRole = normalizeViewerRole(input?.viewerRole)
  const b007Connected = input?.b007Connected !== false
  const b007RestrictionReason = input?.b007RestrictionReason ? redactRawUuids(input.b007RestrictionReason.trim(), 'PSP') : null
  const b008Connected = input?.b008Connected !== false
  const detailEndpointConnected = input?.detailEndpointConnected !== false

  const rawItem = input?.paymentRequest
  let normalizedItem: NormalizedPaymentRequestDetailItem | null = null

  if (rawItem) {
    const rawId = rawItem.id.trim() || fallbackRequestId
    const shortRef = toShortEntityRef(rawId, 'PRQ')
    const currency = normalizeCurrencyCode(rawItem.currency)
    const amountMinor = toMinorBigInt(rawItem.amountMinor)
    const rawPaid = toMinorBigInt(rawItem.paidMinor)
    const settledStatus = normalizeLifecycleStatus(rawItem.status, amountMinor, rawPaid)
    // Money that went back is no longer received; with nothing left the request reads as refunded
    const keptMinor = input?.reconciliation?.keptMinor === undefined ? null : toMinorBigInt(input.reconciliation.keptMinor)
    const status = keptMinor === 0n && settledStatus === 'SUCCEEDED' ? 'REFUNDED' : settledStatus
    const effectivePaidMinor = keptMinor ?? (status === 'SUCCEEDED' && rawPaid === 0n ? amountMinor : clampBigIntUpper(rawPaid, amountMinor))
    // a request that had money returned is closed: nothing is due on it, as the buyer page says
    const remainingMinor = keptMinor === null && amountMinor > effectivePaidMinor ? amountMinor - effectivePaidMinor : 0n
    const method = rawItem.method === 'BANK_TRANSFER' ? 'BANK_TRANSFER' : rawItem.method === 'PAYMENT_LINK' ? 'PAYMENT_LINK' : 'PSP'
    const livemode = rawItem.livemode ?? null
    const environment = resolveSettlementEnvironment(method, livemode)
    const quoteShortRef = toShortEntityRef(rawItem.quoteId ?? rawItem.quoteNumber ?? rawId, 'QTE')
    const quoteDisplay = rawItem.quoteNumber?.trim() ? redactRawUuids(rawItem.quoteNumber.trim(), 'QTE') : quoteShortRef
    const providerDisplay = redactRawUuids((rawItem.provider ?? rawItem.linkAttributes?.provider ?? method).trim(), 'PSP')

    const rawLink = rawItem.linkAttributes
    // 空串表示库里没有这项；界面显示“未配置”，不补造值。
    const checkoutUrlDisplay = rawLink?.checkoutUrl?.trim() ? redactRawUuids(rawLink.checkoutUrl.trim(), 'PRQ') : ''
    const domainDisplay = rawLink?.domain?.trim() ? redactRawUuids(rawLink.domain.trim(), 'DOM') : ''

    normalizedItem = {
      rawId,
      shortRef,
      quoteShortRef,
      quoteDisplay,
      buyerDisplay: rawItem.buyerName?.trim() ? redactRawUuids(rawItem.buyerName.trim(), 'BYR') : '-',
      buyerEmailDisplay: rawItem.buyerEmail?.trim() ? redactRawUuids(rawItem.buyerEmail.trim(), 'BYR') : '-',
      milestoneSeq: typeof rawItem.milestoneSeq === 'number' && rawItem.milestoneSeq > 0 ? Math.trunc(rawItem.milestoneSeq) : 1,
      milestoneKind: normalizeMilestoneKind(rawItem.milestoneKind),
      labelDisplay: rawItem.label?.trim() ? redactRawUuids(rawItem.label.trim(), 'MLS') : '',
      method,
      providerDisplay,
      status,
      slipWaiting: (input?.reconciliation?.submittedSlipCount ?? 0) > 0,
      currency,
      amountMinor,
      paidMinor: effectivePaidMinor,
      keptMinor,
      remainingMinor,
      livemode,
      environment,
      expiresAtIso: rawItem.expiresAtIso,
      expiresAtDisplay: formatUtcDisplay(rawItem.expiresAtIso),
      createdAtIso: rawItem.createdAtIso ?? null,
      sentAtIso: rawItem.sentAtIso ?? null,
      viewedAtIso: rawItem.viewedAtIso ?? null,
      statusChangedAtIso: rawItem.statusChangedAtIso ?? null,
      statusChangedAtDisplay: formatUtcDisplay(rawItem.statusChangedAtIso ?? rawItem.createdAtIso),
      noteDisplay: rawItem.note?.trim() ? redactRawUuids(rawItem.note.trim(), 'PRQ') : '',
      linkAttributes: {
        checkoutUrl: rawLink?.checkoutUrl?.trim() ? rawLink.checkoutUrl : '',
        checkoutUrlDisplay,
        domainDisplay,
        method: rawLink?.method ?? method,
        providerDisplay: rawLink?.provider?.trim() ? redactRawUuids(rawLink.provider.trim(), 'PSP') : providerDisplay,
        livemode: rawLink?.livemode ?? livemode,
        environment: resolveSettlementEnvironment(rawLink?.method ?? method, rawLink?.livemode ?? livemode),
        transferReferenceDisplay: rawLink?.transferReference?.trim() ? redactRawUuids(rawLink.transferReference.trim(), 'REF') : '',
        idempotencyKeyDisplay: rawLink?.idempotencyKey?.trim() ? redactRawUuids(rawLink.idempotencyKey.trim(), 'IDM') : '-',
        requiresManualRiskReview: Boolean(rawLink?.requiresManualRiskReview),
      },
    }
  }

  const events: NormalizedPaymentRequestEvent[] = (input?.events ?? []).map((evt) => ({
    shortRef: toShortEntityRef(evt.id, 'EVT'),
    type: redactRawUuids(evt.type.trim() || 'payment_request.event', 'EVT'),
    actorDisplay: evt.actorLabel?.trim() ? redactRawUuids(evt.actorLabel.trim(), 'ACT') : '',
    summaryDisplay: evt.summary?.trim() ? redactRawUuids(evt.summary.trim(), 'PRQ') : '',
    occurredAtDisplay: formatUtcDisplay(evt.occurredAtIso),
  }))

  return {
    b007Connected,
    b007RestrictionReason,
    b008Connected,
    detailEndpointConnected,
    viewerRole,
    paymentRequest: normalizedItem,
    events,
  }
}
