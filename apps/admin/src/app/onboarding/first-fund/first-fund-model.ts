// RSC-safe 纯领域模型（服务端与客户端同构共享，零客户端边界指令，零硬编码色值）：
// 承载 /onboarding/first-fund 的 BigInt 整数最小货币单位（minor units，零 IEEE-754 浮点误差）预估区间与余额核算、
// @platform/core 支持币种（WALLET_CURRENCIES）首充锁定状态机、对公转账水单证据校验、待人工核对零虚增余额守卫与 36 位 UUID 脱敏。
import { currencyExponent, isWalletCurrency, WALLET_CURRENCIES, type WalletCurrency } from '@platform/core'
import { z } from 'zod'

export const SUPPORTED_FIRST_FUND_CURRENCIES: readonly WalletCurrency[] = WALLET_CURRENCIES

export type FirstFundPanelPhase = 'loading' | 'ready' | 'error'
export type FirstFundTransferPhase = 'idle' | 'evidence_insufficient' | 'pending_review' | 'credited'

export const FIRST_FUND_SLIP_MAX_BYTES = 10 * 1024 * 1024 // 10 MB
export const FIRST_FUND_ALLOWED_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'] as const

const EXTENSION_TO_ALLOWED_MIMES: Readonly<Record<(typeof FIRST_FUND_ALLOWED_EXTENSIONS)[number], readonly string[]>> = {
  '.pdf': ['application/pdf'],
  '.jpg': ['image/jpeg', 'image/jpg'],
  '.jpeg': ['image/jpeg', 'image/jpg'],
  '.png': ['image/png'],
}

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const REMITTANCE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9/_-]{3,63}$/
const INTEGER_STRING_RE = /^\d+$/

// 参考汇率表（1 USD 对应各钱包币种的主单位汇率 × 10_000n 整数分子，全程 BigInt 整数乘除，零浮点）
const FX_SCALE_DENOMINATOR = 10_000n
const USD_TO_CURRENCY_SCALED_RATE: Readonly<Record<WalletCurrency, bigint>> = {
  USD: 10_000n, // 1.0000
  CNY: 72_500n, // 7.2500
  MYR: 44_500n, // 4.4500
  SGD: 13_500n, // 1.3500
  VND: 254_000_000n, // 25,400.0000
}

// 最低单次充值门槛：10 USD（1000 美分）或等值目标币种最小单位；单次安全上限：1,000,000 USD（100,000,000 美分）等值
const MIN_TOPUP_USD_CENTS = 1_000n
const MAX_SINGLE_TOPUP_USD_CENTS = 100_000_000n

const CURRENCY_DISPLAY_PREFIX: Readonly<Record<WalletCurrency, { readonly 'zh-CN': string; readonly en: string }>> = {
  CNY: { 'zh-CN': '¥ ', en: 'CNY ' },
  USD: { 'zh-CN': '$', en: '$' },
  MYR: { 'zh-CN': 'RM ', en: 'MYR ' },
  SGD: { 'zh-CN': 'S$ ', en: 'SGD ' },
  VND: { 'zh-CN': 'VND ', en: 'VND ' },
}

// 6 类核心站点页面首语种基准 Token 区间（全程 BigInt）
const INITIAL_SITE_PAGE_BASE_TOKENS: readonly { readonly weight: bigint; readonly low: bigint; readonly high: bigint }[] = [
  { weight: 1n, low: 2_400n, high: 3_600n }, // home
  { weight: 2n, low: 4_200n, high: 6_800n }, // products
  { weight: 1n, low: 2_000n, high: 3_100n }, // company
  { weight: 1n, low: 1_500n, high: 2_400n }, // certificates
  { weight: 1n, low: 1_800n, high: 2_800n }, // faq
  { weight: 1n, low: 1_100n, high: 1_800n }, // contact
]

function fnv1aShortHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function maxBigInt(left: bigint, right: bigint): bigint {
  if (left >= right) {
    return left
  }
  return right
}

