// 商户钱包概览、对公转账凭证三态回执与版本化价目表纯同构领域模型（无客户端指令，供 RSC 与客户端组件共享）。
// 全链路采用 BigInt 最小货币单位整数运算与字符串分组格式化，彻底杜绝 IEEE-754 浮点误差，并对 36 位原始 UUID 全量脱敏。

import type { EnabledAdminLocale } from '@platform/i18n'
import { isBelowMinimumTopup } from '../../../lib/min-topup'

export const WALLET_TRANSFER_SLIP_ENDPOINTS = {
  summary: '/api/wallet/summary',
  rates: '/api/wallet/rates',
  transferSlips: '/api/wallet/transfer-slips',
} as const

export const SUPPORTED_WALLET_CURRENCIES = ['CNY', 'USD', 'MYR', 'SGD', 'VND'] as const
export type WalletCurrency = (typeof SUPPORTED_WALLET_CURRENCIES)[number]

export type WalletActorRole = 'owner' | 'finance' | 'admin' | 'editor' | 'sales' | 'viewer'
export const TRANSFER_SLIP_SUBMITTER_ROLES: readonly WalletActorRole[] = ['owner', 'finance'] as const

export const TRANSFER_SLIP_MAX_FILE_BYTES = 10 * 1024 * 1024
export const TRANSFER_SLIP_ALLOWED_MIME_TYPES = ['application/pdf', 'image/png', 'image/jpeg'] as const
export const TRANSFER_SLIP_ALLOWED_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg'] as const

export type UnconnectedReasonCode = 'NO_WALLET' | 'NOT_CONNECTED' | 'HTTP_404' | 'HTTP_501' | 'HTTP_503'
export type WalletRefPrefix = 'ORG' | 'ACT' | 'SLP' | 'LED' | 'RAT' | 'REF'
export type TransferSlipFieldKey = 'amountMajor' | 'payerAccountName' | 'slipReferenceNo' | 'voucherFile'

export interface WalletTransferAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly actorRole: WalletActorRole
  readonly scopeKey: string
}

export interface TransferSlipFileCandidate {
  readonly name: string
  readonly size: number
  readonly type: string
  readonly rawFile?: Blob | null
}

export interface TransferSlipDraftInput {
  readonly amountMajor: string
  readonly currency: WalletCurrency
  readonly payerAccountName: string
  readonly slipReferenceNo: string
  readonly voucherFile: TransferSlipFileCandidate | null
  readonly voucherCode?: string
}

export interface ValidatedTransferSlipPayload {
  readonly amountMinor: bigint
  readonly amountMinorString: string
  readonly normalizedMajor: string
  readonly currency: WalletCurrency
  readonly payerAccountName: string
  readonly slipReferenceNo: string
  readonly normalizedSlipRef: string
  readonly fileName: string
  readonly fileMimeType: string
  readonly fileSizeBytes: number
  readonly voucherCode: string
}

export type WalletSummarySnapshot =
  | {
      readonly status: 'ready'
      readonly currency: WalletCurrency
      readonly availableMinor: bigint
      /** The exact figures behind the minor ones, shown when given */
      readonly availableMicros?: string
      readonly monthlyUsedMicros?: string
      readonly frozenMinor: bigint
      readonly monthlyUsedMinor: bigint
      readonly actorRole: WalletActorRole | null
      readonly updatedAtIso: string | null
    }
  | {
      readonly status: 'unconnected'
      readonly reasonCode: UnconnectedReasonCode
      readonly actorRole: WalletActorRole | null
    }
  | {
      readonly status: 'forbidden'
      readonly actorRole: WalletActorRole
    }
  | {
      readonly status: 'error'
      readonly actorRole: WalletActorRole | null
    }

export interface WalletRateRow {
  readonly rowId: string
  readonly category: string
  readonly billingUnit: string
  readonly currency: WalletCurrency
  readonly unitPriceMinor: bigint
  readonly priceScale: 2 | 4
  readonly effectiveFromIso: string
}

export interface WalletRateSchedule {
  readonly version: string
  readonly effectiveFromIso: string
  readonly isActive: boolean
  readonly rows: readonly WalletRateRow[]
}

