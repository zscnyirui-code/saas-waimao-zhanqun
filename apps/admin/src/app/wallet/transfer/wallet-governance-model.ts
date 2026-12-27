// 钱包转账水单凭证预检、月度预算冻结与单次超额授权纯领域模型（服务端与客户端同构纯函数，零浏览器副作用）。
// 所有金额均采用整数分（CNY minor units）精确换算与比较，彻底消除 IEEE-754 浮点舍入误差。

import { isWalletCurrency, type WalletCurrency } from '@platform/core'

export const TRANSFER_SLIP_MAX_BYTES = 10 * 1024 * 1024 // 10MB
export const MAX_SINGLE_AMOUNT_CENTS = 10_000_000_000 // ¥ 100,000,000.00 上限保护

export const TRANSFER_SLIP_ALLOWED_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'] as const

const EXTENSION_TO_MIMES: Readonly<Record<(typeof TRANSFER_SLIP_ALLOWED_EXTENSIONS)[number], readonly string[]>> = {
  '.pdf': ['application/pdf'],
  '.jpg': ['image/jpeg', 'image/jpg'],
  '.jpeg': ['image/jpeg', 'image/jpg'],
  '.png': ['image/png'],
}

export type AmountErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE' | 'OUT_OF_RANGE'

export type AmountParseResult = { readonly ok: true; readonly cents: number } | { readonly ok: false; readonly code: AmountErrorCode }

const STRICT_YUAN_PATTERN = /^(?:0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/

/**
 * 将用户输入的人民币元字符串无损换算为整数分（1 元 = 100 分）。
 * 仅采用字符串整数拆解运算，拒绝 <= 0、非数字、科学计数法、负号与超过两位小数。
 */
export function parseCnyYuanToCents(raw: string, currency?: string | null): AmountParseResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  // VND has no minor unit: what is typed is the minor amount
  const wholeOnly = currency === 'VND'
  if (!STRICT_YUAN_PATTERN.test(trimmed) || (wholeOnly && trimmed.includes('.'))) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }

  const [wholePart = '0', fracPart = ''] = trimmed.split('.')
  const wholeInt = Number(wholePart)
  const fracInt = Number(fracPart.padEnd(2, '0'))
  if (!Number.isSafeInteger(wholeInt) || !Number.isSafeInteger(fracInt)) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }

  const cents = wholeOnly ? wholeInt : wholeInt * 100 + fracInt
  if (!Number.isSafeInteger(cents) || cents > MAX_SINGLE_AMOUNT_CENTS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  if (cents <= 0) {
    return { ok: false, code: 'NON_POSITIVE' }
  }

  return { ok: true, cents }
}

/**
 * 将整数分格式化为标准人民币展示字符串（如 1999 -> "¥ 19.99"，0 -> "¥ 0.00"），全程整数整除取模无浮点误差。
 */
export function formatCentsToCny(cents: number): string {
  const safe = Number.isSafeInteger(cents) ? cents : Number.isFinite(cents) ? Math.trunc(cents) : 0
  const negative = safe < 0
  const abs = Math.abs(safe)
  const yuanWhole = Math.floor(abs / 100)
  const remCents = abs % 100
  const signPrefix = negative ? '-' : ''
  return `¥ ${signPrefix}${yuanWhole.toLocaleString('en-US')}.${String(remCents).padStart(2, '0')}`
}

/** 将整数分转换为纯数字元字符串用于输入框回显（如 10000 -> "100.00"）。 */
export function formatCentsToPlainYuan(cents: number): string {
  const safe = Number.isSafeInteger(cents) && cents >= 0 ? cents : 0
  const yuanWhole = Math.floor(safe / 100)
  const remCents = safe % 100
  return `${yuanWhole}.${String(remCents).padStart(2, '0')}`
}

export interface TransferSlipFileCandidate {
  readonly name: string
  readonly size: number
  readonly type: string
}

export type TransferFileErrorCode = 'MISSING_FILE' | 'EMPTY_FILE' | 'FILE_TOO_LARGE' | 'UNSUPPORTED_FILE_TYPE'

