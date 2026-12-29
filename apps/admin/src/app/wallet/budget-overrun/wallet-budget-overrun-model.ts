// 钱包总分项预算、1.5 倍超额停顿授权续跑、任务开始前八态估价与自动充值纯领域模型（服务端与客户端同构复用）。
// 金额内部全程使用 BigInt 整数分精确计算，展示统一委托 formatCnyAmount 格式化，并对 36 位原始 UUID 强制脱敏。

import type { EnabledAdminLocale } from '@platform/i18n'
import { formatCnyAmount } from '@/components/desktop/ops-model'

export const MAX_WALLET_AMOUNT_CENTS = 10_000_000_000n
export const OVERRUN_MULTIPLIER_NUM = 3n
export const OVERRUN_MULTIPLIER_DEN = 2n

export const BUDGET_CATEGORY_KEYS = ['socialMarketing', 'inquiryHandling', 'siteSupport', 'weeklyReport'] as const
export type BudgetCategoryKey = (typeof BUDGET_CATEGORY_KEYS)[number]

export const TASK_ESTIMATE_STATES = [
  'calculating',
  'ready_to_freeze',
  'near_category_budget_warning',
  'exceeds_budget_blocked',
  'insufficient_balance_topup',
  'recommend_economy_model',
  'low_cost_direct_pass',
  'hold_locked_ready',
] as const

export type TaskEstimateState = (typeof TASK_ESTIMATE_STATES)[number]
export type TaskModelTier = 'standard' | 'economy'

export type AmountParseErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'NEGATIVE' | 'NON_POSITIVE' | 'OUT_OF_RANGE'
export type AutoTopupValidationErrorCode = AmountParseErrorCode | 'MONTHLY_CAP_BELOW_SINGLE'

export type AmountParseResult = { readonly ok: true; readonly cents: bigint } | { readonly ok: false; readonly code: AmountParseErrorCode }

export interface WalletBudgetsSnapshot {
  readonly monthlyTotalCents: bigint
  readonly categories: {
    readonly socialMarketing: bigint
    readonly inquiryHandling: bigint
    readonly siteSupport: bigint
    readonly weeklyReport: bigint
  }
  readonly allocatedTotalCents: bigint
  readonly unallocatedCents: bigint
  readonly overAllocatedCents: bigint
  readonly updatedAt: string | null
}

export interface WalletBudgetDraftForm {
  readonly monthlyTotalYuan: string
  readonly socialMarketingYuan: string
  readonly inquiryHandlingYuan: string
  readonly siteSupportYuan: string
  readonly weeklyReportYuan: string
  readonly savedAt?: string
}

export type BudgetFormFieldKey = 'monthlyTotalYuan' | 'socialMarketingYuan' | 'inquiryHandlingYuan' | 'siteSupportYuan' | 'weeklyReportYuan'

export type BudgetDraftValidationResult =
  | {
      readonly ok: true
      readonly snapshot: WalletBudgetsSnapshot
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<BudgetFormFieldKey, AmountParseErrorCode>>
    }

export interface OverrunHoldItem {
  readonly holdId: string
  readonly displayHoldRef: string
  readonly taskName: string
  readonly taskRef: string
  readonly categoryKey: BudgetCategoryKey
  readonly currency: string
  readonly originalEstimateCents: bigint
  readonly cap150Cents: bigint
  readonly actualSpentCents: bigint | null
  readonly reservedMinor: bigint | null
  readonly requestedNewCapCents: bigint
  readonly multiplierLabel: string
  readonly exceeds150x: boolean
  readonly status: 'paused_overrun' | 'approved' | 'stopped' | 'active' | 'settled' | 'unknown'
}

export interface OverrunHoldDecisionReceipt {
  readonly holdId: string
  readonly receiptRef: string
  readonly decision: 'approved' | 'stopped'
  readonly taskName: string
  readonly taskRef: string
  readonly currency: string
  readonly originalEstimateCents: bigint
  readonly actualSpentCents: bigint | null
  readonly effectiveCapCents: bigint
  readonly releasedHoldCents: bigint
  readonly decidedAt: string
}

export interface TaskPreEstimateView {
  readonly state: TaskEstimateState
  readonly taskTitle: string
  readonly taskRef: string
  readonly categoryKey: BudgetCategoryKey
  readonly activeModel: TaskModelTier
  readonly estimatedCents: bigint
  readonly freezeHoldCents: bigint
  readonly availableBalanceCents: bigint
  readonly categoryRemainingCents: bigint
  readonly shortfallCents: bigint
  readonly economyEstimatedCents: bigint
  readonly savedWithEconomyCents: bigint
  readonly holdRef: string | null
  readonly canLaunch: boolean
  readonly canSwitchEconomy: boolean
}

export interface AutoTopupSnapshot {
  readonly enabled: boolean
  readonly triggerThresholdCents: bigint
  readonly singleTopupCents: bigint
  readonly monthlyCapCents: bigint
  readonly monthlyUsedCents: bigint
  readonly monthlyCapReached: boolean
  readonly debitChannelConnected: false
  readonly updatedAt: string | null
}

export interface AutoTopupFormInput {
  readonly enabled: boolean
  readonly triggerThresholdYuan: string
  readonly singleTopupYuan: string
  readonly monthlyCapYuan: string
}

