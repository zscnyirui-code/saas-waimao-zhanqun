// 钱包充值支付全状态机、内测对公银行转账水单校验与待到账余额隔离纯领域模型（RSC 服务端与客户端同构复用，零客户端指令）。
// 全程采用 BigInt 最小货币单位无损运算（对齐 @platform/core money.ts 币种精度语义），待到账金额（pendingAmountMinor）
// 严禁计入当前可用余额（availableBalanceMinor），并全局拦截 36 位原始 UUID 泄漏。

import { currencyExponent, isWalletCurrency, type WalletCurrency } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import { isBelowMinimumTopup } from '../../../lib/min-topup'
import { unopenedCurrencyOptions, type WalletCurrencyOption } from '../../../lib/wallet-currency-choice'
import type zhMessages from './messages.zh-CN.json'

export type WalletTopupMessages = typeof zhMessages

export const MAX_TOPUP_MINOR_UNITS = 10_000_000_000n // 单笔最小货币单位安全上限
export const MAX_SLIP_SIZE_BYTES = 10 * 1024 * 1024 // 水单附件最大 10MB

export const ACCEPTED_SLIP_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export type AcceptedSlipMimeType = (typeof ACCEPTED_SLIP_MIME_TYPES)[number]

export const TOPUP_METHODS = ['online_qr', 'bank_transfer'] as const
export type TopupPaymentMethod = (typeof TOPUP_METHODS)[number]

export const TOPUP_RECORD_STATUSES = ['scanning', 'succeeded', 'failed', 'pending_settlement'] as const
export type TopupRecordStatus = (typeof TOPUP_RECORD_STATUSES)[number]

export const WALLET_ACTOR_ROLES = ['owner', 'admin', 'finance', 'editor', 'viewer'] as const
export type WalletActorRole = (typeof WALLET_ACTOR_ROLES)[number]

export type EntityRefPrefix = 'TOP' | 'TRF' | 'RCP' | 'ORD' | 'SCP' | 'REF'

export type AmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type AmountParseResult = { readonly ok: true; readonly minor: bigint } | { readonly ok: false; readonly code: AmountParseErrorCode }

export type SlipValidationErrorCode = 'SLIP_REQUIRED' | 'SLIP_EMPTY_FILE' | 'SLIP_INVALID_MIME' | 'SLIP_TOO_LARGE'

export type TopupValidationErrorCode =
  | 'ROLE_FORBIDDEN'
  | 'PSP_UNCONNECTED'
  | 'AMOUNT_EMPTY'
  | 'AMOUNT_INVALID_FORMAT'
  | 'AMOUNT_NON_POSITIVE'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'AMOUNT_BELOW_MINIMUM'
  | 'REMITTANCE_REF_REQUIRED'
  | 'REMITTANCE_REF_INVALID'
  | SlipValidationErrorCode
  | 'SLIP_VIRUS'

export interface SlipFileDescriptor {
  readonly name: string
  readonly type: string
  readonly size: number
}

export interface WalletTopupRecordInput {
  readonly id: string
  readonly method: TopupPaymentMethod
  readonly amountMinor: bigint | number | string
  readonly currency?: WalletCurrency
  readonly status: TopupRecordStatus
  readonly sandbox?: boolean
  readonly createdAt: string
  readonly remittanceRef?: string
  readonly slipFileName?: string
  readonly failureReason?: string
}

export interface NormalizedWalletTopupRecord {
  readonly shortRef: string
  readonly rawTrackId: string
  readonly method: TopupPaymentMethod
  readonly amountMinor: bigint
  readonly currency: WalletCurrency
  readonly status: TopupRecordStatus
  readonly sandbox?: boolean
  readonly createdAt: string
  readonly remittanceRef: string
  readonly slipFileName: string
  readonly failureReason: string
}

export interface WalletTopupBalancesInput {
  readonly availableBalanceMinor?: bigint | number | string
  readonly pendingAmountMinor?: bigint | number | string
  readonly frozenHoldMinor?: bigint | number | string
  readonly currency?: WalletCurrency
}