/** 彻底脱敏任意文本中的 36 位内部 UUID，生成确定性短摘要码，确保 DOM textContent 与 innerHTML 零原始 UUID 泄漏 */
export function redactUuidText(input: string | null | undefined, prefix = 'REF'): string {
  if (!input) return ''
  const safePrefix = prefix.trim().toUpperCase() || 'REF'
  return input.replace(UUID_GLOBAL_RE, (matched) => `${safePrefix}-${fnv1aShortHash(matched.toLowerCase())}`).trim()
}

export function normalizeFirstFundCurrency(raw: string | null | undefined, fallback: WalletCurrency = 'CNY'): WalletCurrency {
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  return isWalletCurrency(normalized) ? normalized : fallback
}

function pow10BigInt(exponent: number): bigint {
  return 10n ** BigInt(Math.max(0, Math.trunc(exponent)))
}

function ceilDivBigInt(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) return 0n
  if (numerator <= 0n) return 0n
  return (numerator + denominator - 1n) / denominator
}

/** 将美元美分（USD minor units, 1 USD = 100 cents）通过纯 BigInt 向上取整折算为目标结算币种最小货币单位 */
export function convertUsdCentsToCurrencyMinorBigInt(usdCents: bigint, currency: WalletCurrency): bigint {
  if (usdCents <= 0n) return 0n
  if (currency === 'USD') return usdCents
  const targetScale = pow10BigInt(currencyExponent(currency))
  const fxScaled = USD_TO_CURRENCY_SCALED_RATE[currency]
  const numerator = usdCents * fxScaled * targetScale
  const denominator = 100n * FX_SCALE_DENOMINATOR
  return ceilDivBigInt(numerator, denominator)
}

export function getMinimumTopupMinorBigInt(currency: WalletCurrency): bigint {
  return convertUsdCentsToCurrencyMinorBigInt(MIN_TOPUP_USD_CENTS, currency)
}

export function getMaximumTopupMinorBigInt(currency: WalletCurrency): bigint {
  return convertUsdCentsToCurrencyMinorBigInt(MAX_SINGLE_TOPUP_USD_CENTS, currency)
}

/** 严格将未知非负整数值（bigint / 安全整数 number / 十进制纯数字字符串）解析为 BigInt 最小货币单位 */
export function parseMinorUnitsBigInt(raw: unknown): bigint | null {
  if (typeof raw === 'bigint') {
    return raw >= 0n ? raw : null
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return null
    return BigInt(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!INTEGER_STRING_RE.test(trimmed)) return null
    return BigInt(trimmed)
  }
  return null
}

export type MajorAmountErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'BELOW_MINIMUM' | 'OUT_OF_RANGE'

export type MajorAmountParseResult =
  | { readonly ok: true; readonly minor: bigint }
  | { readonly ok: false; readonly code: MajorAmountErrorCode; readonly minRequiredMinor?: bigint }

/**
 * 将用户填写的主货币单位字符串（如 "199.99" CNY、"19.99" USD、"350000" VND）
 * 全程采用纯字符串拆解 + BigInt 算术无损转换为最小货币单位（minor units），零 parseFloat / Number 浮点误差。
 */
export function parseMajorInputToMinorBigInt(rawMajor: string, currency: WalletCurrency): MajorAmountParseResult {
  const trimmed = rawMajor.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }

  const exp = currencyExponent(currency)
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed)
  if (!match) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }

  const wholeDigits = match[1] ?? '0'
  const fracDigits = match[2] ?? ''
  if (wholeDigits.length > 15) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  if (exp === 0 && fracDigits.length > 0) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  if (fracDigits.length > exp) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }

  const scale = pow10BigInt(exp)
  const wholeBig = BigInt(wholeDigits)
  const fracBig = exp > 0 ? BigInt(fracDigits.padEnd(exp, '0')) : 0n
  const minor = wholeBig * scale + fracBig

  if (minor <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }

  const maxMinor = getMaximumTopupMinorBigInt(currency)
  if (minor > maxMinor) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }

  const minMinor = getMinimumTopupMinorBigInt(currency)
  if (minor < minMinor) {
    return { ok: false, code: 'BELOW_MINIMUM', minRequiredMinor: minMinor }
  }

  return { ok: true, minor }
}