export type AutoTopupFieldKey = 'triggerThresholdYuan' | 'singleTopupYuan' | 'monthlyCapYuan'

export type AutoTopupValidationResult =
  | {
      readonly ok: true
      readonly enabled: boolean
      readonly triggerThresholdCents: bigint
      readonly singleTopupCents: bigint
      readonly monthlyCapCents: bigint
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<AutoTopupFieldKey, AutoTopupValidationErrorCode>>
    }

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const STRICT_YUAN_RE = /^(?:0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/
const SIGNED_INTEGER_RE = /^-?\d+$/

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function maxBigInt(left: bigint, right: bigint): bigint {
  if (left > right) {
    return left
  }
  return right
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function sanitizeTaskBusinessRef(rawRef: string, fallbackSeed = 'task'): string {
  const trimmed = rawRef.trim()
  if (trimmed.length === 0) {
    return `TSK-${fnv1aShortCode(fallbackSeed.toLowerCase())}`
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return `TSK-${fnv1aShortCode(trimmed.toLowerCase())}`
  }
  if (containsRawUuid(trimmed)) {
    return redactRawUuids(trimmed, 'TSK')
  }
  return trimmed
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}:${userId}:${locale}`)}`
}

export function toMinorCentsBigInt(raw: unknown): bigint {
  if (typeof raw === 'bigint') {
    return raw < 0n ? 0n : raw
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return 0n
    return BigInt(Math.trunc(raw))
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!SIGNED_INTEGER_RE.test(trimmed)) return 0n
    const val = BigInt(trimmed)
    return val < 0n ? 0n : val
  }
  return 0n
}

export function parseYuanInputToCentsBigInt(raw: string, options?: { readonly allowZero?: boolean; readonly currency?: string | null }): AmountParseResult {
  const allowZero = options?.allowZero ?? true
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY' }
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, code: 'NEGATIVE' }
  }
  // VND has no minor unit: what is typed is the minor amount
  const wholeOnly = options?.currency === 'VND'
  const matched = STRICT_YUAN_RE.exec(trimmed)
  if (!matched || (wholeOnly && matched[1] !== undefined)) {
    return { ok: false, code: 'INVALID_FORMAT' }
  }
  const [wholePart = '0', fracPart = ''] = trimmed.split('.')
  const cents = wholeOnly ? BigInt(wholePart) : BigInt(wholePart) * 100n + BigInt(fracPart.padEnd(2, '0'))
  if (!allowZero && cents <= 0n) {
    return { ok: false, code: 'NON_POSITIVE' }
  }
  if (cents > MAX_WALLET_AMOUNT_CENTS) {
    return { ok: false, code: 'OUT_OF_RANGE' }
  }
  return { ok: true, cents }
}

export function formatCentsToPlainYuan(cents: bigint | number, currency?: string | null): string {
  const safe = toMinorCentsBigInt(cents)
  if (currency === 'VND') return String(safe)
  const whole = safe / 100n
  const rem = safe % 100n
  return `${String(whole)}.${String(rem).padStart(2, '0')}`
}

export function formatCentsViaCny(cents: bigint | number): string {
  const safe = toMinorCentsBigInt(cents)
  const yuan = Number(safe / 100n) + Number(safe % 100n) / 100
  return formatCnyAmount(yuan)
}

export function formatHoldMinorAmount(minor: bigint | number, currency?: string | null): string {
  const cur = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency.trim().toUpperCase()) ? currency.trim().toUpperCase() : 'CNY'
  if (cur === 'CNY') return formatCentsViaCny(minor)
  const safe = toMinorCentsBigInt(minor)
  if (cur === 'VND') {
    return `VND ${safe.toLocaleString('en-US')}`
  }
  const whole = safe / 100n
  const rem = safe % 100n
  return `${cur} ${whole.toLocaleString('en-US')}.${String(rem).padStart(2, '0')}`
}

export function computeOverrun150ThresholdCents(originalEstimateCents: bigint | number): bigint {
  const base = toMinorCentsBigInt(originalEstimateCents)
  return (base * OVERRUN_MULTIPLIER_NUM) / OVERRUN_MULTIPLIER_DEN
}

export function isOverrunAtLeast150x(actualSpentCents: bigint | number, originalEstimateCents: bigint | number): boolean {
  const actual = toMinorCentsBigInt(actualSpentCents)
  const original = toMinorCentsBigInt(originalEstimateCents)
  if (original <= 0n) return false
  return actual * OVERRUN_MULTIPLIER_DEN >= original * OVERRUN_MULTIPLIER_NUM
}

export function formatOverrunMultiplier(actualSpentCents: bigint | number, originalEstimateCents: bigint | number): string {
  const actual = toMinorCentsBigInt(actualSpentCents)
  const original = toMinorCentsBigInt(originalEstimateCents)
  if (original <= 0n) return '—'
  const hundredths = (actual * 100n) / original
  const whole = hundredths / 100n
  const frac = hundredths % 100n
  return `${String(whole)}.${String(frac).padStart(2, '0')}x`
}