export type WalletRatesSnapshot =
  | { readonly status: 'ready'; readonly schedules: readonly WalletRateSchedule[] }
  | { readonly status: 'unconnected'; readonly reasonCode: UnconnectedReasonCode }
  | { readonly status: 'error' }

export type TransferSlipReceipt =
  | {
      readonly state: 'pending'
      readonly receiptRef: string
      readonly slipReferenceNo: string
      readonly currency: WalletCurrency
      readonly submittedAmountMinor: bigint
      readonly payerAccountName: string
      readonly reviewSlaHours: number
      readonly submittedAtIso: string | null
    }
  | {
      readonly state: 'duplicate'
      readonly slipReferenceNo: string
      readonly originalRecordRef: string
      readonly originalRecordAnchor: string
      readonly currency: WalletCurrency
      readonly submittedAmountMinor: bigint
      readonly originalSubmittedAtIso: string | null
      readonly slipKeptFirst?: boolean
      readonly amountDiffers?: boolean
    }
  | {
      readonly state: 'matched'
      readonly receiptRef: string
      readonly slipReferenceNo: string
      readonly ledgerEntryNo: string
      readonly currency: WalletCurrency
      readonly creditedAmountMinor: bigint
      readonly creditedAtIso: string
    }

export type TransferSlipSubmitOutcome =
  | { readonly ok: true; readonly receipt: TransferSlipReceipt }
  | { readonly ok: false; readonly reason: 'FORBIDDEN' | 'UNCONNECTED' | 'SERVER_ERROR' | 'FILE_REFUSED' | 'VIRUS_FOUND' }

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
// 采用去除了易混字符 0 / O / 1 / I 的 32 字符财务短码字母表，同时避免未连接态短码误出数字 0。
const SAFE_SHORT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function safeShortCode(seed: string): string {
  let h1 = 2166136261
  let h2 = 16777619
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 16777619)
    h2 ^= ch + i
    h2 = Math.imul(h2, 2246822519)
  }
  let u1 = h1 >>> 0
  let u2 = h2 >>> 0
  let out = ''
  for (let idx = 0; idx < 6; idx += 1) {
    const mixed = idx < 3 ? u1 : u2
    out += SAFE_SHORT_ALPHABET[mixed % SAFE_SHORT_ALPHABET.length] ?? 'A'
    if (idx < 3) u1 = Math.floor(u1 / 32)
    else u2 = Math.floor(u2 / 32)
  }
  return out
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function toShortWalletRef(rawId: string, prefix: WalletRefPrefix = 'SLP'): string {
  const trimmed = rawId.trim()
  if (trimmed.length === 0) {
    return `${prefix}-${safeShortCode(`${prefix}:empty`)}`
  }
  if (!containsRawUuid(trimmed) && /^[A-Z][A-Z2-9_-]{2,27}$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  return `${prefix}-${safeShortCode(trimmed.toLowerCase())}`
}

export function redactRawUuids(value: string, prefix: WalletRefPrefix = 'REF'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${prefix}-${safeShortCode(matched.toLowerCase())}`)
}

export function parseWalletCurrency(raw: unknown, fallback: WalletCurrency = 'CNY'): WalletCurrency {
  if (typeof raw !== 'string') return fallback
  const upper = raw.trim().toUpperCase()
  if (upper === 'CNY' || upper === 'USD' || upper === 'MYR' || upper === 'SGD' || upper === 'VND') return upper
  return fallback
}

export function parseWalletActorRole(raw: unknown, fallback: WalletActorRole = 'owner'): WalletActorRole {
  if (typeof raw !== 'string') return fallback
  const lower = raw.trim().toLowerCase()
  if (lower === 'owner' || lower === 'finance' || lower === 'admin' || lower === 'editor' || lower === 'sales' || lower === 'viewer') {
    return lower
  }
  return fallback
}

export function canSubmitTransferSlip(role: WalletActorRole, forbiddenByServer = false): boolean {
  if (forbiddenByServer) return false
  return role === 'owner' || role === 'finance'
}

export function buildWalletTransferAccountSummary(input: {
  readonly rawTenantId: string
  readonly rawUserId: string
  readonly actorRole?: WalletActorRole
  readonly locale?: string
}): WalletTransferAccountSummary {
  const actorRole = input.actorRole ?? 'owner'
  const locale = input.locale ?? 'zh-CN'
  return {
    workspaceShortRef: toShortWalletRef(input.rawTenantId, 'ORG'),
    accountShortRef: toShortWalletRef(input.rawUserId, 'ACT'),
    actorRole,
    scopeKey: `WLT-${safeShortCode(`${input.rawTenantId}:${input.rawUserId}:${actorRole}:${locale}`)}`,
  }
}

export function parseMinorUnitsBigInt(raw: unknown): bigint | null {
  if (typeof raw === 'bigint') {
    return raw >= 0n ? raw : null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^\d+$/.test(trimmed)) return null
    return BigInt(trimmed)
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return null
    return BigInt(raw)
  }
  return null
}

function groupBigIntDigits(nonNegativeWhole: bigint): string {
  return nonNegativeWhole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function formatScaledMinorBigInt(minor: bigint, currency: WalletCurrency, locale: EnabledAdminLocale, scale: 0 | 2 | 4 = 2): string {
  const isNegative = minor < 0n
  const absMinor = isNegative ? -minor : minor
  const sign = isNegative ? '-' : ''
  if (scale === 0) {
    const groupedWhole = groupBigIntDigits(absMinor)
    if (currency === 'CNY') {
      return locale === 'zh-CN' ? `${sign}¥${groupedWhole}` : `${sign}CNY ${groupedWhole}`
    }
    return `${sign}${currency} ${groupedWhole}`
  }
  const divisor = scale === 4 ? 10000n : 100n
  const fracDigits = scale === 4 ? 4 : 2
  const whole = absMinor / divisor
  const frac = (absMinor % divisor).toString().padStart(fracDigits, '0')
  const grouped = groupBigIntDigits(whole)

  if (currency === 'CNY') {
    return locale === 'zh-CN' ? `${sign}¥${grouped}.${frac}` : `${sign}CNY ${grouped}.${frac}`
  }
  return `${sign}${currency} ${grouped}.${frac}`
}

export function formatMinorUnitsBigInt(minor: bigint, currency: WalletCurrency, locale: EnabledAdminLocale): string {
  return formatScaledMinorBigInt(minor, currency, locale, currency === 'VND' ? 0 : 2)
}

export function parseMajorAmountToMinorBigInt(
  rawInput: string,
  currency: WalletCurrency = 'CNY',
):
  | { readonly ok: true; readonly minor: bigint; readonly normalizedMajor: string }
  | { readonly ok: false; readonly errorCode: 'REQUIRED' | 'INVALID_FORMAT' | 'TOO_MANY_DECIMALS' | 'NON_POSITIVE' } {
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) {
    return { ok: false, errorCode: 'REQUIRED' }
  }
  if (/^-\d+(?:\.\d+)?$/.test(trimmed)) {
    return { ok: false, errorCode: 'NON_POSITIVE' }
  }
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  const parts = trimmed.split('.')
  const wholeRaw = parts[0] ?? '0'
  const fracRaw = parts[1] ?? ''
  if (currency === 'VND') {
    if (parts.length > 1) {
      return { ok: false, errorCode: 'TOO_MANY_DECIMALS' }
    }
    const minorVnd = BigInt(wholeRaw)
    if (minorVnd <= 0n) {
      return { ok: false, errorCode: 'NON_POSITIVE' }
    }
    return {
      ok: true,
      minor: minorVnd,
      normalizedMajor: minorVnd.toString(),
    }
  }
  if (fracRaw.length > 2) {
    return { ok: false, errorCode: 'TOO_MANY_DECIMALS' }
  }
  const normalizedWhole = BigInt(wholeRaw)
  const paddedFrac = fracRaw.padEnd(2, '0')
  const minor = normalizedWhole * 100n + BigInt(paddedFrac)
  if (minor <= 0n) {
    return { ok: false, errorCode: 'NON_POSITIVE' }
  }
  return {
    ok: true,
    minor,
    normalizedMajor: `${normalizedWhole.toString()}.${paddedFrac}`,
  }
}

export function validateTransferSlipFile(
  file: TransferSlipFileCandidate | null | undefined,
):
  | { readonly ok: true; readonly fileName: string; readonly mimeType: string; readonly sizeBytes: number }
  | { readonly ok: false; readonly errorCode: 'FILE_REQUIRED' | 'EMPTY_FILE' | 'UNSUPPORTED_FILE_TYPE' | 'FILE_TOO_LARGE' } {
  if (!file || typeof file.name !== 'string' || file.name.trim().length === 0) {
    return { ok: false, errorCode: 'FILE_REQUIRED' }
  }
  if (typeof file.size !== 'number' || !Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, errorCode: 'EMPTY_FILE' }
  }

  const trimmedName = file.name.trim()
  const lowerName = trimmedName.toLowerCase()
  const lowerMime = (file.type ?? '').trim().toLowerCase()

  let expectedMime: (typeof TRANSFER_SLIP_ALLOWED_MIME_TYPES)[number] | null = null
  if (lowerName.endsWith('.pdf')) {
    if (lowerMime === '' || lowerMime === 'application/pdf') expectedMime = 'application/pdf'
  } else if (lowerName.endsWith('.png')) {
    if (lowerMime === '' || lowerMime === 'image/png') expectedMime = 'image/png'
  } else if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) {
    if (lowerMime === '' || lowerMime === 'image/jpeg' || lowerMime === 'image/jpg') expectedMime = 'image/jpeg'
  }

  if (!expectedMime) {
    return { ok: false, errorCode: 'UNSUPPORTED_FILE_TYPE' }
  }

  if (file.size > TRANSFER_SLIP_MAX_FILE_BYTES) {
    return { ok: false, errorCode: 'FILE_TOO_LARGE' }
  }

  return {
    ok: true,
    fileName: redactRawUuids(trimmedName, 'SLP'),
    mimeType: expectedMime,
    sizeBytes: Math.trunc(file.size),
  }
}

export function validateTransferSlipDraft(
  input: TransferSlipDraftInput,
):
  | { readonly ok: true; readonly payload: ValidatedTransferSlipPayload }
  | { readonly ok: false; readonly fieldErrors: Partial<Record<TransferSlipFieldKey, string>> } {
  const fieldErrors: Partial<Record<TransferSlipFieldKey, string>> = {}

  const parsedAmount = parseMajorAmountToMinorBigInt(input.amountMajor, input.currency)
  if (!parsedAmount.ok) {
    fieldErrors.amountMajor = `AMOUNT_${parsedAmount.errorCode}`
  } else if (isBelowMinimumTopup(BigInt(parsedAmount.minor), input.currency)) {
    fieldErrors.amountMajor = 'AMOUNT_BELOW_MINIMUM'
  }

  const payer = redactRawUuids(input.payerAccountName.trim(), 'ORG')
  if (payer.length < 2) {
    fieldErrors.payerAccountName = 'PAYER_REQUIRED'
  } else if (payer.length > 120) {
    fieldErrors.payerAccountName = 'PAYER_TOO_LONG'
  }

  const slipRef = redactRawUuids(input.slipReferenceNo.trim(), 'SLP')
  if (slipRef.length < 4) {
    fieldErrors.slipReferenceNo = 'SLIP_REF_REQUIRED'
  } else if (slipRef.length > 64) {
    fieldErrors.slipReferenceNo = 'SLIP_REF_TOO_LONG'
  }

  const fileCheck = validateTransferSlipFile(input.voucherFile)
  if (!fileCheck.ok) {
    fieldErrors.voucherFile = fileCheck.errorCode
  }

  if (Object.keys(fieldErrors).length > 0 || !parsedAmount.ok || !fileCheck.ok) {
    return { ok: false, fieldErrors }
  }

  const cleanVoucherCode = input.voucherCode ? redactRawUuids(input.voucherCode.trim().slice(0, 64), 'SLP') : ''

  return {
    ok: true,
    payload: {
      amountMinor: parsedAmount.minor,
      amountMinorString: parsedAmount.minor.toString(),
      normalizedMajor: parsedAmount.normalizedMajor,
      currency: parseWalletCurrency(input.currency, 'CNY'),
      payerAccountName: payer,
      slipReferenceNo: slipRef,
      normalizedSlipRef: slipRef.toUpperCase(),
      fileName: fileCheck.fileName,
      fileMimeType: fileCheck.mimeType,
      fileSizeBytes: fileCheck.sizeBytes,
      voucherCode: cleanVoucherCode,
    },
  }
}

export function resolveWalletSummaryFromHttp(httpStatus: number, payload: unknown, fallbackRole: WalletActorRole | null = null): WalletSummarySnapshot {
  const rec = isRecord(payload) ? payload : null
  const rawRole = rec?.actorRole ?? rec?.role
  const resolvedRole = typeof rawRole === 'string' ? parseWalletActorRole(rawRole, fallbackRole ?? 'owner') : fallbackRole

  if (httpStatus === 403) {
    return {
      status: 'forbidden',
      actorRole: resolvedRole && resolvedRole !== 'owner' && resolvedRole !== 'finance' ? resolvedRole : 'viewer',
    }
  }
  if (httpStatus === 404) {
    return { status: 'unconnected', reasonCode: 'HTTP_404', actorRole: resolvedRole }
  }
  if (httpStatus === 501) {
    return { status: 'unconnected', reasonCode: 'HTTP_501', actorRole: resolvedRole }
  }
  if (httpStatus === 503) {
    return { status: 'unconnected', reasonCode: 'HTTP_503', actorRole: resolvedRole }
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { status: 'error', actorRole: resolvedRole }
  }

  if (!rec || rec.connected === false || rec.unconnected === true || rec.status === 'unconnected') {
    return { status: 'unconnected', reasonCode: 'NOT_CONNECTED', actorRole: resolvedRole }
  }

  if (rec.walletOpened === false) {
    return { status: 'unconnected', reasonCode: 'NO_WALLET', actorRole: resolvedRole }
  }

  // 严禁把缺失字段回退为 0n：任意一张卡片金额未就绪即诚实归为 unconnected。
  const availableMinor = parseMinorUnitsBigInt(rec.availableMinor ?? rec.availableBalanceMinor ?? rec.availableCents)
  const frozenMinor = parseMinorUnitsBigInt(rec.frozenMinor ?? rec.taskFrozenMinor ?? rec.frozenInTasksMinor ?? rec.frozenCents)
  const monthlyUsedMinor = parseMinorUnitsBigInt(rec.monthlyUsedMinor ?? rec.usedThisMonthMinor ?? rec.monthSpentMinor ?? rec.monthlyUsedCents)

  if (availableMinor === null || frozenMinor === null || monthlyUsedMinor === null) {
    return { status: 'unconnected', reasonCode: 'NOT_CONNECTED', actorRole: resolvedRole }
  }

  const updatedAtRaw = rec.updatedAt ?? rec.asOf
  const updatedAtIso = typeof updatedAtRaw === 'string' && updatedAtRaw.trim().length > 0 ? updatedAtRaw.trim() : null

  return {
    status: 'ready',
    currency: parseWalletCurrency(rec.currency, 'CNY'),
    availableMinor,
    ...(typeof rec.availableMicros === 'string' ? { availableMicros: rec.availableMicros } : {}),
    ...(typeof rec.monthlyUsedMicros === 'string' ? { monthlyUsedMicros: rec.monthlyUsedMicros } : {}),
    frozenMinor,
    monthlyUsedMinor,
    actorRole: resolvedRole,
    updatedAtIso,
  }
}

function normalizeRateRow(raw: unknown, scheduleEffectiveIso: string, idx: number): WalletRateRow | null {
  if (!isRecord(raw)) return null
  const categoryRaw = typeof raw.category === 'string' ? raw.category.trim() : ''
  const unitRaw = typeof raw.billingUnit === 'string' ? raw.billingUnit.trim() : typeof raw.unit === 'string' ? raw.unit.trim() : ''
  const priceMinor = parseMinorUnitsBigInt(raw.unitPriceMinor ?? raw.priceMinor ?? raw.unitPriceCents)
  if (!categoryRaw || !unitRaw || priceMinor === null) return null

  const scaleRaw = raw.priceScale
  const priceScale: 2 | 4 = scaleRaw === 4 ? 4 : 2
  const effectiveRaw = typeof raw.effectiveFrom === 'string' && raw.effectiveFrom.trim() ? raw.effectiveFrom.trim() : scheduleEffectiveIso
  const rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `${categoryRaw}-${idx}`

  return {
    rowId: toShortWalletRef(rawId, 'RAT'),
    category: redactRawUuids(categoryRaw, 'RAT'),
    billingUnit: redactRawUuids(unitRaw, 'RAT'),
    currency: parseWalletCurrency(raw.currency, 'CNY'),
    unitPriceMinor: priceMinor,
    priceScale,
    effectiveFromIso: effectiveRaw,
  }
}

function normalizeRateSchedule(raw: unknown, idx: number): WalletRateSchedule | null {
  if (!isRecord(raw)) return null
  const versionRaw = typeof raw.version === 'string' ? raw.version.trim() : ''
  if (!versionRaw) return null
  const effectiveIso = typeof raw.effectiveFrom === 'string' && raw.effectiveFrom.trim().length > 0 ? raw.effectiveFrom.trim() : '2026-12-01T00:00:00Z'
  const rawItems = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.rates) ? raw.rates : []
  const rows = rawItems.map((item, itemIdx) => normalizeRateRow(item, effectiveIso, itemIdx)).filter((row): row is WalletRateRow => row !== null)

  if (rows.length === 0) return null

  return {
    version: redactRawUuids(versionRaw, 'RAT'),
    effectiveFromIso: effectiveIso,
    isActive: typeof raw.isActive === 'boolean' ? raw.isActive : idx === 0,
    rows,
  }
}

export function resolveWalletRatesFromHttp(httpStatus: number, payload: unknown): WalletRatesSnapshot {
  if (httpStatus === 404) return { status: 'unconnected', reasonCode: 'HTTP_404' }
  if (httpStatus === 501) return { status: 'unconnected', reasonCode: 'HTTP_501' }
  if (httpStatus === 503) return { status: 'unconnected', reasonCode: 'HTTP_503' }
  if (httpStatus < 200 || httpStatus >= 300) return { status: 'error' }

  const rec = isRecord(payload) ? payload : null
  if (!rec || rec.connected === false || rec.unconnected === true || rec.status === 'unconnected') {
    return { status: 'unconnected', reasonCode: 'NOT_CONNECTED' }
  }

  const rawSchedules = Array.isArray(rec.schedules) ? rec.schedules : typeof rec.version === 'string' ? [rec] : []
  const schedules = rawSchedules.map((item, idx) => normalizeRateSchedule(item, idx)).filter((item): item is WalletRateSchedule => item !== null)

  if (schedules.length === 0) {
    return { status: 'unconnected', reasonCode: 'NOT_CONNECTED' }
  }

  return { status: 'ready', schedules }
}

export function resolveTransferSlipReceiptFromHttp(httpStatus: number, payload: unknown, submitted: ValidatedTransferSlipPayload): TransferSlipSubmitOutcome {
  if (httpStatus === 403) {
    return { ok: false, reason: 'FORBIDDEN' }
  }
  if (httpStatus === 404 || httpStatus === 501 || httpStatus === 503) {
    return { ok: false, reason: 'UNCONNECTED' }
  }

  const rec = isRecord(payload) ? payload : null
  if (rec?.reason === 'virus_found') {
    return { ok: false, reason: 'VIRUS_FOUND' }
  }
  if (httpStatus === 400 || httpStatus === 413) {
    return { ok: false, reason: 'FILE_REFUSED' }
  }
  const rawState = typeof rec?.status === 'string' ? rec.status.trim().toLowerCase() : ''
  const rawCode = typeof rec?.code === 'string' ? rec.code.trim().toUpperCase() : ''

  if (httpStatus === 409 || rawState === 'duplicate' || rawCode === 'DUPLICATE_SLIP') {
    const rawOriginal =
      rec?.originalRecordId ?? rec?.originalRecordRef ?? rec?.originalReceiptId ?? rec?.originalSlipId ?? rec?.receiptId ?? submitted.normalizedSlipRef
    const originalRecordRef = toShortWalletRef(String(rawOriginal), 'SLP')
    const rawSlip = typeof rec?.slipReferenceNo === 'string' && rec.slipReferenceNo.trim() ? rec.slipReferenceNo.trim() : submitted.slipReferenceNo
    const originalSubmittedAtIso = typeof rec?.originalSubmittedAt === 'string' && rec.originalSubmittedAt.trim() ? rec.originalSubmittedAt.trim() : null

    return {
      ok: true,
      receipt: {
        state: 'duplicate',
        slipReferenceNo: redactRawUuids(rawSlip, 'SLP'),
        originalRecordRef,
        originalRecordAnchor: `#slip-record-${originalRecordRef}`,
        currency: parseWalletCurrency(rec?.currency, submitted.currency),
        submittedAmountMinor: submitted.amountMinor,
        originalSubmittedAtIso,
        ...(rec?.slipKeptFirst === true ? { slipKeptFirst: true } : {}),
        ...(rec?.amountDiffers === true ? { amountDiffers: true } : {}),
      },
    }
  }

  if (httpStatus < 200 || httpStatus >= 300 || !rec) {
    return { ok: false, reason: 'SERVER_ERROR' }
  }

  const rawSlip = typeof rec.slipReferenceNo === 'string' && rec.slipReferenceNo.trim() ? rec.slipReferenceNo.trim() : submitted.slipReferenceNo
  const cleanSlipRef = redactRawUuids(rawSlip, 'SLP')
  const rawReceipt = rec.receiptRef ?? rec.receiptId ?? rec.slipId ?? rec.id ?? submitted.normalizedSlipRef
  const receiptRef = toShortWalletRef(String(rawReceipt), 'SLP')
  const currency = parseWalletCurrency(rec.currency, submitted.currency)

  if (rawState === 'matched') {
    const rawLedger = rec.ledgerEntryNo ?? rec.ledgerEntryId ?? rec.ledgerId ?? rec.transactionNo ?? submitted.normalizedSlipRef
    const ledgerEntryNo = toShortWalletRef(String(rawLedger), 'LED')
    const creditedMinor = parseMinorUnitsBigInt(rec.creditedAmountMinor ?? rec.amountMinor ?? rec.creditedCents) ?? submitted.amountMinor
    const creditedAtIso =
      typeof rec.creditedAt === 'string' && rec.creditedAt.trim()
        ? rec.creditedAt.trim()
        : typeof rec.matchedAt === 'string' && rec.matchedAt.trim()
          ? rec.matchedAt.trim()
          : '2026-12-17T00:00:00Z'

    return {
      ok: true,
      receipt: {
        state: 'matched',
        receiptRef,
        slipReferenceNo: cleanSlipRef,
        ledgerEntryNo,
        currency,
        creditedAmountMinor: creditedMinor,
        creditedAtIso,
      },
    }
  }

  const slaRaw = rec.reviewSlaHours
  const reviewSlaHours = typeof slaRaw === 'number' && Number.isFinite(slaRaw) && slaRaw > 0 ? Math.trunc(slaRaw) : 24
  const submittedAtIso = typeof rec.submittedAt === 'string' && rec.submittedAt.trim() ? rec.submittedAt.trim() : null

  return {
    ok: true,
    receipt: {
      state: 'pending',
      receiptRef,
      slipReferenceNo: cleanSlipRef,
      currency,
      submittedAmountMinor: submitted.amountMinor,
      payerAccountName: submitted.payerAccountName,
      reviewSlaHours,
      submittedAtIso,
    },
  }
}

export function formatWalletTimestamp(iso: string | null | undefined, _locale: EnabledAdminLocale): string | null {
  if (!iso || typeof iso !== 'string') return null
  const trimmed = iso.trim()
  if (!trimmed) return null
  const ms = Date.parse(trimmed)
  if (Number.isNaN(ms)) return null
  const d = new Date(ms)
  const yyyy = d.getUTCFullYear()
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const min = String(d.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}