function groupDigitsWithCommas(unsignedDigits: string): string {
  return unsignedDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 将 BigInt 最小货币单位转换为输入框可编辑的纯数字主单位字符串（如 12000n USD -> "120.00"，350000n VND -> "350000"） */
export function formatMinorToPlainMajorInput(amountMinor: bigint, currency: WalletCurrency): string {
  const safe = amountMinor >= 0n ? amountMinor : 0n
  const exp = currencyExponent(currency)
  if (exp === 0) {
    return safe.toString()
  }
  const scale = pow10BigInt(exp)
  const whole = safe / scale
  const rem = safe % scale
  return `${whole.toString()}.${rem.toString().padStart(exp, '0')}`
}

/** 将 BigInt 最小货币单位格式化为带千分位与币种前缀的展示文本（全程整除与取模，零浮点转换） */
export function formatMinorBigInt(amountMinor: bigint, currency: WalletCurrency, locale: 'zh-CN' | 'en'): string {
  const exp = currencyExponent(currency)
  const scale = pow10BigInt(exp)
  const negative = amountMinor < 0n
  const abs = negative ? -amountMinor : amountMinor
  const whole = abs / scale
  const rem = abs % scale
  const groupedWhole = groupDigitsWithCommas(whole.toString())
  const decimalTail = exp > 0 ? `.${rem.toString().padStart(exp, '0')}` : ''
  const sign = negative ? '-' : ''
  const prefix = CURRENCY_DISPLAY_PREFIX[currency][locale]
  return `${prefix}${sign}${groupedWhole}${decimalTail}`
}

/** 将低值～高值 BigInt 预估区间格式化为双语无全角符号污染的区间字符串 */
export function formatMinorRangeBigInt(lowMinor: bigint, highMinor: bigint, currency: WalletCurrency, locale: 'zh-CN' | 'en'): string {
  const lowText = formatMinorBigInt(lowMinor, currency, locale)
  const highText = formatMinorBigInt(highMinor, currency, locale)
  const separator = locale === 'en' ? ' - ' : ' ~ '
  return `${lowText}${separator}${highText}`
}

export function formatTokenCountBigInt(tokens: bigint): string {
  const safe = tokens >= 0n ? tokens : 0n
  return groupDigitsWithCommas(safe.toString())
}

export interface FirstBuildCostEstimate {
  readonly currency: WalletCurrency
  readonly effectiveLocaleCount: number
  readonly totalFactCount: number
  readonly lowTokens: bigint
  readonly highTokens: bigint
  readonly lowUsdMinor: bigint
  readonly highUsdMinor: bigint
  readonly lowMinor: bigint
  readonly highMinor: bigint
  readonly minTopupMinor: bigint
  readonly recommendedTopupMinor: bigint
}

/**
 * 基于站点目标语种数、已确认与待确认事实条数及当前选定/锁定币种，
 * 全程采用 BigInt 整数万分比与最小货币单位计算首轮整站生成预估消耗区间（含 30% 标准公开加价与重试缓冲）。
 */
export function computeFirstBuildEstimateBigInt(input: {
  readonly localeCount: number
  readonly confirmedFactCount: number
  readonly pendingFactCount: number
  readonly currency: WalletCurrency
}): FirstBuildCostEstimate {
  const clampedLocales = Math.max(1, Math.min(20, Math.trunc(input.localeCount || 1)))
  const clampedFacts = Math.max(0, Math.min(500, Math.trunc((input.confirmedFactCount || 0) + (input.pendingFactCount || 0))))

  // 首语种 10_000 bps (1.0x)，每新增 1 个语种递增 6_500 bps (0.65x)
  const localeFactorBps = 10_000n + BigInt(clampedLocales - 1) * 6_500n
  const factBonusBase = BigInt(clampedFacts) * 45n

  let lowTokens = 0n
  let highTokens = 0n
  for (const row of INITIAL_SITE_PAGE_BASE_TOKENS) {
    const pageLow = ceilDivBigInt((row.low + factBonusBase * row.weight) * localeFactorBps, 10_000n)
    const highFactBonus = ceilDivBigInt(factBonusBase * row.weight * 135n, 100n)
    const pageHigh = ceilDivBigInt((row.high + highFactBonus) * localeFactorBps, 10_000n)
    lowTokens += pageLow
    highTokens += pageHigh
  }

  // 标准公布综合模型费率（含 30% 透明加价）：低值按 1.6 美分 / 1,000 Tokens（保底 25 美分），高值按 2.4 美分 / 1,000 Tokens（含重试缓冲）
  const computedLowUsd = ceilDivBigInt(lowTokens * 16n, 10_000n)
  const lowUsdMinor = maxBigInt(computedLowUsd, 25n)
  const computedHighUsd = ceilDivBigInt(highTokens * 24n, 10_000n)
  const highUsdMinor = maxBigInt(computedHighUsd, lowUsdMinor + 20n)

  const lowMinor = convertUsdCentsToCurrencyMinorBigInt(lowUsdMinor, input.currency)
  const rawHighMinor = convertUsdCentsToCurrencyMinorBigInt(highUsdMinor, input.currency)
  const highMinor = maxBigInt(rawHighMinor, lowMinor + pow10BigInt(currencyExponent(input.currency)))

  const minTopupMinor = getMinimumTopupMinorBigInt(input.currency)
  const recommendedTopupMinor = maxBigInt(highMinor, minTopupMinor)

  return {
    currency: input.currency,
    effectiveLocaleCount: clampedLocales,
    totalFactCount: clampedFacts,
    lowTokens,
    highTokens,
    lowUsdMinor,
    highUsdMinor,
    lowMinor,
    highMinor,
    minTopupMinor,
    recommendedTopupMinor,
  }
}

export interface EffectiveCurrencyState {
  readonly effectiveCurrency: WalletCurrency
  readonly isLocked: boolean
  readonly canChangeCurrency: boolean
}

export function resolveEffectiveCurrencyState(input: {
  readonly serverCurrency: WalletCurrency | null
  readonly serverLocked: boolean
  readonly clientLockedCurrency: WalletCurrency | null
  readonly draftCurrency: WalletCurrency
}): EffectiveCurrencyState {
  if (input.serverLocked && input.serverCurrency) {
    return {
      effectiveCurrency: input.serverCurrency,
      isLocked: true,
      canChangeCurrency: false,
    }
  }
  if (input.clientLockedCurrency) {
    return {
      effectiveCurrency: input.clientLockedCurrency,
      isLocked: true,
      canChangeCurrency: false,
    }
  }
  return {
    // 没开钱包时服务端给的币种只是占位，以商户的选择为准
    effectiveCurrency: input.draftCurrency,
    isLocked: false,
    canChangeCurrency: true,
  }
}

export interface TopupChannelAvailability {
  readonly bankTransferEnabled: true
  readonly onlineCardVisible: boolean
  readonly instantQrVisible: boolean
  readonly isPrunedByGateway: boolean
}

/** B-007 诚实通道裁剪：收款网关未接通时仅开放对公银行转账 + 人工财务核对，隐藏未接入的在线卡付与扫码入口 */
export function pruneTopupChannels(input: { readonly onlineGatewayConnected: boolean }): TopupChannelAvailability {
  const connected = Boolean(input.onlineGatewayConnected)
  return {
    bankTransferEnabled: true,
    onlineCardVisible: connected,
    instantQrVisible: connected,
    isPrunedByGateway: !connected,
  }
}

export interface TransferSlipFileCandidate {
  readonly name: string
  readonly size: number
  readonly type: string
}

export type SlipFileErrorCode = 'MISSING_FILE' | 'EMPTY_FILE' | 'FILE_TOO_LARGE' | 'UNSUPPORTED_FILE_TYPE'

export function validateFirstFundSlipFile(
  file: TransferSlipFileCandidate | null | undefined,
): { readonly ok: true } | { readonly ok: false; readonly code: SlipFileErrorCode } {
  if (!file || file.name.trim().length === 0) {
    return { ok: false, code: 'MISSING_FILE' }
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, code: 'EMPTY_FILE' }
  }
  if (file.size > FIRST_FUND_SLIP_MAX_BYTES) {
    return { ok: false, code: 'FILE_TOO_LARGE' }
  }
  const lowerName = file.name.trim().toLowerCase()
  const matchedExt = FIRST_FUND_ALLOWED_EXTENSIONS.find((ext) => lowerName.endsWith(ext))
  if (!matchedExt) {
    return { ok: false, code: 'UNSUPPORTED_FILE_TYPE' }
  }
  const normalizedMime = file.type.trim().toLowerCase()
  const allowedMimes = EXTENSION_TO_ALLOWED_MIMES[matchedExt]
  if (normalizedMime.length > 0 && !allowedMimes.includes(normalizedMime)) {
    return { ok: false, code: 'UNSUPPORTED_FILE_TYPE' }
  }
  return { ok: true }
}