export function createBudgetsSnapshotFromCents(input: {
  readonly monthlyTotalCents: bigint
  readonly socialMarketing: bigint
  readonly inquiryHandling: bigint
  readonly siteSupport: bigint
  readonly weeklyReport: bigint
  readonly updatedAt?: string | null
}): WalletBudgetsSnapshot {
  const allocatedTotalCents = input.socialMarketing + input.inquiryHandling + input.siteSupport + input.weeklyReport
  const unallocatedCents = input.monthlyTotalCents > allocatedTotalCents ? input.monthlyTotalCents - allocatedTotalCents : 0n
  const overAllocatedCents = allocatedTotalCents > input.monthlyTotalCents ? allocatedTotalCents - input.monthlyTotalCents : 0n
  return {
    monthlyTotalCents: input.monthlyTotalCents,
    categories: {
      socialMarketing: input.socialMarketing,
      inquiryHandling: input.inquiryHandling,
      siteSupport: input.siteSupport,
      weeklyReport: input.weeklyReport,
    },
    allocatedTotalCents,
    unallocatedCents,
    overAllocatedCents,
    updatedAt: input.updatedAt ? redactRawUuids(input.updatedAt) : null,
  }
}

export function createDefaultBudgetsSnapshot(): WalletBudgetsSnapshot {
  return createBudgetsSnapshotFromCents({
    monthlyTotalCents: 0n,
    socialMarketing: 0n,
    inquiryHandling: 0n,
    siteSupport: 0n,
    weeklyReport: 0n,
    updatedAt: null,
  })
}

export function normalizeBudgetsResponse(payload: unknown): WalletBudgetsSnapshot {
  if (!isRecord(payload)) {
    return createDefaultBudgetsSnapshot()
  }
  const source = isRecord(payload.data) ? payload.data : payload
  const cats = isRecord(source.categories) ? source.categories : source

  const monthlyTotalCents = toMinorCentsBigInt(source.monthlyTotalCents ?? source.monthlyBudgetCents ?? source.totalCents)
  const socialMarketing = toMinorCentsBigInt(cats.socialMarketingCents ?? cats.socialMarketing)
  const inquiryHandling = toMinorCentsBigInt(cats.inquiryHandlingCents ?? cats.inquiryHandling)
  const siteSupport = toMinorCentsBigInt(cats.siteSupportCents ?? cats.siteSupport)
  const weeklyReport = toMinorCentsBigInt(cats.weeklyReportCents ?? cats.weeklyReport)
  const updatedAt = typeof source.updatedAt === 'string' && source.updatedAt.trim().length > 0 ? source.updatedAt.trim() : null

  return createBudgetsSnapshotFromCents({
    monthlyTotalCents,
    socialMarketing,
    inquiryHandling,
    siteSupport,
    weeklyReport,
    updatedAt,
  })
}

export function budgetsSnapshotToDraftForm(snapshot: WalletBudgetsSnapshot, currency?: string | null): WalletBudgetDraftForm {
  return {
    monthlyTotalYuan: formatCentsToPlainYuan(snapshot.monthlyTotalCents, currency),
    socialMarketingYuan: formatCentsToPlainYuan(snapshot.categories.socialMarketing, currency),
    inquiryHandlingYuan: formatCentsToPlainYuan(snapshot.categories.inquiryHandling, currency),
    siteSupportYuan: formatCentsToPlainYuan(snapshot.categories.siteSupport, currency),
    weeklyReportYuan: formatCentsToPlainYuan(snapshot.categories.weeklyReport, currency),
  }
}

export function validateBudgetDraftForm(draft: WalletBudgetDraftForm, currency?: string | null): BudgetDraftValidationResult {
  const errors: Partial<Record<BudgetFormFieldKey, AmountParseErrorCode>> = {}

  const totalParsed = parseYuanInputToCentsBigInt(draft.monthlyTotalYuan, { allowZero: true, currency })
  if (!totalParsed.ok) errors.monthlyTotalYuan = totalParsed.code

  const socialParsed = parseYuanInputToCentsBigInt(draft.socialMarketingYuan, { allowZero: true, currency })
  if (!socialParsed.ok) errors.socialMarketingYuan = socialParsed.code

  const inquiryParsed = parseYuanInputToCentsBigInt(draft.inquiryHandlingYuan, { allowZero: true, currency })
  if (!inquiryParsed.ok) errors.inquiryHandlingYuan = inquiryParsed.code

  const supportParsed = parseYuanInputToCentsBigInt(draft.siteSupportYuan, { allowZero: true, currency })
  if (!supportParsed.ok) errors.siteSupportYuan = supportParsed.code

  const reportParsed = parseYuanInputToCentsBigInt(draft.weeklyReportYuan, { allowZero: true, currency })
  if (!reportParsed.ok) errors.weeklyReportYuan = reportParsed.code

  if (!totalParsed.ok || !socialParsed.ok || !inquiryParsed.ok || !supportParsed.ok || !reportParsed.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    snapshot: createBudgetsSnapshotFromCents({
      monthlyTotalCents: totalParsed.cents,
      socialMarketing: socialParsed.cents,
      inquiryHandling: inquiryParsed.cents,
      siteSupport: supportParsed.cents,
      weeklyReport: reportParsed.cents,
    }),
  }
}

export function computeLiveAllocatedTotalCents(draft: WalletBudgetDraftForm, currency?: string | null): bigint {
  const fields = [draft.socialMarketingYuan, draft.inquiryHandlingYuan, draft.siteSupportYuan, draft.weeklyReportYuan]
  let sum = 0n
  for (const raw of fields) {
    const res = parseYuanInputToCentsBigInt(raw, { allowZero: true, currency })
    if (res.ok) sum += res.cents
  }
  return sum
}