export type TransferFileValidationResult = { readonly ok: true } | { readonly ok: false; readonly code: TransferFileErrorCode }

export function validateTransferSlipFile(file: TransferSlipFileCandidate | null | undefined): TransferFileValidationResult {
  if (!file || file.name.trim().length === 0) {
    return { ok: false, code: 'MISSING_FILE' }
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, code: 'EMPTY_FILE' }
  }
  if (file.size > TRANSFER_SLIP_MAX_BYTES) {
    return { ok: false, code: 'FILE_TOO_LARGE' }
  }

  const lowerName = file.name.trim().toLowerCase()
  const matchedExt = TRANSFER_SLIP_ALLOWED_EXTENSIONS.find((ext) => lowerName.endsWith(ext))
  if (!matchedExt) {
    return { ok: false, code: 'UNSUPPORTED_FILE_TYPE' }
  }

  const normalizedMime = file.type.trim().toLowerCase()
  const allowedMimes = EXTENSION_TO_MIMES[matchedExt]
  if (normalizedMime.length > 0 && !allowedMimes.includes(normalizedMime)) {
    return { ok: false, code: 'UNSUPPORTED_FILE_TYPE' }
  }

  return { ok: true }
}

export type RemittanceRefValidationResult =
  | { readonly ok: true; readonly value: string; readonly normalizedKey: string }
  | { readonly ok: false; readonly code: 'EMPTY_REF' | 'INVALID_REF' }

const REMITTANCE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_-]{3,63}$/

export function validateRemittanceRef(raw: string): RemittanceRefValidationResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY_REF' }
  }
  if (!REMITTANCE_REF_PATTERN.test(trimmed)) {
    return { ok: false, code: 'INVALID_REF' }
  }
  return {
    ok: true,
    value: trimmed,
    normalizedKey: trimmed.toUpperCase(),
  }
}

export interface PlatformBeneficiaryAccount {
  readonly accountName: string
  readonly bankName: string
  readonly accountNumberMasked: string
  readonly swiftBic?: string | null
  readonly currency: string
}

export interface TransferSlipReceipt {
  readonly receiptId: string
  readonly remittanceRef: string
  readonly normalizedRef: string
  readonly amountCents: number
  readonly payerAccountName: string
  readonly fileName: string
  readonly fileSize: number
  readonly fileType: string
  readonly submittedAt: string
  readonly verificationState: 'PENDING_FINANCE_REVIEW'
  readonly currency?: WalletCurrency
  readonly attachmentState?: 'NOT_STORED' | 'STORAGE_REFERENCE_RECORDED'
}

// Fail closed on incomplete live responses; never create a local receipt for a live submission.
export function normalizePersistedTransferReceipt(raw: unknown): TransferSlipReceipt | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  if (
    typeof row.transferId !== 'string' ||
    !/^TRF-[0-9A-F]{8}$/.test(row.transferId) ||
    typeof row.currency !== 'string' ||
    !isWalletCurrency(row.currency) ||
    typeof row.amountMinor !== 'string' ||
    !/^[1-9]\d*$/.test(row.amountMinor) ||
    !Number.isSafeInteger(Number(row.amountMinor)) ||
    row.status !== 'PENDING_REVIEW' ||
    typeof row.submittedAt !== 'string' ||
    !Number.isFinite(Date.parse(row.submittedAt)) ||
    (row.remittanceRef !== null && typeof row.remittanceRef !== 'string') ||
    (row.payerAccountName !== null && typeof row.payerAccountName !== 'string') ||
    (row.attachmentState !== 'NOT_STORED' && row.attachmentState !== 'STORAGE_REFERENCE_RECORDED')
  ) {
    return null
  }
  const remittanceRef = typeof row.remittanceRef === 'string' ? row.remittanceRef : ''
  return {
    receiptId: row.transferId,
    remittanceRef,
    normalizedRef: remittanceRef.toUpperCase(),
    amountCents: Number(row.amountMinor),
    payerAccountName: typeof row.payerAccountName === 'string' ? row.payerAccountName : '',
    fileName: '',
    fileSize: 0,
    fileType: '',
    submittedAt: row.submittedAt,
    verificationState: 'PENDING_FINANCE_REVIEW',
    currency: row.currency,
    attachmentState: row.attachmentState,
  }
}