export function validateFirstFundRemittanceRef(
  raw: string,
): { readonly ok: true; readonly value: string; readonly normalizedKey: string } | { readonly ok: false; readonly code: 'EMPTY_REF' | 'INVALID_REF' } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY_REF' }
  }
  if (!REMITTANCE_REF_RE.test(trimmed)) {
    return { ok: false, code: 'INVALID_REF' }
  }
  return {
    ok: true,
    value: redactUuidText(trimmed, 'TXN'),
    normalizedKey: trimmed.toUpperCase(),
  }
}

export interface BankTransferFieldErrors {
  readonly amount?: MajorAmountErrorCode
  readonly payerName?: 'EMPTY_PAYER'
  readonly remittanceRef?: 'EMPTY_REF' | 'INVALID_REF'
  readonly slipFile?: SlipFileErrorCode
  readonly lockAck?: 'ACK_REQUIRED'
}

export type BankTransferValidationResult =
  | {
      readonly ok: true
      readonly amountMinor: bigint
      readonly payerAccountName: string
      readonly remittanceRef: string
      readonly normalizedRef: string
    }
  | {
      readonly ok: false
      readonly isEvidenceInsufficient: true
      readonly errors: BankTransferFieldErrors
    }

export function validateBankTransferEvidence(input: {
  readonly amountRaw: string
  readonly currency: WalletCurrency
  readonly payerAccountNameRaw: string
  readonly remittanceRefRaw: string
  readonly slipFile: TransferSlipFileCandidate | null
  readonly requireLockAck: boolean
  readonly lockAckChecked: boolean
}): BankTransferValidationResult {
  const amountCheck = parseMajorInputToMinorBigInt(input.amountRaw, input.currency)
  const cleanPayer = redactUuidText(input.payerAccountNameRaw.trim(), 'ORG')
  const refCheck = validateFirstFundRemittanceRef(input.remittanceRefRaw)
  // 水单选填；选了文件就随提交上传，这里先按类型和大小提示
  const fileCheck = input.slipFile ? validateFirstFundSlipFile(input.slipFile) : ({ ok: true } as const)

  const errors: {
    amount?: MajorAmountErrorCode
    payerName?: 'EMPTY_PAYER'
    remittanceRef?: 'EMPTY_REF' | 'INVALID_REF'
    slipFile?: SlipFileErrorCode
    lockAck?: 'ACK_REQUIRED'
  } = {}

  if (!amountCheck.ok) {
    errors.amount = amountCheck.code
  }
  if (cleanPayer.length < 2) {
    errors.payerName = 'EMPTY_PAYER'
  }
  if (!refCheck.ok) {
    errors.remittanceRef = refCheck.code
  }
  if (!fileCheck.ok) {
    errors.slipFile = fileCheck.code
  }
  if (input.requireLockAck && !input.lockAckChecked) {
    errors.lockAck = 'ACK_REQUIRED'
  }

  if (Object.keys(errors).length > 0 || !amountCheck.ok || !refCheck.ok) {
    return {
      ok: false,
      isEvidenceInsufficient: true,
      errors,
    }
  }

  return {
    ok: true,
    amountMinor: amountCheck.minor,
    payerAccountName: cleanPayer,
    remittanceRef: refCheck.value,
    normalizedRef: refCheck.normalizedKey,
  }
}