/** True when the four category budgets add up past the monthly total (saving is still allowed, with a warning). */
export function budgetCategoriesExceedTotal(draft: WalletBudgetDraftForm, currency?: string | null): boolean {
  const total = parseYuanInputToCentsBigInt(draft.monthlyTotalYuan, { allowZero: true, currency })
  return total.ok && computeLiveAllocatedTotalCents(draft, currency) > total.cents
}

export function getBudgetDraftStorageKey(scopeKey?: string): string {
  const cleanScope = (scopeKey ?? '').trim() || 'default'
  return `adm-wallet-budget-overrun-draft:${cleanScope}`
}

export function saveBudgetDraftToSession(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  scopeKey: string | undefined,
  draft: WalletBudgetDraftForm,
): boolean {
  if (!storage) return false
  try {
    const record: WalletBudgetDraftForm = {
      monthlyTotalYuan: draft.monthlyTotalYuan,
      socialMarketingYuan: draft.socialMarketingYuan,
      inquiryHandlingYuan: draft.inquiryHandlingYuan,
      siteSupportYuan: draft.siteSupportYuan,
      weeklyReportYuan: draft.weeklyReportYuan,
      savedAt: draft.savedAt ?? '2026-12-17T00:00:00.000Z',
    }
    storage.setItem(getBudgetDraftStorageKey(scopeKey), JSON.stringify(record))
    return true
  } catch {
    return false
  }
}

export function readBudgetDraftFromSession(storage: Pick<Storage, 'getItem'> | null | undefined, scopeKey?: string): WalletBudgetDraftForm | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(getBudgetDraftStorageKey(scopeKey))
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!isRecord(parsed)) return null
    if (
      typeof parsed.monthlyTotalYuan !== 'string' ||
      typeof parsed.socialMarketingYuan !== 'string' ||
      typeof parsed.inquiryHandlingYuan !== 'string' ||
      typeof parsed.siteSupportYuan !== 'string' ||
      typeof parsed.weeklyReportYuan !== 'string'
    ) {
      return null
    }
    return {
      monthlyTotalYuan: parsed.monthlyTotalYuan,
      socialMarketingYuan: parsed.socialMarketingYuan,
      inquiryHandlingYuan: parsed.inquiryHandlingYuan,
      siteSupportYuan: parsed.siteSupportYuan,
      weeklyReportYuan: parsed.weeklyReportYuan,
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : undefined,
    }
  } catch {
    return null
  }
}

export function clearBudgetDraftFromSession(storage: Pick<Storage, 'removeItem'> | null | undefined, scopeKey?: string): void {
  if (!storage) return
  try {
    storage.removeItem(getBudgetDraftStorageKey(scopeKey))
  } catch {
    // 会话存储不可用时静默降级
  }
}

function normalizeCategoryKey(raw: unknown): BudgetCategoryKey {
  if (raw === 'socialMarketing' || raw === 'inquiryHandling' || raw === 'siteSupport' || raw === 'weeklyReport') {
    return raw
  }
  return 'socialMarketing'
}

export function normalizeOverrunHoldsResponse(payload: unknown): readonly OverrunHoldItem[] {
  const listRaw = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.items)
      ? payload.items
      : isRecord(payload) && Array.isArray(payload.holds)
        ? payload.holds
        : []

  const out: OverrunHoldItem[] = []
  for (let idx = 0; idx < listRaw.length; idx += 1) {
    const entry = listRaw[idx]
    if (!isRecord(entry)) continue
    const rawHoldId =
      typeof entry.id === 'string' && entry.id.trim().length > 0
        ? entry.id.trim()
        : typeof entry.holdId === 'string' && entry.holdId.trim().length > 0
          ? entry.holdId.trim()
          : `hold-${idx + 1}`
    const displayHoldRef = containsRawUuid(rawHoldId) ? `HLD-${fnv1aShortCode(rawHoldId.toLowerCase())}` : rawHoldId
    const rawTaskName =
      typeof entry.taskName === 'string' && entry.taskName.trim().length > 0
        ? entry.taskName.trim()
        : typeof entry.title === 'string'
          ? entry.title.trim()
          : 'Batch Generation Task'
    const taskName = redactRawUuids(rawTaskName, 'TSK')
    const rawTaskRef =
      typeof entry.taskRef === 'string'
        ? entry.taskRef
        : typeof entry.taskCode === 'string'
          ? entry.taskCode
          : typeof entry.taskId === 'string'
            ? entry.taskId
            : rawHoldId
    const taskRef = sanitizeTaskBusinessRef(rawTaskRef, rawHoldId)
    const originalEstimateCents = toMinorCentsBigInt(entry.originalEstimateCents ?? entry.estimatedCents)
    const cap150Cents = computeOverrun150ThresholdCents(originalEstimateCents)
    const hasExplicitNullSpend = entry.actualSpentCents === null || entry.settledMinor === null
    const rawActualSpend = hasExplicitNullSpend ? null : (entry.settledMinor ?? entry.actualSpentCents ?? entry.usedCents)
    const actualSpentCents = rawActualSpend === null || rawActualSpend === undefined ? null : toMinorCentsBigInt(rawActualSpend)
    const reservedMinor = entry.reservedMinor === null || entry.reservedMinor === undefined ? null : toMinorCentsBigInt(entry.reservedMinor)
    const rawRequested = toMinorCentsBigInt(entry.requestedNewCapCents ?? entry.newCapCents)
    const requestedNewCapCents = actualSpentCents === null ? rawRequested : maxBigInt(rawRequested, actualSpentCents)
    const rawStatus = typeof entry.status === 'string' ? entry.status : typeof entry.rawStatus === 'string' ? entry.rawStatus : ''
    const status: OverrunHoldItem['status'] =
      rawStatus === 'approved' || rawStatus === 'stopped' || rawStatus === 'paused_overrun' || rawStatus === 'active' || rawStatus === 'settled'
        ? rawStatus
        : rawStatus === 'ACTIVE'
          ? 'active'
          : rawStatus === 'SETTLED'
            ? 'settled'
            : rawStatus === 'RELEASED'
              ? 'stopped'
              : rawStatus === '' && actualSpentCents !== null && isOverrunAtLeast150x(actualSpentCents, originalEstimateCents)
                ? 'paused_overrun'
                : 'unknown'

    out.push({
      holdId: rawHoldId,
      displayHoldRef,
      taskName,
      taskRef,
      categoryKey: normalizeCategoryKey(entry.categoryKey),
      currency: typeof entry.currency === 'string' && /^[A-Z]{3}$/.test(entry.currency.trim().toUpperCase()) ? entry.currency.trim().toUpperCase() : 'CNY',
      originalEstimateCents,
      cap150Cents,
      actualSpentCents,
      reservedMinor,
      requestedNewCapCents,
      multiplierLabel: actualSpentCents === null ? '—' : formatOverrunMultiplier(actualSpentCents, originalEstimateCents),
      exceeds150x: actualSpentCents === null ? false : isOverrunAtLeast150x(actualSpentCents, originalEstimateCents),
      status,
    })
  }
  return out
}