export interface TransferSlipSubmitInput {
  readonly amountCents: number
  readonly payerAccountName: string
  readonly remittanceRef: string
  readonly file: TransferSlipFileCandidate
  readonly submittedAt: string
}

export interface IdempotentSlipResolution {
  readonly status: 'pending_review' | 'duplicate'
  readonly receipt: TransferSlipReceipt
  readonly records: readonly TransferSlipReceipt[]
}

function buildDeterministicReceiptId(normalizedRef: string): string {
  let hash = 2166136261
  for (let i = 0; i < normalizedRef.length; i += 1) {
    hash ^= normalizedRef.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const suffix = (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
  return `SLIP-${suffix}`
}

/**
 * 幂等提报对公转账水单：同一汇款流水号（忽略首尾空白与大小写）重复提交时直接返回原待核销回执，
 * 绝不新建重复单据，且核销入账前钱包余额严格保持不变。
 */
export function resolveIdempotentSlipSubmission(existing: readonly TransferSlipReceipt[], input: TransferSlipSubmitInput): IdempotentSlipResolution {
  const trimmedRef = input.remittanceRef.trim()
  const normalizedRef = trimmedRef.toUpperCase()
  const matched = existing.find((item) => item.normalizedRef === normalizedRef)
  if (matched) {
    return {
      status: 'duplicate',
      receipt: matched,
      records: existing,
    }
  }

  const receipt: TransferSlipReceipt = {
    receiptId: buildDeterministicReceiptId(normalizedRef),
    remittanceRef: trimmedRef,
    normalizedRef,
    amountCents: input.amountCents,
    payerAccountName: input.payerAccountName.trim(),
    fileName: input.file.name,
    fileSize: input.file.size,
    fileType: input.file.type,
    submittedAt: input.submittedAt,
    verificationState: 'PENDING_FINANCE_REVIEW',
  }

  return {
    status: 'pending_review',
    receipt,
    records: [receipt, ...existing],
  }
}

export type BudgetHealthStatus = 'UNCONFIGURED' | 'NORMAL' | 'WARNING_80' | 'FROZEN_100' | 'EXCEEDED_UNFROZEN'

export interface BudgetEvaluationInput {
  readonly monthlyCapCents: number | null
  readonly spentThisMonthCents: number
  readonly warning80Enabled: boolean
  /** The saved warning percentage of the cap; 80 when none is saved */
  readonly warningRatioPct?: number
  readonly freeze100Enabled: boolean
}

export interface BudgetEvaluationResult {
  readonly status: BudgetHealthStatus
  readonly monthlyCapCents: number | null
  readonly spentThisMonthCents: number
  readonly warningThresholdCents: number | null
  readonly freezeThresholdCents: number | null
  readonly remainingCents: number | null
  readonly usagePercentFloor: number
  readonly isWarningTriggered: boolean
  readonly isFrozen: boolean
}

/**
 * 基于整数分精确评估月度预算状态（spent * 100 >= cap * 预警百分比判定预警，spent >= cap 判定 100% 阈值）。
 */
export function evaluateMonthlyBudget(input: BudgetEvaluationInput): BudgetEvaluationResult {
  const spent = Math.max(0, Math.trunc(input.spentThisMonthCents))
  const cap = input.monthlyCapCents !== null && input.monthlyCapCents > 0 ? Math.trunc(input.monthlyCapCents) : null

  if (cap === null) {
    return {
      status: 'UNCONFIGURED',
      monthlyCapCents: null,
      spentThisMonthCents: spent,
      warningThresholdCents: null,
      freezeThresholdCents: null,
      remainingCents: null,
      usagePercentFloor: 0,
      isWarningTriggered: false,
      isFrozen: false,
    }
  }

  const ratio = input.warningRatioPct ?? 80
  const warningThresholdCents = Math.ceil((cap * ratio) / 100)
  const freezeThresholdCents = cap
  const remainingCents = Math.max(0, cap - spent)
  const usagePercentFloor = Math.min(999, Math.floor((spent * 100) / cap))
  const reachedWarning = spent * 100 >= cap * ratio
  const reached100 = spent >= cap

  if (reached100) {
    const isFrozen = input.freeze100Enabled
    return {
      status: isFrozen ? 'FROZEN_100' : 'EXCEEDED_UNFROZEN',
      monthlyCapCents: cap,
      spentThisMonthCents: spent,
      warningThresholdCents,
      freezeThresholdCents,
      remainingCents,
      usagePercentFloor,
      isWarningTriggered: input.warning80Enabled,
      isFrozen,
    }
  }

  if (reachedWarning && input.warning80Enabled) {
    return {
      status: 'WARNING_80',
      monthlyCapCents: cap,
      spentThisMonthCents: spent,
      warningThresholdCents,
      freezeThresholdCents,
      remainingCents,
      usagePercentFloor,
      isWarningTriggered: true,
      isFrozen: false,
    }
  }

  return {
    status: 'NORMAL',
    monthlyCapCents: cap,
    spentThisMonthCents: spent,
    warningThresholdCents,
    freezeThresholdCents,
    remainingCents,
    usagePercentFloor,
    isWarningTriggered: false,
    isFrozen: false,
  }
}

export interface SingleOverrunGrant {
  readonly grantId: string
  readonly overrunLimitCents: number
  readonly reason: string
  readonly authorizedAt: string
  readonly scope: 'SINGLE_BATCH_ONLY'
}

export type BatchOverrunGateStatus = 'unconfigured' | 'within_budget' | 'blocked' | 'authorized_single'

export interface BatchOverrunEvaluationInput {
  readonly monthlyCapCents: number | null
  readonly spentThisMonthCents: number
  readonly freeze100Enabled: boolean
  readonly batchEstimateCents: number
  readonly authorizedSingleOverrunCents: number
}

export interface BatchOverrunEvaluationResult {
  readonly gateStatus: BatchOverrunGateStatus
  readonly overrunNeededCents: number
  readonly projectedTotalCents: number
}

/**
 * 评估单批次按量任务预估消耗是否超出剩余月度预算：
 * 超出时必须具有覆盖差额的单次超额临时授权（经原生 <dialog> 二次确认生成），否则一律拦截（blocked）。
 */
export function evaluateBatchOverrunGate(input: BatchOverrunEvaluationInput): BatchOverrunEvaluationResult {
  const spent = Math.max(0, Math.trunc(input.spentThisMonthCents))
  const estimate = Math.max(0, Math.trunc(input.batchEstimateCents))
  const projectedTotalCents = spent + estimate
  const cap = input.monthlyCapCents !== null && input.monthlyCapCents > 0 ? Math.trunc(input.monthlyCapCents) : null

  if (cap === null) {
    return {
      gateStatus: 'unconfigured',
      overrunNeededCents: 0,
      projectedTotalCents,
    }
  }

  const overrunNeededCents = Math.max(0, projectedTotalCents - cap)
  if (overrunNeededCents === 0) {
    return {
      gateStatus: 'within_budget',
      overrunNeededCents: 0,
      projectedTotalCents,
    }
  }

  const granted = Math.max(0, Math.trunc(input.authorizedSingleOverrunCents))
  if (granted >= overrunNeededCents) {
    return {
      gateStatus: 'authorized_single',
      overrunNeededCents,
      projectedTotalCents,
    }
  }

  return {
    gateStatus: 'blocked',
    overrunNeededCents,
    projectedTotalCents,
  }
}

export const FREE_BASELINE_ITEM_IDS = ['siteBuilder', 'hosting', 'ssl', 'inquiries', 'basicAnalytics'] as const
export type FreeBaselineItemId = (typeof FREE_BASELINE_ITEM_IDS)[number]

export const METERED_RATE_ITEM_IDS = ['modelTranslationGen', 'thirdPartyVerification'] as const
export type MeteredRateItemId = (typeof METERED_RATE_ITEM_IDS)[number]

export const TRANSFER_CHECKLIST_IDS = ['accountName', 'currency', 'referenceMemo', 'receiptProof'] as const
export type TransferChecklistId = (typeof TRANSFER_CHECKLIST_IDS)[number]