export interface WalletLedgerBalanceSnapshot {
  readonly availableBalanceMinor: bigint
  readonly pendingReviewMinor: bigint
  readonly currency: WalletCurrency
  readonly currencyLocked: boolean
}

/**
 * 核心账本守卫：提交对公水单进入 pending_review（waitfund）待人工核对态时，
 * 绝不虚增当前权威可用余额（availableBalanceMinor 严格保持原值），仅记录待入账核对金额并锁定首充币种。
 */
export function applyPendingTransferToWallet(
  state: WalletLedgerBalanceSnapshot,
  submittedMinor: bigint,
  currency: WalletCurrency,
): WalletLedgerBalanceSnapshot & { readonly currencyLocked: true } {
  const effectiveCurrency = state.currencyLocked ? state.currency : currency
  const safeSubmitted = submittedMinor >= 0n ? submittedMinor : 0n
  return {
    availableBalanceMinor: state.availableBalanceMinor,
    pendingReviewMinor: safeSubmitted,
    currency: effectiveCurrency,
    currencyLocked: true,
  }
}

export function buildDeterministicVoucherRef(normalizedRef: string, prefix: 'SLIP' | 'RCP' = 'SLIP'): string {
  return `${prefix}-${fnv1aShortHash(normalizedRef)}`
}