export function resolveOverrunDecisionReceipt(hold: OverrunHoldItem, action: 'approve' | 'stop', responsePayload?: unknown): OverrunHoldDecisionReceipt {
  const rec = isRecord(responsePayload) ? responsePayload : {}
  const decision: 'approved' | 'stopped' = action === 'approve' ? 'approved' : 'stopped'
  const rawReceiptRef =
    typeof rec.receiptRef === 'string' && rec.receiptRef.trim().length > 0 ? rec.receiptRef.trim() : `RCP-${fnv1aShortCode(`${hold.holdId}:${decision}`)}`
  const receiptRef = containsRawUuid(rawReceiptRef) ? `RCP-${fnv1aShortCode(rawReceiptRef.toLowerCase())}` : rawReceiptRef

  // 严格保证续跑/停止回执中的任务编号与原暂停卡上的脱敏任务编号逐字一致，证明续跑同一任务而非新建任务
  const taskRef = hold.taskRef

  const effectiveCapCents =
    decision === 'approved'
      ? toMinorCentsBigInt(rec.effectiveCapCents ?? hold.requestedNewCapCents) || hold.requestedNewCapCents
      : (hold.actualSpentCents ?? 0n)

  const hasServerReleased = rec.releasedHoldCents !== undefined && rec.releasedHoldCents !== null
  const releasedHoldCents = hasServerReleased
    ? toMinorCentsBigInt(rec.releasedHoldCents)
    : decision === 'stopped' && hold.originalEstimateCents > (hold.actualSpentCents ?? 0n)
      ? hold.originalEstimateCents - (hold.actualSpentCents ?? 0n)
      : 0n

  const decidedAt = typeof rec.decidedAt === 'string' && rec.decidedAt.trim().length > 0 ? redactRawUuids(rec.decidedAt.trim()) : '2026-12-17 10:30 UTC'

  return {
    holdId: hold.holdId,
    receiptRef,
    decision,
    taskName: hold.taskName,
    taskRef,
    currency: hold.currency,
    originalEstimateCents: hold.originalEstimateCents,
    actualSpentCents: hold.actualSpentCents,
    effectiveCapCents,
    releasedHoldCents,
    decidedAt,
  }
}

function resolvePresetTaskTitle(state: TaskEstimateState, locale: EnabledAdminLocale): string {
  const isEn = locale === 'en'
  switch (state) {
    case 'calculating':
    case 'ready_to_freeze':
      return isEn ? 'Five-locale product specification sheet localization' : '多站点产品规格书五语同步译校'
    case 'near_category_budget_warning':
      return isEn ? 'Quarterly key buyer inquiry segmentation & follow-up digest' : '季度重点买家询盘深度分层与跟进建议'
    case 'exceeds_budget_blocked':
      return isEn ? 'Annual global social media campaign batch generation' : '全量海外社媒年度图文排期批量生成'
    case 'insufficient_balance_topup':
      return isEn ? 'European distributor catalog multilingual executive summary' : '欧洲渠道产品画册多语摘要生成'
    case 'recommend_economy_model':
      return isEn ? 'Multi-site customer support FAQ batch refinement' : '多站点客服常见问答批量改写与润色'
    case 'low_cost_direct_pass':
      return isEn ? 'Single buyer inquiry instant language & intent summary' : '单条买家询盘即时语种识别与意图摘要'
    case 'hold_locked_ready':
      return isEn ? 'Weekly storefront traffic & inquiry conversion report' : '上周全站流量与询盘转化经营周报生成'
  }
}