export interface ComputedWalletTopupBalances {
  readonly currency: WalletCurrency
  readonly availableBalanceMinor: bigint
  readonly pendingAmountMinor: bigint
  readonly frozenHoldMinor: bigint
}

export interface WalletTopupSummaryInput {
  /** Sandbox test credit still inside the available balance */
  readonly sandboxMinor?: bigint
  readonly apiConnected?: boolean
  readonly pspConnected?: boolean
  /** Online topup runs as a SANDBOX test payment: nothing is collected */
  readonly paymentSandbox?: boolean
  /** Online payment runs on the provider's sandbox: no real money */
  readonly providerSandbox?: boolean
  readonly role?: WalletActorRole | string
  readonly currency?: WalletCurrency
  readonly availableBalanceMinor?: bigint | number | string
  readonly pendingAmountMinor?: bigint | number | string
  readonly frozenHoldMinor?: bigint | number | string
  readonly bankAccountConfigured?: boolean
  readonly beneficiaryAccount?: string
  readonly beneficiarySwift?: string
  readonly beneficiaryCurrency?: string
  /** present while there is no wallet: the currency is still to be chosen */
  readonly currencyOptions?: readonly WalletCurrencyOption[]
  readonly remittanceCode?: string
  readonly beneficiaryName?: string
  readonly beneficiaryBank?: string
  readonly beneficiaryAccountMasked?: string
  readonly records?: readonly WalletTopupRecordInput[]
}