// ---------------- API 载荷安全解析（Zod + BigInt + UUID 脱敏） ----------------

const onboardingSessionSchema = z.object({
  session: z.object({
    id: z.string().min(1),
    status: z.enum(['IN_PROGRESS', 'COMPLETED']),
    currentStep: z.string().min(1),
    completedSteps: z.array(z.string()),
    siteLocales: z.array(z.string()).optional(),
  }),
})

const onboardingMarketsSchema = z.object({
  session: z
    .object({
      id: z.string().min(1),
      siteLocales: z.array(z.string()),
      defaultLocale: z.string(),
    })
    .nullable(),
})

const merchantFactsCountsSchema = z.object({
  counts: z.object({
    pending: z.number().int().nonnegative(),
    confirmed: z.number().int().nonnegative(),
  }),
})

const minorValueSchema = z.union([z.string(), z.number().int().nonnegative()])

const beneficiarySchema = z.object({
  accountName: z.string().min(1),
  bankName: z.string().min(1),
  accountNumberMasked: z.string().min(1),
  memoCode: z.string().min(1).nullable(),
  swiftBic: z.string().nullable().optional(),
})

const transferRecordSchema = z
  .object({
    receiptId: z.string().min(1).optional(),
    transferId: z.string().min(1).optional(),
    status: z.enum(['pending_review', 'credited', 'PENDING_REVIEW', 'CREDITED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REVERSED', 'REJECTED']),
    currency: z.string().refine(isWalletCurrency),
    amountMinor: minorValueSchema,
    remittanceRef: z.string().min(1),
    payerAccountName: z.string().optional(),
    submittedAtIso: z.string().min(1).optional(),
    submittedAt: z.string().min(1).optional(),
    creditedAtIso: z.string().nullable().optional(),
    creditedAt: z.string().nullable().optional(),
  })
  .refine((val) => Boolean(val.receiptId || val.transferId) && Boolean(val.submittedAtIso || val.submittedAt))

const walletFirstFundSnapshotSchema = z.object({
  currency: z.string().refine(isWalletCurrency).nullable(),
  currencyLocked: z.boolean(),
  availableBalanceMinor: minorValueSchema,
  pendingReviewMinor: minorValueSchema.optional(),
  onlineGatewayConnected: z.boolean().optional(),
  beneficiaryAccount: beneficiarySchema.nullable().optional(),
  latestTransfer: transferRecordSchema.nullable().optional(),
})