export function buildPresetTaskEstimateView(
  state: TaskEstimateState,
  options?: { readonly switchedToEconomy?: boolean; readonly locale?: EnabledAdminLocale },
): TaskPreEstimateView {
  const switchedToEconomy = Boolean(options?.switchedToEconomy)
  const locale: EnabledAdminLocale = options?.locale === 'en' ? 'en' : 'zh-CN'
  const taskTitle = resolvePresetTaskTitle(state, locale)

  switch (state) {
    case 'calculating':
      return {
        state: 'calculating',
        taskTitle,
        taskRef: 'TSK-EST-101',
        categoryKey: 'socialMarketing',
        activeModel: 'standard',
        estimatedCents: 0n,
        freezeHoldCents: 0n,
        availableBalanceCents: 180_000n,
        categoryRemainingCents: 95_000n,
        shortfallCents: 0n,
        economyEstimatedCents: 0n,
        savedWithEconomyCents: 0n,
        holdRef: null,
        canLaunch: false,
        canSwitchEconomy: false,
      }
    case 'ready_to_freeze':
      return {
        state: 'ready_to_freeze',
        taskTitle,
        taskRef: 'TSK-EST-102',
        categoryKey: 'socialMarketing',
        activeModel: 'standard',
        estimatedCents: 12_800n,
        freezeHoldCents: 12_800n,
        availableBalanceCents: 180_000n,
        categoryRemainingCents: 95_000n,
        shortfallCents: 0n,
        economyEstimatedCents: 7_600n,
        savedWithEconomyCents: 5_200n,
        holdRef: null,
        canLaunch: true,
        canSwitchEconomy: false,
      }
    case 'near_category_budget_warning':
      return {
        state: 'near_category_budget_warning',
        taskTitle,
        taskRef: 'TSK-EST-103',
        categoryKey: 'inquiryHandling',
        activeModel: 'standard',
        estimatedCents: 18_500n,
        freezeHoldCents: 18_500n,
        availableBalanceCents: 160_000n,
        categoryRemainingCents: 22_000n,
        shortfallCents: 0n,
        economyEstimatedCents: 11_000n,
        savedWithEconomyCents: 7_500n,
        holdRef: null,
        canLaunch: true,
        canSwitchEconomy: false,
      }
    case 'exceeds_budget_blocked':
      return {
        state: 'exceeds_budget_blocked',
        taskTitle,
        taskRef: 'TSK-EST-104',
        categoryKey: 'socialMarketing',
        activeModel: 'standard',
        estimatedCents: 46_000n,
        freezeHoldCents: 46_000n,
        availableBalanceCents: 200_000n,
        categoryRemainingCents: 21_000n,
        shortfallCents: 0n,
        economyEstimatedCents: 28_000n,
        savedWithEconomyCents: 18_000n,
        holdRef: null,
        canLaunch: false,
        canSwitchEconomy: false,
      }
    case 'insufficient_balance_topup':
      return {
        state: 'insufficient_balance_topup',
        taskTitle,
        taskRef: 'TSK-EST-105',
        categoryKey: 'socialMarketing',
        activeModel: 'standard',
        estimatedCents: 35_000n,
        freezeHoldCents: 35_000n,
        availableBalanceCents: 12_000n,
        categoryRemainingCents: 80_000n,
        shortfallCents: 23_000n,
        economyEstimatedCents: 21_000n,
        savedWithEconomyCents: 14_000n,
        holdRef: null,
        canLaunch: false,
        canSwitchEconomy: false,
      }
    case 'recommend_economy_model': {
      const stdCents = 28_000n
      const ecoCents = 11_200n
      const activeEstimate = switchedToEconomy ? ecoCents : stdCents
      return {
        state: 'recommend_economy_model',
        taskTitle,
        taskRef: 'TSK-EST-106',
        categoryKey: 'siteSupport',
        activeModel: switchedToEconomy ? 'economy' : 'standard',
        estimatedCents: activeEstimate,
        freezeHoldCents: activeEstimate,
        availableBalanceCents: 150_000n,
        categoryRemainingCents: 45_000n,
        shortfallCents: 0n,
        economyEstimatedCents: ecoCents,
        savedWithEconomyCents: stdCents - ecoCents,
        holdRef: null,
        canLaunch: true,
        canSwitchEconomy: !switchedToEconomy,
      }
    }
    case 'low_cost_direct_pass':
      return {
        state: 'low_cost_direct_pass',
        taskTitle,
        taskRef: 'TSK-EST-107',
        categoryKey: 'inquiryHandling',
        activeModel: 'economy',
        estimatedCents: 35n,
        freezeHoldCents: 0n,
        availableBalanceCents: 150_000n,
        categoryRemainingCents: 68_000n,
        shortfallCents: 0n,
        economyEstimatedCents: 35n,
        savedWithEconomyCents: 0n,
        holdRef: null,
        canLaunch: true,
        canSwitchEconomy: false,
      }
    case 'hold_locked_ready':
      return {
        state: 'hold_locked_ready',
        taskTitle,
        taskRef: 'TSK-EST-108',
        categoryKey: 'weeklyReport',
        activeModel: 'standard',
        estimatedCents: 9_600n,
        freezeHoldCents: 9_600n,
        availableBalanceCents: 140_400n,
        categoryRemainingCents: 52_400n,
        shortfallCents: 0n,
        economyEstimatedCents: 5_800n,
        savedWithEconomyCents: 3_800n,
        holdRef: 'HLD-20261217-108',
        canLaunch: true,
        canSwitchEconomy: false,
      }
  }
}