export interface NormalizedWalletTopupSnapshot {
  /** Sandbox test credit still inside the available balance */
  readonly sandboxMinor?: bigint
  readonly apiConnected: boolean
  readonly pspConnected: boolean
  readonly paymentSandbox?: boolean
  /** Online payment runs on the provider's sandbox: no real money */
  readonly providerSandbox?: boolean
  readonly role: WalletActorRole
  readonly canSubmitTopup: boolean
  readonly balances: ComputedWalletTopupBalances | null
  readonly bankAccountConfigured: boolean
  readonly beneficiaryAccount?: string
  readonly beneficiarySwift?: string
  readonly beneficiaryCurrency?: string
  /** present while there is no wallet: the currency is still to be chosen */
  readonly currencyOptions?: readonly WalletCurrencyOption[]
  readonly remittanceCode?: string
  readonly beneficiaryName: string
  readonly beneficiaryBank: string
  readonly beneficiaryAccountMasked: string
  readonly records: readonly NormalizedWalletTopupRecord[]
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

export function normalizeActorRole(raw?: string): WalletActorRole {
  const lower = (raw ?? '').trim().toLowerCase()
  if (lower === 'viewer' || lower === 'editor' || lower === 'finance' || lower === 'admin' || lower === 'owner') {
    return lower
  }
  return 'owner'
}

export function canActorSubmitTopup(role: WalletActorRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'finance'
}

export function getPresetTopupTiersMinor(currency: WalletCurrency = 'CNY'): readonly bigint[] {
  const normalized = normalizeWalletCurrency(currency)
  const exp = currencyExponent(normalized)
  if (exp === 0) {
    return [500_000n, 1_000_000n, 3_000_000n, 5_000_000n]
  }
  const scale = pow10BigInt(exp)
  return [500n * scale, 1000n * scale, 3000n * scale, 5000n * scale]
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

export function parseMajorToMinorBigInt(raw: string, currency: WalletCurrency = 'CNY'): AmountParseResult {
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
  if (minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (minor > MAX_TOPUP_MINOR_UNITS) {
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

/**
 * 核心财务红线：待到账金额（pendingAmountMinor）必须单独列示，绝对不得计入当前可用余额（availableBalanceMinor）。
 */
export function computeWalletTopupBalances(input: WalletTopupBalancesInput): ComputedWalletTopupBalances {
  const currency = normalizeWalletCurrency(input.currency)
  const availableBalanceMinor = toMinorUnitsBigInt(input.availableBalanceMinor)
  const pendingAmountMinor = toMinorUnitsBigInt(input.pendingAmountMinor)
  const frozenHoldMinor = toMinorUnitsBigInt(input.frozenHoldMinor)

  return {
    currency,
    availableBalanceMinor,
    pendingAmountMinor,
    frozenHoldMinor,
  }
}

export function isAcceptedSlipMimeType(mime: string): mime is AcceptedSlipMimeType {
  return (ACCEPTED_SLIP_MIME_TYPES as readonly string[]).includes(mime)
}

export function validateSlipAttachment(
  file: SlipFileDescriptor | null | undefined,
):
  | { readonly ok: true; readonly cleanFileName: string; readonly mimeType: AcceptedSlipMimeType; readonly sizeBytes: number }
  | { readonly ok: false; readonly code: SlipValidationErrorCode } {
  if (!file) {
    return { ok: false, code: 'SLIP_REQUIRED' }
  }
  const normalizedMime = file.type.trim().toLowerCase()
  if (!isAcceptedSlipMimeType(normalizedMime)) {
    return { ok: false, code: 'SLIP_INVALID_MIME' }
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, code: 'SLIP_EMPTY_FILE' }
  }
  if (file.size > MAX_SLIP_SIZE_BYTES) {
    return { ok: false, code: 'SLIP_TOO_LARGE' }
  }
  const rawBaseName = file.name.split(/[\\/]/).pop()?.trim() || 'bank-slip'
  const cleanFileName = redactRawUuids(rawBaseName, 'SLP').slice(0, 120)

  return {
    ok: true,
    cleanFileName,
    mimeType: normalizedMime,
    sizeBytes: Math.trunc(file.size),
  }
}

export function validateOnlineTopupInput(params: {
  readonly pspConnected: boolean
  readonly canSubmitTopup: boolean
  readonly amountMajor: string
  readonly currency?: WalletCurrency
}):
  | { readonly ok: true; readonly amountMinor: bigint }
  | { readonly ok: false; readonly errors: Partial<Record<'role' | 'psp' | 'amount', TopupValidationErrorCode>> } {
  const errors: Partial<Record<'role' | 'psp' | 'amount', TopupValidationErrorCode>> = {}

  if (!params.canSubmitTopup) {
    errors.role = 'ROLE_FORBIDDEN'
  }
  if (!params.pspConnected) {
    errors.psp = 'PSP_UNCONNECTED'
  }

  const parsed = parseMajorToMinorBigInt(params.amountMajor, params.currency)
  if (!parsed.ok) {
    if (parsed.code === 'EMPTY') errors.amount = 'AMOUNT_EMPTY'
    else if (parsed.code === 'NON_POSITIVE') errors.amount = 'AMOUNT_NON_POSITIVE'
    else if (parsed.code === 'OUT_OF_RANGE') errors.amount = 'AMOUNT_OUT_OF_RANGE'
    else errors.amount = 'AMOUNT_INVALID_FORMAT'
  } else if (isBelowMinimumTopup(parsed.minor, params.currency ?? 'CNY')) {
    errors.amount = 'AMOUNT_BELOW_MINIMUM'
  }

  if (Object.keys(errors).length > 0 || !parsed.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    amountMinor: parsed.minor,
  }
}

export function validateBankTransferInput(params: {
  readonly canSubmitTopup: boolean
  readonly amountMajor: string
  readonly currency?: WalletCurrency
  readonly remittanceRef: string
  readonly slipFile: SlipFileDescriptor | null | undefined
  readonly note?: string
}):
  | {
      readonly ok: true
      readonly amountMinor: bigint
      readonly cleanRemittanceRef: string
      readonly cleanFileName: string
      readonly mimeType: AcceptedSlipMimeType
      readonly sizeBytes: number
      readonly cleanNote: string
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<'role' | 'amount' | 'remittanceRef' | 'slipFile', TopupValidationErrorCode>>
    } {
  const errors: Partial<Record<'role' | 'amount' | 'remittanceRef' | 'slipFile', TopupValidationErrorCode>> = {}

  if (!params.canSubmitTopup) {
    errors.role = 'ROLE_FORBIDDEN'
  }

  const parsedAmount = parseMajorToMinorBigInt(params.amountMajor, params.currency)
  if (!parsedAmount.ok) {
    if (parsedAmount.code === 'EMPTY') errors.amount = 'AMOUNT_EMPTY'
    else if (parsedAmount.code === 'NON_POSITIVE') errors.amount = 'AMOUNT_NON_POSITIVE'
    else if (parsedAmount.code === 'OUT_OF_RANGE') errors.amount = 'AMOUNT_OUT_OF_RANGE'
    else errors.amount = 'AMOUNT_INVALID_FORMAT'
  } else if (isBelowMinimumTopup(parsedAmount.minor, params.currency ?? 'CNY')) {
    errors.amount = 'AMOUNT_BELOW_MINIMUM'
  }

  const cleanRemittanceRef = redactRawUuids(params.remittanceRef.trim(), 'REF')
  if (cleanRemittanceRef.length === 0) {
    errors.remittanceRef = 'REMITTANCE_REF_REQUIRED'
  } else if (cleanRemittanceRef.length < 4 || cleanRemittanceRef.length > 64) {
    errors.remittanceRef = 'REMITTANCE_REF_INVALID'
  }

  // The file never leaves the device, so none is needed; a chosen one is still checked
  const slipCheck = params.slipFile
    ? validateSlipAttachment(params.slipFile)
    : ({ ok: true, cleanFileName: '', mimeType: '' as AcceptedSlipMimeType, sizeBytes: 0 } as const)
  if (!slipCheck.ok) {
    errors.slipFile = slipCheck.code
  }

  if (Object.keys(errors).length > 0 || !parsedAmount.ok || !slipCheck.ok) {
    return { ok: false, errors }
  }

  const cleanNote = redactRawUuids((params.note ?? '').trim(), 'REF').slice(0, 300)

  return {
    ok: true,
    amountMinor: parsedAmount.minor,
    cleanRemittanceRef,
    cleanFileName: slipCheck.cleanFileName,
    mimeType: slipCheck.mimeType,
    sizeBytes: slipCheck.sizeBytes,
    cleanNote,
  }
}

/**
 * 扫码等待中或支付失败：绝不伪造入账成功，可用余额与待到账金额均保持原值不变。
 */
export function applyOnlineTopupScanningOrFailed(balances: ComputedWalletTopupBalances): ComputedWalletTopupBalances {
  return {
    currency: balances.currency,
    availableBalanceMinor: balances.availableBalanceMinor,
    pendingAmountMinor: balances.pendingAmountMinor,
    frozenHoldMinor: balances.frozenHoldMinor,
  }
}

/**
 * 仅在支付机构真实确认充值成功（succeeded）后，方可将充值金额计入当前可用余额。
 */
export function applyOnlineTopupSettled(balances: ComputedWalletTopupBalances, settledAmountMinor: bigint): ComputedWalletTopupBalances {
  const safeCredit = settledAmountMinor > 0n ? settledAmountMinor : 0n
  return {
    currency: balances.currency,
    availableBalanceMinor: balances.availableBalanceMinor + safeCredit,
    pendingAmountMinor: balances.pendingAmountMinor,
    frozenHoldMinor: balances.frozenHoldMinor,
  }
}

/**
 * 对公银行转账水单提交后进入待到账人工核对队列（pending_settlement）：
 * - 待到账金额（pendingAmountMinor）增加；
 * - 当前可用余额（availableBalanceMinor）严格保持不变！
 */
export function applyBankTransferPendingSettlement(balances: ComputedWalletTopupBalances, transferAmountMinor: bigint): ComputedWalletTopupBalances {
  const safePending = transferAmountMinor > 0n ? transferAmountMinor : 0n
  return {
    currency: balances.currency,
    availableBalanceMinor: balances.availableBalanceMinor,
    pendingAmountMinor: balances.pendingAmountMinor + safePending,
    frozenHoldMinor: balances.frozenHoldMinor,
  }
}

export function normalizeWalletTopupRecord(input: WalletTopupRecordInput, fallbackCurrency: WalletCurrency = 'CNY'): NormalizedWalletTopupRecord {
  const method: TopupPaymentMethod = input.method === 'bank_transfer' ? 'bank_transfer' : 'online_qr'
  const prefix: EntityRefPrefix = method === 'bank_transfer' ? 'TRF' : 'TOP'
  const rawTrackId = input.id.trim() || `${prefix}-000000`
  const shortRef = toShortEntityRef(rawTrackId, prefix)
  const amountMinor = toMinorUnitsBigInt(input.amountMinor)
  const currency = normalizeWalletCurrency(input.currency ?? fallbackCurrency)
  const status: TopupRecordStatus =
    input.status === 'succeeded' || input.status === 'failed' || input.status === 'pending_settlement' ? input.status : 'scanning'
  const createdAt = redactRawUuids(input.createdAt.trim(), 'TIM')
  const remittanceRef = redactRawUuids((input.remittanceRef ?? '').trim(), 'REF')
  const slipFileName = redactRawUuids((input.slipFileName ?? '').trim(), 'SLP')
  const failureReason = redactRawUuids((input.failureReason ?? '').trim(), 'ERR')

  return {
    shortRef,
    rawTrackId,
    method,
    amountMinor,
    currency,
    status,
    ...(input.sandbox ? { sandbox: true } : {}),
    createdAt,
    remittanceRef,
    slipFileName,
    failureReason,
  }
}

export function createUnconnectedTopupSnapshot(): NormalizedWalletTopupSnapshot {
  return {
    apiConnected: false,
    pspConnected: false,
    role: 'owner',
    canSubmitTopup: true,
    balances: null,
    bankAccountConfigured: false,
    beneficiaryName: '',
    beneficiaryBank: '',
    beneficiaryAccountMasked: '',
    records: [],
  }
}

export function normalizeWalletTopupSnapshot(input?: WalletTopupSummaryInput): NormalizedWalletTopupSnapshot {
  if (!input) {
    return createUnconnectedTopupSnapshot()
  }
  const apiConnected = input.apiConnected ?? true
  const pspConnected = Boolean(input.pspConnected)
  const role = normalizeActorRole(input.role)
  const canSubmitTopup = canActorSubmitTopup(role)
  const currency = normalizeWalletCurrency(input.currency)
  const balances = apiConnected
    ? computeWalletTopupBalances({
        availableBalanceMinor: input.availableBalanceMinor ?? 0n,
        pendingAmountMinor: input.pendingAmountMinor ?? 0n,
        frozenHoldMinor: input.frozenHoldMinor ?? 0n,
        currency,
      })
    : null

  const bankAccountConfigured = Boolean(input.bankAccountConfigured)
  const beneficiaryName = redactRawUuids((input.beneficiaryName ?? '').trim(), 'ACC')
  const beneficiaryBank = redactRawUuids((input.beneficiaryBank ?? '').trim(), 'BNK')
  const beneficiaryAccountMasked = redactRawUuids((input.beneficiaryAccountMasked ?? '').trim(), 'ACC')

  return {
    apiConnected,
    pspConnected,
    ...(input.paymentSandbox ? { paymentSandbox: true } : {}),
    ...(input.providerSandbox ? { providerSandbox: true } : {}),
    ...(input.sandboxMinor ? { sandboxMinor: input.sandboxMinor } : {}),
    role,
    canSubmitTopup,
    balances,
    bankAccountConfigured,
    beneficiaryName,
    beneficiaryBank,
    beneficiaryAccountMasked,
    ...(input.beneficiaryAccount ? { beneficiaryAccount: input.beneficiaryAccount } : {}),
    ...(input.beneficiarySwift ? { beneficiarySwift: input.beneficiarySwift } : {}),
    ...(input.beneficiaryCurrency ? { beneficiaryCurrency: input.beneficiaryCurrency } : {}),
    ...(input.currencyOptions ? { currencyOptions: input.currencyOptions } : {}),
    ...(input.remittanceCode ? { remittanceCode: input.remittanceCode } : {}),
    records: (input.records ?? []).map((item) => normalizeWalletTopupRecord(item, currency)),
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

export function parseWalletSummaryApiResponse(raw: unknown): NormalizedWalletTopupSnapshot | null {
  if (!isRecord(raw)) return null

  const apiConnected = raw.apiConnected !== false
  const paymentSandbox = raw.paymentSandbox === true
  const pspConnected = raw.pspConnected === true || paymentSandbox
  const role = typeof raw.role === 'string' ? normalizeActorRole(raw.role) : 'owner'
  const nestedBalance = isRecord(raw.balance) ? raw.balance : null
  const defaultCurrency = 'walletOpened' in raw ? 'USD' : 'CNY'
  const currencyRaw = typeof raw.currency === 'string' ? raw.currency : typeof nestedBalance?.currency === 'string' ? nestedBalance.currency : defaultCurrency
  const currency = normalizeWalletCurrency(currencyRaw)
  const microsScale = pow10BigInt(Math.max(0, 6 - currencyExponent(currency)))
  const microsToMinor = (val: unknown): bigint | undefined => {
    if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) {
      const parsed = BigInt(val.trim())
      return parsed > 0n ? parsed / microsScale : 0n
    }
    return undefined
  }

  const availableRaw =
    readMinorField(raw.availableBalanceMinor) ?? readMinorField(nestedBalance?.availableBalanceMinor) ?? microsToMinor(raw.availableMicros) ?? 0n
  const pendingRaw = readMinorField(raw.pendingAmountMinor) ?? readMinorField(nestedBalance?.pendingAmountMinor) ?? 0n
  const frozenRaw = readMinorField(raw.frozenHoldMinor) ?? readMinorField(nestedBalance?.frozenHoldMinor) ?? microsToMinor(raw.heldMicros) ?? 0n

  const sandboxMinor = microsToMinor(raw.sandboxMicros)
  const records: WalletTopupRecordInput[] = Array.isArray(raw.records)
    ? raw.records.filter(isRecord).map((r, idx) => ({
        id: typeof r.id === 'string' ? r.id : `rec-${String(idx + 1)}`,
        method: r.method === 'bank_transfer' ? 'bank_transfer' : 'online_qr',
        amountMinor: readMinorField(r.amountMinor) ?? 0n,
        currency: typeof r.currency === 'string' ? normalizeWalletCurrency(r.currency) : currency,
        status: r.status === 'succeeded' || r.status === 'failed' || r.status === 'pending_settlement' || r.status === 'scanning' ? r.status : 'scanning',
        ...(r.sandbox === true ? { sandbox: true } : {}),
        createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
        remittanceRef: typeof r.remittanceRef === 'string' ? r.remittanceRef : undefined,
        slipFileName: typeof r.slipFileName === 'string' ? r.slipFileName : undefined,
        failureReason: typeof r.failureReason === 'string' ? r.failureReason : undefined,
      }))
    : []

  return normalizeWalletTopupSnapshot({
    apiConnected,
    pspConnected,
    ...(paymentSandbox ? { paymentSandbox } : {}),
    ...(raw.providerSandbox === true ? { providerSandbox: true } : {}),
    ...(sandboxMinor ? { sandboxMinor } : {}),
    role,
    currency,
    availableBalanceMinor: availableRaw,
    pendingAmountMinor: pendingRaw,
    frozenHoldMinor: frozenRaw,
    bankAccountConfigured: raw.bankAccountConfigured === true,
    beneficiaryName: typeof raw.beneficiaryName === 'string' ? raw.beneficiaryName : undefined,
    beneficiaryBank: typeof raw.beneficiaryBank === 'string' ? raw.beneficiaryBank : undefined,
    beneficiaryAccountMasked: typeof raw.beneficiaryAccountMasked === 'string' ? raw.beneficiaryAccountMasked : undefined,
    beneficiaryAccount: typeof raw.beneficiaryAccount === 'string' ? raw.beneficiaryAccount : undefined,
    beneficiarySwift: typeof raw.beneficiarySwift === 'string' ? raw.beneficiarySwift : undefined,
    beneficiaryCurrency: typeof raw.beneficiaryCurrency === 'string' ? raw.beneficiaryCurrency : undefined,
    currencyOptions: unopenedCurrencyOptions(raw) ?? undefined,
    remittanceCode: typeof raw.remittanceCode === 'string' ? raw.remittanceCode : undefined,
    records,
  })
}