const transferSubmitResponseSchema = z.object({
  transfer: transferRecordSchema,
  wallet: z
    .object({
      currency: z.string().refine(isWalletCurrency),
      currencyLocked: z.boolean(),
      availableBalanceMinor: minorValueSchema,
      pendingReviewMinor: minorValueSchema.optional(),
    })
    .optional(),
})

export interface SafeBeneficiaryAccountView {
  readonly accountName: string
  readonly bankName: string
  readonly accountNumberMasked: string
  /** null until the workspace wallet exists */
  readonly memoCode: string | null
  readonly swiftBic: string | null
}

export interface SafeTransferRecordView {
  readonly displayReceiptRef: string
  readonly status: 'pending_review' | 'credited'
  readonly currency: WalletCurrency
  readonly amountMinor: bigint
  readonly remittanceRef: string
  readonly payerAccountName: string | null
  readonly submittedAtDisplay: string
  readonly creditedAtDisplay: string | null
}

export interface SafeFirstFundWalletSnapshot {
  readonly currency: WalletCurrency | null
  readonly currencyLocked: boolean
  readonly availableBalanceMinor: bigint
  readonly pendingReviewMinor: bigint
  readonly onlineGatewayConnected: boolean
  readonly beneficiaryAccount: SafeBeneficiaryAccountView | null
  readonly latestTransfer: SafeTransferRecordView | null
}

function formatIsoTimestampDisplay(rawIso: string | null | undefined): string | null {
  if (!rawIso) return null
  const clean = redactUuidText(rawIso, 'TIM')
  return clean
    .replace('T', ' ')
    .replace(/\.\d{3}Z$/, ' UTC')
    .replace(/Z$/, ' UTC')
}

function toSafeTransferRecordView(raw: z.infer<typeof transferRecordSchema>): SafeTransferRecordView | 'closed_terminal' | null {
  const amountMinor = parseMinorUnitsBigInt(raw.amountMinor)
  if (amountMinor === null) return null
  const upperStatus = raw.status.toUpperCase()
  if (upperStatus !== 'CREDITED' && upperStatus !== 'PENDING_REVIEW') {
    return 'closed_terminal'
  }
  const normalizedStatus: 'pending_review' | 'credited' = upperStatus === 'CREDITED' ? 'credited' : 'pending_review'
  const prefix = normalizedStatus === 'credited' ? 'RCP' : 'SLIP'
  const rawReceiptTrimmed = (raw.receiptId ?? raw.transferId ?? '').trim()
  const redactedReceipt = redactUuidText(rawReceiptTrimmed, prefix)
  const displayReceiptRef = redactedReceipt || buildDeterministicVoucherRef(raw.remittanceRef.toUpperCase(), prefix)
  const submittedRaw = raw.submittedAtIso ?? raw.submittedAt ?? ''
  const creditedRaw = raw.creditedAtIso ?? raw.creditedAt ?? null

  return {
    displayReceiptRef,
    status: normalizedStatus,
    currency: raw.currency,
    amountMinor,
    remittanceRef: redactUuidText(raw.remittanceRef, 'TXN'),
    payerAccountName: raw.payerAccountName ? redactUuidText(raw.payerAccountName, 'ORG') : null,
    submittedAtDisplay: formatIsoTimestampDisplay(submittedRaw) ?? '-',
    creditedAtDisplay: formatIsoTimestampDisplay(creditedRaw) ?? null,
  }
}

export function parseOnboardingEstimateInputs(input: {
  readonly sessionRaw: unknown
  readonly marketsRaw: unknown
  readonly factsRaw: unknown
}): { readonly localeCount: number; readonly confirmedFactCount: number; readonly pendingFactCount: number } | null {
  const sessionParsed = onboardingSessionSchema.safeParse(input.sessionRaw)
  const marketsParsed = onboardingMarketsSchema.safeParse(input.marketsRaw)
  const factsParsed = merchantFactsCountsSchema.safeParse(input.factsRaw)

  if (!sessionParsed.success || !marketsParsed.success || !factsParsed.success) {
    return null
  }

  const locales = marketsParsed.data.session?.siteLocales ?? sessionParsed.data.session.siteLocales ?? ['en']
  const localeCount = Math.max(1, locales.filter((item) => item.trim().length > 0).length)

  return {
    localeCount,
    confirmedFactCount: factsParsed.data.counts.confirmed,
    pendingFactCount: factsParsed.data.counts.pending,
  }
}