export function evaluateTaskPreEstimate(input: {
  readonly calculating?: boolean
  readonly holdLockedRef?: string | null
  readonly taskTitle: string
  readonly taskRef: string
  readonly categoryKey: BudgetCategoryKey
  readonly activeModel: TaskModelTier
  readonly standardEstimatedCents: bigint
  readonly economyEstimatedCents: bigint
  readonly availableBalanceCents: bigint
  readonly categoryLimitCents: bigint
  readonly categoryUsedCents: bigint
  readonly directPassThresholdCents?: bigint
}): TaskPreEstimateView {
  const cleanTitle = redactRawUuids(input.taskTitle.trim() || 'Metered Task', 'TSK')
  const cleanRef = sanitizeTaskBusinessRef(input.taskRef, cleanTitle)
  const categoryRemainingCents = input.categoryLimitCents > input.categoryUsedCents ? input.categoryLimitCents - input.categoryUsedCents : 0n
  const savedWithEconomyCents = input.standardEstimatedCents > input.economyEstimatedCents ? input.standardEstimatedCents - input.economyEstimatedCents : 0n
  const estimatedCents = input.activeModel === 'economy' ? input.economyEstimatedCents : input.standardEstimatedCents
  const directThreshold = input.directPassThresholdCents ?? 100n

  if (input.calculating) {
    return {
      state: 'calculating',
      taskTitle: cleanTitle,
      taskRef: cleanRef,
      categoryKey: input.categoryKey,
      activeModel: input.activeModel,
      estimatedCents: 0n,
      freezeHoldCents: 0n,
      availableBalanceCents: input.availableBalanceCents,
      categoryRemainingCents,
      shortfallCents: 0n,
      economyEstimatedCents: input.economyEstimatedCents,
      savedWithEconomyCents,
      holdRef: null,
      canLaunch: false,
      canSwitchEconomy: false,
    }
  }

  if (input.holdLockedRef) {
    return {
      state: 'hold_locked_ready',
      taskTitle: cleanTitle,
      taskRef: cleanRef,
      categoryKey: input.categoryKey,
      activeModel: input.activeModel,
      estimatedCents,
      freezeHoldCents: estimatedCents,
      availableBalanceCents: input.availableBalanceCents,
      categoryRemainingCents,
      shortfallCents: 0n,
      economyEstimatedCents: input.economyEstimatedCents,
      savedWithEconomyCents,
      holdRef: sanitizeTaskBusinessRef(input.holdLockedRef, cleanRef),
      canLaunch: true,
      canSwitchEconomy: false,
    }
  }

  if (estimatedCents > categoryRemainingCents) {
    return {
      state: 'exceeds_budget_blocked',
      taskTitle: cleanTitle,
      taskRef: cleanRef,
      categoryKey: input.categoryKey,
      activeModel: input.activeModel,
      estimatedCents,
      freezeHoldCents: estimatedCents,
      availableBalanceCents: input.availableBalanceCents,
      categoryRemainingCents,
      shortfallCents: 0n,
      economyEstimatedCents: input.economyEstimatedCents,
      savedWithEconomyCents,
      holdRef: null,
      canLaunch: false,
      canSwitchEconomy: false,
    }
  }

  if (estimatedCents > input.availableBalanceCents) {
    return {
      state: 'insufficient_balance_topup',
      taskTitle: cleanTitle,
      taskRef: cleanRef,
      categoryKey: input.categoryKey,
      activeModel: input.activeModel,
      estimatedCents,
      freezeHoldCents: estimatedCents,
      availableBalanceCents: input.availableBalanceCents,
      categoryRemainingCents,
      shortfallCents: estimatedCents - input.availableBalanceCents,
      economyEstimatedCents: input.economyEstimatedCents,
      savedWithEconomyCents,
      holdRef: null,
      canLaunch: false,
      canSwitchEconomy: false,
    }
  }

  if (estimatedCents <= directThreshold) {
    return {
      state: 'low_cost_direct_pass',
      taskTitle: cleanTitle,
      taskRef: cleanRef,
      categoryKey: input.categoryKey,
      activeModel: input.activeModel,
      estimatedCents,
      freezeHoldCents: 0n,
      availableBalanceCents: input.availableBalanceCents,
      categoryRemainingCents,
      shortfallCents: 0n,
      economyEstimatedCents: input.economyEstimatedCents,
      savedWithEconomyCents,
      holdRef: null,
      canLaunch: true,
      canSwitchEconomy: false,
    }
  }

  if (input.activeModel === 'standard' && savedWithEconomyCents * 2n >= input.standardEstimatedCents) {
    return {
      state: 'recommend_economy_model',
      taskTitle: cleanTitle,
      taskRef: cleanRef,
      categoryKey: input.categoryKey,
      activeModel: input.activeModel,
      estimatedCents,
      freezeHoldCents: estimatedCents,
      availableBalanceCents: input.availableBalanceCents,
      categoryRemainingCents,
      shortfallCents: 0n,
      economyEstimatedCents: input.economyEstimatedCents,
      savedWithEconomyCents,
      holdRef: null,
      canLaunch: true,
      canSwitchEconomy: true,
    }
  }

  if (input.categoryLimitCents > 0n && (input.categoryUsedCents + estimatedCents) * 100n >= input.categoryLimitCents * 80n) {
    return {
      state: 'near_category_budget_warning',
      taskTitle: cleanTitle,
      taskRef: cleanRef,
      categoryKey: input.categoryKey,
      activeModel: input.activeModel,
      estimatedCents,
      freezeHoldCents: estimatedCents,
      availableBalanceCents: input.availableBalanceCents,
      categoryRemainingCents,
      shortfallCents: 0n,
      economyEstimatedCents: input.economyEstimatedCents,
      savedWithEconomyCents,
      holdRef: null,
      canLaunch: true,
      canSwitchEconomy: false,
    }
  }

  return {
    state: 'ready_to_freeze',
    taskTitle: cleanTitle,
    taskRef: cleanRef,
    categoryKey: input.categoryKey,
    activeModel: input.activeModel,
    estimatedCents,
    freezeHoldCents: estimatedCents,
    availableBalanceCents: input.availableBalanceCents,
    categoryRemainingCents,
    shortfallCents: 0n,
    economyEstimatedCents: input.economyEstimatedCents,
    savedWithEconomyCents,
    holdRef: null,
    canLaunch: true,
    canSwitchEconomy: false,
  }
}

export function createDefaultAutoTopupSnapshot(): AutoTopupSnapshot {
  return {
    enabled: false,
    triggerThresholdCents: 20_000n,
    singleTopupCents: 50_000n,
    monthlyCapCents: 200_000n,
    monthlyUsedCents: 0n,
    monthlyCapReached: false,
    debitChannelConnected: false,
    updatedAt: null,
  }
}

export function normalizeAutoTopupResponse(payload: unknown): AutoTopupSnapshot {
  if (!isRecord(payload)) {
    return createDefaultAutoTopupSnapshot()
  }
  const source = isRecord(payload.data) ? payload.data : payload
  const enabled = Boolean(source.enabled)
  const triggerThresholdCents = toMinorCentsBigInt(source.triggerThresholdCents ?? source.triggerBelowCents ?? 20_000)
  const singleTopupCents = toMinorCentsBigInt(source.singleTopupCents ?? source.rechargeAmountCents ?? 50_000)
  const monthlyCapCents = toMinorCentsBigInt(source.monthlyCapCents ?? source.monthlyAutoCapCents ?? 200_000)
  const monthlyUsedCents = toMinorCentsBigInt(source.monthlyUsedCents ?? source.usedThisMonthCents ?? 0)
  const monthlyCapReached = Boolean(source.monthlyCapReached) || (monthlyCapCents > 0n && monthlyUsedCents >= monthlyCapCents)
  const updatedAt = typeof source.updatedAt === 'string' && source.updatedAt.trim().length > 0 ? redactRawUuids(source.updatedAt.trim()) : null

  return {
    enabled,
    triggerThresholdCents,
    singleTopupCents,
    monthlyCapCents,
    monthlyUsedCents,
    monthlyCapReached,
    debitChannelConnected: false,
    updatedAt,
  }
}

export function autoTopupSnapshotToForm(snapshot: AutoTopupSnapshot, currency?: string | null): AutoTopupFormInput {
  return {
    enabled: snapshot.enabled,
    triggerThresholdYuan: formatCentsToPlainYuan(snapshot.triggerThresholdCents, currency),
    singleTopupYuan: formatCentsToPlainYuan(snapshot.singleTopupCents, currency),
    monthlyCapYuan: formatCentsToPlainYuan(snapshot.monthlyCapCents, currency),
  }
}

export function validateAutoTopupForm(input: AutoTopupFormInput, currency?: string | null): AutoTopupValidationResult {
  const errors: Partial<Record<AutoTopupFieldKey, AutoTopupValidationErrorCode>> = {}

  const triggerParsed = parseYuanInputToCentsBigInt(input.triggerThresholdYuan, { allowZero: true, currency })
  if (!triggerParsed.ok) {
    errors.triggerThresholdYuan = triggerParsed.code
  }

  const singleParsed = parseYuanInputToCentsBigInt(input.singleTopupYuan, { allowZero: false, currency })
  if (!singleParsed.ok) {
    errors.singleTopupYuan = singleParsed.code
  }

  const monthlyParsed = parseYuanInputToCentsBigInt(input.monthlyCapYuan, { allowZero: false, currency })
  if (!monthlyParsed.ok) {
    errors.monthlyCapYuan = monthlyParsed.code
  }

  if (singleParsed.ok && monthlyParsed.ok && monthlyParsed.cents < singleParsed.cents) {
    errors.monthlyCapYuan = 'MONTHLY_CAP_BELOW_SINGLE'
  }

  if (!triggerParsed.ok || !singleParsed.ok || !monthlyParsed.ok || errors.monthlyCapYuan) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    enabled: input.enabled,
    triggerThresholdCents: triggerParsed.cents,
    singleTopupCents: singleParsed.cents,
    monthlyCapCents: monthlyParsed.cents,
  }
}