export function createDefaultUnconnectedWalletSnapshot(): SafeFirstFundWalletSnapshot {
  return {
    currency: null,
    currencyLocked: false,
    availableBalanceMinor: 0n,
    pendingReviewMinor: 0n,
    onlineGatewayConnected: false,
    beneficiaryAccount: null,
    latestTransfer: null,
  }
}

export function parseFirstFundWalletSnapshot(raw: unknown): SafeFirstFundWalletSnapshot | null {
  const parsed = walletFirstFundSnapshotSchema.safeParse(raw)
  if (!parsed.success) return null

  const availableMinor = parseMinorUnitsBigInt(parsed.data.availableBalanceMinor)
  const pendingMinor = parsed.data.pendingReviewMinor !== undefined ? parseMinorUnitsBigInt(parsed.data.pendingReviewMinor) : 0n
  if (availableMinor === null || pendingMinor === null) return null

  let latestTransfer: SafeTransferRecordView | null = null
  if (parsed.data.latestTransfer) {
    const converted = toSafeTransferRecordView(parsed.data.latestTransfer)
    if (converted === null) return null
    latestTransfer = converted === 'closed_terminal' ? null : converted
  }

  const beneficiary = parsed.data.beneficiaryAccount
    ? {
        accountName: redactUuidText(parsed.data.beneficiaryAccount.accountName, 'ACCT'),
        bankName: redactUuidText(parsed.data.beneficiaryAccount.bankName, 'BANK'),
        accountNumberMasked: redactUuidText(parsed.data.beneficiaryAccount.accountNumberMasked, 'MASK'),
        memoCode: parsed.data.beneficiaryAccount.memoCode === null ? null : redactUuidText(parsed.data.beneficiaryAccount.memoCode, 'MEMO'),
        swiftBic: parsed.data.beneficiaryAccount.swiftBic ?? null,
      }
    : null

  return {
    currency: parsed.data.currency,
    currencyLocked: parsed.data.currencyLocked,
    availableBalanceMinor: availableMinor,
    pendingReviewMinor: pendingMinor,
    onlineGatewayConnected: Boolean(parsed.data.onlineGatewayConnected),
    beneficiaryAccount: beneficiary,
    latestTransfer,
  }
}

export function parseTransferSubmitResponse(raw: unknown): {
  readonly transfer: SafeTransferRecordView
  readonly wallet: {
    readonly currency: WalletCurrency
    readonly currencyLocked: boolean
    readonly availableBalanceMinor: bigint
    readonly pendingReviewMinor: bigint
  } | null
} | null {
  const parsed = transferSubmitResponseSchema.safeParse(raw)
  if (!parsed.success) return null

  const transfer = toSafeTransferRecordView(parsed.data.transfer)
  if (!transfer || transfer === 'closed_terminal') return null

  let wallet: {
    readonly currency: WalletCurrency
    readonly currencyLocked: boolean
    readonly availableBalanceMinor: bigint
    readonly pendingReviewMinor: bigint
  } | null = null

  if (parsed.data.wallet) {
    const avail = parseMinorUnitsBigInt(parsed.data.wallet.availableBalanceMinor)
    const pend = parsed.data.wallet.pendingReviewMinor !== undefined ? parseMinorUnitsBigInt(parsed.data.wallet.pendingReviewMinor) : transfer.amountMinor
    if (avail === null || pend === null) return null
    wallet = {
      currency: parsed.data.wallet.currency,
      currencyLocked: parsed.data.wallet.currencyLocked,
      availableBalanceMinor: avail,
      pendingReviewMinor: pend,
    }
  }

  return { transfer, wallet }
}
