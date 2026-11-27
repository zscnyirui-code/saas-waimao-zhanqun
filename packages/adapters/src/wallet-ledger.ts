// A5 钱包与按量计费 + I4 计量与成本（Lago builtin 本地确定性预付账本、每租户并发互斥余额闸、五币种汇率折算与对账实现）。

import {
  AppError,
  applyMarkup,
  convertMicros,
  type FxRate,
  type HoldTicket,
  isCurrencyCode,
  isWalletCurrency,
  MARKUP_BPS_DEFAULT,
  MARKUP_BPS_MAX,
  MARKUP_BPS_MIN,
  microsToMoney,
  money,
  mulDiv,
  parseDecimal,
  safeInt,
  toMicros,
  type WalletCurrency,
  type WalletGate,
} from '@platform/core'
import { assertValidTenantId } from './guards.ts'
import {
  type AutomationBudgetCategory,
  type BuiltinWalletLedger,
  type DailyReconciliationReport,
  type LedgerEntryKind,
  MIN_TOPUP_MICROS_USD,
  type RefundRequestResult,
  type TenantBudgetConfig,
  THIRD_PARTY_UNIT_COSTS_MICROS_USD,
  type ThirdPartyFeeKind,
  type TopupInput,
  type WalletLedgerEntry,
} from './wallet-types.ts'

export * from './wallet-types.ts'

/** A5-17 短期高频充退风控：24 小时滚动窗口与触发阈值 */
const RISK_WINDOW_MS = 24 * 60 * 60 * 1000
const RISK_REFUND_THRESHOLD = 3

/** I4-03 / A5 验收：供应商账单允许偏差上限（100 bps = 1%） */
const VENDOR_DRIFT_LIMIT_BPS = 100

interface HoldRecord {
  readonly holdId: string
  readonly taskKey: string
  readonly category: AutomationBudgetCategory | null
  readonly estimateMicrosUsd: number
  readonly amountMicros: number
  readonly currency: WalletCurrency
  readonly monthKey: string
  readonly dayKey: string
  status: 'ACTIVE' | 'SETTLED' | 'RELEASED'
}

interface TenantWalletState {
  readonly tenantId: string
  exists: boolean
  currency: WalletCurrency | null
  totalBalanceMicros: number
  activeHoldMicros: number
  /** A5-17 决策 88：运营补偿额度可用于消费但不可退款 */
  nonRefundablePromoMicros: number
  /** A5-17 决策 72：尚未在退款中扣除的充值通道手续费（最小货币单位） */
  unrecoveredChannelFeeMinor: number
  budget: TenantBudgetConfig
  readonly entries: WalletLedgerEntry[]
  readonly holds: Map<string, HoldRecord>
  readonly monthlySpendMicros: Map<string, number>
  readonly automationMonthlySpendMicros: Map<string, Map<AutomationBudgetCategory, number>>
  readonly buyerDailySpendMicros: Map<string, Map<'inquiry' | 'chat', number>>
  readonly refundTimestampsMs: number[]
  readonly topupIdem: Map<string, { balanceMicros: number; currency: WalletCurrency }>
  readonly holdIdem: Map<string, HoldTicket>
  readonly settleIdem: Map<string, string>
  readonly releaseIdem: Map<string, string>
  readonly chargeIdem: Set<string>
  readonly thirdPartyFeeIdem: Map<string, { chargedWalletMicros: number; chargedUsdMicros: number }>
  readonly refundIdem: Map<string, RefundRequestResult>
  readonly disputeIdem: Map<string, WalletLedgerEntry>
}

function createEmptyWalletState(tenantId: string): TenantWalletState {
  return {
    tenantId,
    exists: false,
    currency: null,
    totalBalanceMicros: 0,
    activeHoldMicros: 0,
    nonRefundablePromoMicros: 0,
    unrecoveredChannelFeeMinor: 0,
    budget: {},
    entries: [],
    holds: new Map(),
    monthlySpendMicros: new Map(),
    automationMonthlySpendMicros: new Map(),
    buyerDailySpendMicros: new Map(),
    refundTimestampsMs: [],
    topupIdem: new Map(),
    holdIdem: new Map(),
    settleIdem: new Map(),
    releaseIdem: new Map(),
    chargeIdem: new Set(),
    thirdPartyFeeIdem: new Map(),
    refundIdem: new Map(),
    disputeIdem: new Map(),
  }
}

function assertNonEmptyKey(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${field} 不能为空`)
  }
  return value.trim()
}

function assertValidMarkupBps(markupBps: number): number {
  if (!Number.isInteger(markupBps) || markupBps < MARKUP_BPS_MIN || markupBps > MARKUP_BPS_MAX) {
    throw new AppError('invalid_input', `加价率必须在 ${MARKUP_BPS_MIN}..${MARKUP_BPS_MAX} bps 之间`)
  }
  return markupBps
}

function validateBudgetConfig(config: TenantBudgetConfig): TenantBudgetConfig {
  const checkCap = (v: number | undefined, label: string): void => {
    if (v === undefined) return
    if (safeInt(v, label) < 0) {
      throw new AppError('invalid_input', `${label} 不能为负数`)
    }
  }
  checkCap(config.monthlyTotalCapMicros, 'monthlyTotalCapMicros')
  if (config.automationMonthlyCapsMicros) {
    for (const [k, v] of Object.entries(config.automationMonthlyCapsMicros)) {
      checkCap(v, `automationMonthlyCapsMicros.${k}`)
    }
  }
  if (config.buyerTriggeredDailyCapsMicros) {
    for (const [k, v] of Object.entries(config.buyerTriggeredDailyCapsMicros)) {
      checkCap(v, `buyerTriggeredDailyCapsMicros.${k}`)
    }
  }
  return {
    monthlyTotalCapMicros: config.monthlyTotalCapMicros,
    automationMonthlyCapsMicros: config.automationMonthlyCapsMicros ? { ...config.automationMonthlyCapsMicros } : undefined,
    buyerTriggeredDailyCapsMicros: config.buyerTriggeredDailyCapsMicros ? { ...config.buyerTriggeredDailyCapsMicros } : undefined,
  }
}

/** 按 taskKey 前缀归类自动化/买家触发预算域（A5-13 / A5-22） */
function resolveTaskCategory(taskKey: string): AutomationBudgetCategory | null {
  const head = taskKey.trim().split(/[.:/]/)[0]
  if (head === 'social' || head === 'inquiry' || head === 'chat' || head === 'weekly_report') {
    return head
  }
  return null
}

function formatUtcMonth(date: Date): string {
  return date.toISOString().slice(0, 7)
}

function formatUtcDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function fxPairKey(base: string, quote: string): string {
  return `${base}->${quote}`
}

/** 计算给定月份/日与类别下的在途活跃冻结占用预算 */
function sumActiveHoldBudget(
  wallet: TenantWalletState,
  monthKey: string,
  dayKey: string,
  category: AutomationBudgetCategory | null,
): { monthTotal: number; monthCategory: number; dayBuyerCategory: number } {
  let monthTotal = 0
  let monthCategory = 0
  let dayBuyerCategory = 0
  for (const hold of wallet.holds.values()) {
    if (hold.status !== 'ACTIVE') continue
    if (hold.monthKey === monthKey) {
      monthTotal = safeInt(monthTotal + hold.amountMicros)
      if (category !== null && hold.category === category) {
        monthCategory = safeInt(monthCategory + hold.amountMicros)
      }
    }
    if ((category === 'inquiry' || category === 'chat') && hold.dayKey === dayKey && hold.category === category) {
      dayBuyerCategory = safeInt(dayBuyerCategory + hold.amountMicros)
    }
  }
  return { monthTotal, monthCategory, dayBuyerCategory }
}

/** A5-13 / A5-22：校验月度总预算、自动化分项月预算与买家触发日上限 */
function assertWithinBudgets(wallet: TenantWalletState, walletMicros: number, category: AutomationBudgetCategory | null, nowDate: Date): void {
  const monthKey = formatUtcMonth(nowDate)
  const dayKey = formatUtcDay(nowDate)
  const held = sumActiveHoldBudget(wallet, monthKey, dayKey, category)

  const monthlyCap = wallet.budget.monthlyTotalCapMicros
  if (monthlyCap !== undefined) {
    const spent = wallet.monthlySpendMicros.get(monthKey) ?? 0
    if (safeInt(spent + held.monthTotal + walletMicros) > monthlyCap) {
      throw new AppError('budget_exceeded', '已超出月度总预算上限', { monthKey, monthlyCap, spent })
    }
  }

  if (category !== null) {
    const autoCap = wallet.budget.automationMonthlyCapsMicros?.[category]
    if (autoCap !== undefined) {
      const catSpent = wallet.automationMonthlySpendMicros.get(monthKey)?.get(category) ?? 0
      if (safeInt(catSpent + held.monthCategory + walletMicros) > autoCap) {
        throw new AppError('budget_exceeded', `已超出 ${category} 自动化月度预算上限`, { monthKey, category, autoCap, catSpent })
      }
    }

    if (category === 'inquiry' || category === 'chat') {
      const dailyCap = wallet.budget.buyerTriggeredDailyCapsMicros?.[category]
      if (dailyCap !== undefined) {
        const daySpent = wallet.buyerDailySpendMicros.get(dayKey)?.get(category) ?? 0
        if (safeInt(daySpent + held.dayBuyerCategory + walletMicros) > dailyCap) {
          throw new AppError('budget_exceeded', `已超出买家触发 ${category} 每日费用上限`, { dayKey, category, dailyCap, daySpent })
        }
      }
    }
  }
}

function recordBudgetSpend(wallet: TenantWalletState, walletMicros: number, category: AutomationBudgetCategory | null, nowDate: Date): void {
  const monthKey = formatUtcMonth(nowDate)
  const dayKey = formatUtcDay(nowDate)

  wallet.monthlySpendMicros.set(monthKey, safeInt((wallet.monthlySpendMicros.get(monthKey) ?? 0) + walletMicros))

  if (category !== null) {
    let monthCats = wallet.automationMonthlySpendMicros.get(monthKey)
    if (!monthCats) {
      monthCats = new Map()
      wallet.automationMonthlySpendMicros.set(monthKey, monthCats)
    }
    monthCats.set(category, safeInt((monthCats.get(category) ?? 0) + walletMicros))

    if (category === 'inquiry' || category === 'chat') {
      let dayCats = wallet.buyerDailySpendMicros.get(dayKey)
      if (!dayCats) {
        dayCats = new Map()
        wallet.buyerDailySpendMicros.set(dayKey, dayCats)
      }
      dayCats.set(category, safeInt((dayCats.get(category) ?? 0) + walletMicros))
    }
  }
}

/** 创建基于本地确定性预付账本的 BuiltinWalletLedger 与并发安全 WalletGate */
export function createBuiltinWalletLedger(opts?: { now?: () => Date; markupBps?: number }): BuiltinWalletLedger {
  const nowFn = opts?.now ?? (() => new Date())
  let currentMarkupBps = opts?.markupBps !== undefined ? assertValidMarkupBps(opts.markupBps) : MARKUP_BPS_DEFAULT
  let nextSeq = 0

  const wallets = new Map<string, TenantWalletState>()
  const tenantLocks = new Map<string, Promise<void>>()
  const fxRates = new Map<string, FxRate>()
  const usedBankReferences = new Set<string>()
  const gateCache = new Map<string, WalletGate>()

  function getOrCreateWallet(tenantId: string): TenantWalletState {
    let wallet = wallets.get(tenantId)
    if (!wallet) {
      wallet = createEmptyWalletState(tenantId)
      wallets.set(tenantId, wallet)
    }
    return wallet
  }

  /** 每租户串行化原子临界区（Promise Mutex），确保 50+ 并发任务不发生异步交织透支 */
  async function withTenantLock<T>(tenantId: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = tenantLocks.get(tenantId) ?? Promise.resolve()
    let release: () => void = () => {}
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    tenantLocks.set(tenantId, current)
    await prev
    try {
      return await fn()
    } finally {
      if (tenantLocks.get(tenantId) === current) {
        tenantLocks.delete(tenantId)
      }
      release()
    }
  }

  function resolveFxRate(from: WalletCurrency, to: WalletCurrency): FxRate | null {
    if (from === to) return null
    const direct = fxRates.get(fxPairKey(from, to))
    if (direct) return direct
    const inverse = fxRates.get(fxPairKey(to, from))
    if (inverse) return inverse
    throw new AppError('precondition_failed', `缺少 ${from} → ${to} 当日参考汇率`)
  }

  function tryResolveFxRate(from: WalletCurrency, to: WalletCurrency): FxRate | null {
    if (from === to) return null
    return fxRates.get(fxPairKey(from, to)) ?? fxRates.get(fxPairKey(to, from)) ?? null
  }

  function convertWalletToUsdBestEffort(walletMicros: number, currency: WalletCurrency): { fx: FxRate | null; amountUsdMicros: number } {
    const fx = tryResolveFxRate(currency, 'USD')
    const amountUsdMicros = currency === 'USD' ? walletMicros : fx ? convertMicros(walletMicros, currency, 'USD', fx, 'half_up') : 0
    return { fx, amountUsdMicros }
  }

  function appendEntry(
    wallet: TenantWalletState,
    params: {
      kind: LedgerEntryKind
      deltaMicros: number
      currency: WalletCurrency
      amountUsdMicros: number
      fx: FxRate | null
      taskKey: string | null
      idempotencyKey: string
      createdAtIso: string
      meta?: Record<string, unknown>
    },
  ): WalletLedgerEntry {
    nextSeq += 1
    const entry: WalletLedgerEntry = {
      id: `wl-${wallet.tenantId}-${nextSeq}`,
      tenantId: wallet.tenantId,
      kind: params.kind,
      deltaMicros: params.deltaMicros,
      balanceAfterMicros: wallet.totalBalanceMicros,
      currency: params.currency,
      amountUsdMicros: params.amountUsdMicros,
      fxVersion: params.fx ? params.fx.version : null,
      fxRate: params.fx ? params.fx.rate : null,
      taskKey: params.taskKey,
      idempotencyKey: params.idempotencyKey,
      createdAtIso: params.createdAtIso,
      meta: params.meta,
    }
    wallet.entries.push(entry)
    return entry
  }

  function debitWallet(wallet: TenantWalletState, walletMicros: number): void {
    wallet.totalBalanceMicros = safeInt(wallet.totalBalanceMicros - walletMicros)
    // 优先保持不可退补偿金不超过当前总余额（先花实付，实付耗尽后消耗补偿金）
    if (wallet.nonRefundablePromoMicros > wallet.totalBalanceMicros) {
      wallet.nonRefundablePromoMicros = wallet.totalBalanceMicros
    }
  }

  /** 即时扣费公共路径（用于模型用量 USAGE_CHARGE 与第三方按次费用 THIRD_PARTY_FEE） */
  function executeImmediateDebit(
    wallet: TenantWalletState,
    params: {
      kind: 'USAGE_CHARGE' | 'THIRD_PARTY_FEE'
      costUsdMicros: number
      taskKey: string
      category: AutomationBudgetCategory | null
      idempotencyKey: string
      insufficientMessage: string
      meta?: Record<string, unknown>
    },
  ): { chargedWalletMicros: number; chargedUsdMicros: number } {
    if (!wallet.exists || wallet.currency === null) {
      throw new AppError('insufficient_balance', params.insufficientMessage)
    }

    const fx = resolveFxRate('USD', wallet.currency)
    const chargedWalletMicros = convertMicros(params.costUsdMicros, 'USD', wallet.currency, fx, 'half_up')
    const availableMicros = safeInt(wallet.totalBalanceMicros - wallet.activeHoldMicros)
    if (availableMicros < chargedWalletMicros) {
      throw new AppError('insufficient_balance', params.insufficientMessage, {
        availableMicros,
        requiredMicros: chargedWalletMicros,
      })
    }

    const nowDate = nowFn()
    assertWithinBudgets(wallet, chargedWalletMicros, params.category, nowDate)

    debitWallet(wallet, chargedWalletMicros)
    recordBudgetSpend(wallet, chargedWalletMicros, params.category, nowDate)

    appendEntry(wallet, {
      kind: params.kind,
      deltaMicros: -chargedWalletMicros,
      currency: wallet.currency,
      amountUsdMicros: params.costUsdMicros,
      fx,
      taskKey: params.taskKey,
      idempotencyKey: params.idempotencyKey,
      createdAtIso: nowDate.toISOString(),
      meta: params.meta,
    })

    return {
      chargedWalletMicros,
      chargedUsdMicros: params.costUsdMicros,
    }
  }

  function createGateForTenant(tenantId: string): WalletGate {
    const tid = assertValidTenantId(tenantId)
    return {
      async hold(input: { taskKey: string; estimateMicrosUsd: number; idempotencyKey: string }): Promise<HoldTicket> {
        const taskKey = assertNonEmptyKey(input.taskKey, 'taskKey')
        const idempotencyKey = assertNonEmptyKey(input.idempotencyKey, 'idempotencyKey')
        const estimateMicrosUsd = safeInt(input.estimateMicrosUsd, 'estimateMicrosUsd')
        if (estimateMicrosUsd <= 0) {
          throw new AppError('invalid_input', 'estimateMicrosUsd 必须为正整数')
        }

        return withTenantLock(tid, () => {
          const wallet = getOrCreateWallet(tid)
          const existing = wallet.holdIdem.get(idempotencyKey)
          if (existing) {
            return { ...existing }
          }

          if (!wallet.exists || wallet.currency === null) {
            throw new AppError('insufficient_balance', '租户尚未充值，无可用余额')
          }

          const fx = resolveFxRate('USD', wallet.currency)
          const holdWalletMicros = convertMicros(estimateMicrosUsd, 'USD', wallet.currency, fx, 'half_up')
          const availableMicros = safeInt(wallet.totalBalanceMicros - wallet.activeHoldMicros)
          if (availableMicros < holdWalletMicros) {
            throw new AppError('insufficient_balance', '可用余额不足以冻结预估额度', {
              availableMicros,
              requiredMicros: holdWalletMicros,
            })
          }

          const nowDate = nowFn()
          const category = resolveTaskCategory(taskKey)
          assertWithinBudgets(wallet, holdWalletMicros, category, nowDate)

          nextSeq += 1
          const holdId = `hold-${tid}-${nextSeq}`
          const record: HoldRecord = {
            holdId,
            taskKey,
            category,
            estimateMicrosUsd,
            amountMicros: holdWalletMicros,
            currency: wallet.currency,
            monthKey: formatUtcMonth(nowDate),
            dayKey: formatUtcDay(nowDate),
            status: 'ACTIVE',
          }

          wallet.holds.set(holdId, record)
          wallet.activeHoldMicros = safeInt(wallet.activeHoldMicros + holdWalletMicros)

          const ticket: HoldTicket = {
            holdId,
            amountMicros: holdWalletMicros,
            currency: wallet.currency,
          }
          wallet.holdIdem.set(idempotencyKey, ticket)
          return { ...ticket }
        })
      },

      async settle(input: { holdId: string; actualMicrosUsd: number; idempotencyKey: string }): Promise<void> {
        const holdId = assertNonEmptyKey(input.holdId, 'holdId')
        const idempotencyKey = assertNonEmptyKey(input.idempotencyKey, 'idempotencyKey')
        const actualMicrosUsd = safeInt(input.actualMicrosUsd, 'actualMicrosUsd')
        if (actualMicrosUsd < 0) {
          throw new AppError('invalid_input', 'actualMicrosUsd 不能为负数')
        }

        return withTenantLock(tid, () => {
          const wallet = getOrCreateWallet(tid)
          const settledHoldId = wallet.settleIdem.get(idempotencyKey)
          if (settledHoldId !== undefined) {
            if (settledHoldId === holdId) return
            throw new AppError('idempotency_conflict', 'idempotencyKey 已绑定到其他 holdId')
          }

          const hold = wallet.holds.get(holdId)
          if (!hold) {
            throw new AppError('not_found', `未找到租户 ${tid} 的冻结单 ${holdId}`)
          }
          if (hold.status !== 'ACTIVE') {
            throw new AppError('invalid_transition', `冻结单 ${holdId} 当前状态为 ${hold.status}，无法重复结算`)
          }
          if (!wallet.exists || wallet.currency === null) {
            throw new AppError('precondition_failed', '钱包尚未初始化')
          }

          // A5-10 决策 85：实际消耗超过预估 1.5 倍时熔断停下，保留原冻结等待商户确认
          if (BigInt(actualMicrosUsd) * 2n > BigInt(hold.estimateMicrosUsd) * 3n) {
            throw new AppError('precondition_failed', '实际消耗超过预估上限的 1.5 倍，需商户确认后结算', {
              holdId,
              estimateMicrosUsd: hold.estimateMicrosUsd,
              actualMicrosUsd,
            })
          }

          const fx = resolveFxRate('USD', wallet.currency)
          const actualWalletMicros = convertMicros(actualMicrosUsd, 'USD', wallet.currency, fx, 'half_up')
          const availableAfterRelease = safeInt(wallet.totalBalanceMicros - (wallet.activeHoldMicros - hold.amountMicros))
          if (availableAfterRelease < actualWalletMicros) {
            throw new AppError('insufficient_balance', '可用余额不足以补足超出预估的结算差额', {
              availableAfterRelease,
              actualWalletMicros,
            })
          }

          const nowDate = nowFn()
          hold.status = 'SETTLED'
          wallet.activeHoldMicros = safeInt(wallet.activeHoldMicros - hold.amountMicros)
          debitWallet(wallet, actualWalletMicros)
          recordBudgetSpend(wallet, actualWalletMicros, hold.category, nowDate)

          appendEntry(wallet, {
            kind: 'HOLD_SETTLE',
            deltaMicros: -actualWalletMicros,
            currency: wallet.currency,
            amountUsdMicros: actualMicrosUsd,
            fx,
            taskKey: hold.taskKey,
            idempotencyKey,
            createdAtIso: nowDate.toISOString(),
            meta: {
              holdId,
              estimateMicrosUsd: hold.estimateMicrosUsd,
              heldWalletMicros: hold.amountMicros,
            },
          })
          wallet.settleIdem.set(idempotencyKey, holdId)
        })
      },

      async release(input: { holdId: string; idempotencyKey: string }): Promise<void> {
        const holdId = assertNonEmptyKey(input.holdId, 'holdId')
        const idempotencyKey = assertNonEmptyKey(input.idempotencyKey, 'idempotencyKey')

        return withTenantLock(tid, () => {
          const wallet = getOrCreateWallet(tid)
          const releasedHoldId = wallet.releaseIdem.get(idempotencyKey)
          if (releasedHoldId !== undefined) {
            if (releasedHoldId === holdId) return
            throw new AppError('idempotency_conflict', 'idempotencyKey 已绑定到其他 holdId')
          }

          const hold = wallet.holds.get(holdId)
          if (!hold) {
            // 跨租户访问他人 holdId 或不存在，统一返回 not_found 不泄露他户信息
            throw new AppError('not_found', `未找到租户 ${tid} 的冻结单 ${holdId}`)
          }
          if (hold.status !== 'ACTIVE') {
            throw new AppError('invalid_transition', `冻结单 ${holdId} 当前状态为 ${hold.status}，无法释放`)
          }

          hold.status = 'RELEASED'
          wallet.activeHoldMicros = safeInt(wallet.activeHoldMicros - hold.amountMicros)
          wallet.releaseIdem.set(idempotencyKey, holdId)
        })
      },

      async charge(input: { taskKey: string; costMicrosUsd: number; idempotencyKey: string; meta?: Record<string, unknown> }): Promise<void> {
        const taskKey = assertNonEmptyKey(input.taskKey, 'taskKey')
        const idempotencyKey = assertNonEmptyKey(input.idempotencyKey, 'idempotencyKey')
        const costMicrosUsd = safeInt(input.costMicrosUsd, 'costMicrosUsd')
        if (costMicrosUsd < 0) {
          throw new AppError('invalid_input', 'costMicrosUsd 不能为负数')
        }

        return withTenantLock(tid, () => {
          const wallet = getOrCreateWallet(tid)
          if (wallet.chargeIdem.has(idempotencyKey)) {
            return
          }

          executeImmediateDebit(wallet, {
            kind: 'USAGE_CHARGE',
            costUsdMicros: costMicrosUsd,
            taskKey,
            category: resolveTaskCategory(taskKey),
            idempotencyKey,
            insufficientMessage: '可用余额不足以扣费',
            meta: input.meta ? { ...input.meta } : undefined,
          })
          wallet.chargeIdem.add(idempotencyKey)
        })
      },

      async available(): Promise<{ availableMicros: number; currency: string } | null> {
        return withTenantLock(tid, () => {
          const wallet = wallets.get(tid)
          if (!wallet?.exists || wallet.currency === null) {
            return null
          }
          return {
            availableMicros: safeInt(wallet.totalBalanceMicros - wallet.activeHoldMicros),
            currency: wallet.currency,
          }
        })
      },
    }
  }

  return {
    gateForTenant(tenantId: string): WalletGate {
      const tid = assertValidTenantId(tenantId)
      let gate = gateCache.get(tid)
      if (!gate) {
        gate = createGateForTenant(tid)
        gateCache.set(tid, gate)
      }
      return gate
    },

    upsertFxRate(rate: FxRate): void {
      if (!isCurrencyCode(rate.base) || !isCurrencyCode(rate.quote)) {
        throw new AppError('invalid_input', '汇率币种代码格式非法')
      }
      if (rate.base === rate.quote) {
        throw new AppError('invalid_input', '基准币种与报价币种不能相同')
      }
      const scaled = parseDecimal(rate.rate, 8, 'fx rate')
      if (scaled <= 0) {
        throw new AppError('invalid_input', '汇率必须为正数')
      }
      assertNonEmptyKey(rate.version, 'fx version')
      fxRates.set(fxPairKey(rate.base, rate.quote), { ...rate })
    },

    setMarkupBps(markupBps: number): void {
      currentMarkupBps = assertValidMarkupBps(markupBps)
    },

    setTenantBudget(tenantId: string, config: TenantBudgetConfig): void {
      const tid = assertValidTenantId(tenantId)
      const validated = validateBudgetConfig(config)
      const wallet = getOrCreateWallet(tid)
      wallet.budget = validated
    },

    async topup(input: TopupInput): Promise<{ balanceMicros: number; currency: WalletCurrency; deduplicated: boolean }> {
      const tid = assertValidTenantId(input.tenantId)
      const idempotencyKey = assertNonEmptyKey(input.idempotencyKey, 'idempotencyKey')

      if (!isWalletCurrency(input.amount.currency)) {
        throw new AppError('invalid_input', `不支持的钱包币种: ${input.amount.currency}`)
      }
      const currency = input.amount.currency
      const amountMinor = safeInt(input.amount.amount, 'topup amount')
      if (amountMinor <= 0) {
        throw new AppError('invalid_input', '充值金额必须为正整数')
      }

      const channelFeeMinor = input.channelFeeMinor === undefined ? 0 : safeInt(input.channelFeeMinor, 'channelFeeMinor')
      if (channelFeeMinor < 0) {
        throw new AppError('invalid_input', '充值通道手续费不能为负数')
      }

      let normalizedBankRef: string | undefined
      if (input.channel === 'BANK_TRANSFER') {
        normalizedBankRef = assertNonEmptyKey(input.bankReference, 'bankReference')
      }

      return withTenantLock(tid, () => {
        const wallet = getOrCreateWallet(tid)
        const existing = wallet.topupIdem.get(idempotencyKey)
        if (existing) {
          return {
            balanceMicros: existing.balanceMicros,
            currency: existing.currency,
            deduplicated: true,
          }
        }

        // A5-05：首次充值锁定钱包币种，后续异币种充值拒绝
        if (wallet.exists && wallet.currency !== currency) {
          throw new AppError('conflict', `钱包币种已锁定为 ${wallet.currency}，不允许使用 ${currency} 充值`)
        }

        const topupMicros = toMicros(money(amountMinor, currency))
        let fx: FxRate | null = null
        let amountUsdMicros = 0

        if (input.channel === 'PROMO_COMPENSATION') {
          const usdConv = convertWalletToUsdBestEffort(topupMicros, currency)
          fx = usdConv.fx
          amountUsdMicros = usdConv.amountUsdMicros
        } else {
          // A5-06 决策 84：正常充值折算后不得低于 10 USD
          fx = resolveFxRate(currency, 'USD')
          amountUsdMicros = convertMicros(topupMicros, currency, 'USD', fx, 'half_up')
          if (amountUsdMicros < MIN_TOPUP_MICROS_USD) {
            throw new AppError('invalid_input', '单次充值不得低于 10 USD 等值', {
              amountUsdMicros,
              minTopupMicrosUsd: MIN_TOPUP_MICROS_USD,
            })
          }
        }

        // A5-06 决策 103：银行流水号全平台唯一防重复入账
        if (normalizedBankRef !== undefined) {
          if (usedBankReferences.has(normalizedBankRef)) {
            throw new AppError('conflict', `银行流水号 ${normalizedBankRef} 已入账，禁止重复入账`)
          }
          usedBankReferences.add(normalizedBankRef)
        }

        if (!wallet.exists) {
          wallet.exists = true
          wallet.currency = currency
        }
        wallet.totalBalanceMicros = safeInt(wallet.totalBalanceMicros + topupMicros)

        let entryKind: LedgerEntryKind
        if (input.channel === 'PROMO_COMPENSATION') {
          entryKind = 'PROMO_CREDIT'
          wallet.nonRefundablePromoMicros = safeInt(wallet.nonRefundablePromoMicros + topupMicros)
        } else {
          entryKind = input.channel === 'BANK_TRANSFER' ? 'TOPUP_BANK_TRANSFER' : 'TOPUP_GATEWAY'
          wallet.unrecoveredChannelFeeMinor = safeInt(wallet.unrecoveredChannelFeeMinor + channelFeeMinor)
        }

        const nowDate = nowFn()
        appendEntry(wallet, {
          kind: entryKind,
          deltaMicros: topupMicros,
          currency,
          amountUsdMicros,
          fx,
          taskKey: null,
          idempotencyKey,
          createdAtIso: nowDate.toISOString(),
          meta: {
            channel: input.channel,
            ...(channelFeeMinor > 0 ? { channelFeeMinor } : {}),
            ...(normalizedBankRef !== undefined ? { bankReference: normalizedBankRef } : {}),
          },
        })

        const result = {
          balanceMicros: wallet.totalBalanceMicros,
          currency,
        }
        wallet.topupIdem.set(idempotencyKey, result)
        return { ...result, deduplicated: false }
      })
    },

    async chargeThirdPartyFee(input: {
      tenantId: string
      feeKind: ThirdPartyFeeKind
      units?: number
      idempotencyKey: string
    }): Promise<{ chargedWalletMicros: number; chargedUsdMicros: number }> {
      const tid = assertValidTenantId(input.tenantId)
      const idempotencyKey = assertNonEmptyKey(input.idempotencyKey, 'idempotencyKey')
      if (typeof input.feeKind !== 'string' || !Object.hasOwn(THIRD_PARTY_UNIT_COSTS_MICROS_USD, input.feeKind)) {
        throw new AppError('invalid_input', `未知的第三方计费项目: ${String(input.feeKind)}`)
      }
      const units = input.units === undefined ? 1 : safeInt(input.units, 'units')
      if (units <= 0) {
        throw new AppError('invalid_input', 'units 必须为正整数')
      }

      return withTenantLock(tid, () => {
        const wallet = getOrCreateWallet(tid)
        const existing = wallet.thirdPartyFeeIdem.get(idempotencyKey)
        if (existing) {
          return { ...existing }
        }

        const rawUnitCost = THIRD_PARTY_UNIT_COSTS_MICROS_USD[input.feeKind]
        const rawTotalUsdMicros = safeInt(BigInt(rawUnitCost) * BigInt(units), 'rawTotalUsdMicros')
        const chargedUsdMicros = applyMarkup(rawTotalUsdMicros, currentMarkupBps)

        const result = executeImmediateDebit(wallet, {
          kind: 'THIRD_PARTY_FEE',
          costUsdMicros: chargedUsdMicros,
          taskKey: `third_party.${input.feeKind}`,
          category: null,
          idempotencyKey,
          insufficientMessage: '可用余额不足以扣除第三方按次费用',
          meta: {
            feeKind: input.feeKind,
            units,
            rawTotalUsdMicros,
            markupBps: currentMarkupBps,
          },
        })

        wallet.thirdPartyFeeIdem.set(idempotencyKey, result)
        return { ...result }
      })
    },

    async requestRefund(input: { tenantId: string; amountMinor?: number; idempotencyKey: string }): Promise<RefundRequestResult> {
      const tid = assertValidTenantId(input.tenantId)
      const idempotencyKey = assertNonEmptyKey(input.idempotencyKey, 'idempotencyKey')
      if (input.amountMinor !== undefined) {
        const requestedMinor = safeInt(input.amountMinor, 'amountMinor')
        if (requestedMinor <= 0) {
          throw new AppError('invalid_input', '退款金额必须为正整数')
        }
      }

      return withTenantLock(tid, () => {
        const wallet = getOrCreateWallet(tid)
        const existing = wallet.refundIdem.get(idempotencyKey)
        if (existing) {
          return { ...existing }
        }

        if (!wallet.exists || wallet.currency === null) {
          throw new AppError('precondition_failed', '租户钱包不存在或尚未充值，无可退余额')
        }

        const currency = wallet.currency
        const availableMicros = safeInt(wallet.totalBalanceMicros - wallet.activeHoldMicros)
        // A5-17 决策 88：运营补偿额度不可退
        const maxRefundableMicros = Math.max(0, safeInt(availableMicros - wallet.nonRefundablePromoMicros))
        const maxRefundableMinor = microsToMoney(maxRefundableMicros, currency, 'down').amount

        const refundMinor = input.amountMinor !== undefined ? safeInt(input.amountMinor, 'amountMinor') : maxRefundableMinor
        if (refundMinor <= 0 || refundMinor > maxRefundableMinor) {
          throw new AppError('precondition_failed', '可退实付余额不足（运营补偿额度不可退）', {
            requestedMinor: refundMinor,
            maxRefundableMinor,
          })
        }

        const debitedWalletMicros = toMicros(money(refundMinor, currency))
        if (debitedWalletMicros > maxRefundableMicros) {
          throw new AppError('precondition_failed', '可退实付余额不足')
        }

        // A5-17 决策 72：扣除尚未回收的充值通道手续费
        const feeDeductedMinor = Math.min(refundMinor, wallet.unrecoveredChannelFeeMinor)
        const netPayoutMinor = safeInt(refundMinor - feeDeductedMinor)
        wallet.unrecoveredChannelFeeMinor = safeInt(wallet.unrecoveredChannelFeeMinor - feeDeductedMinor)

        const nowDate = nowFn()
        const nowMs = nowDate.getTime()
        const windowStart = nowMs - RISK_WINDOW_MS
        while (wallet.refundTimestampsMs.length > 0 && (wallet.refundTimestampsMs[0] ?? 0) < windowStart) {
          wallet.refundTimestampsMs.shift()
        }
        wallet.refundTimestampsMs.push(nowMs)
        const flaggedForRiskQueue = wallet.refundTimestampsMs.length >= RISK_REFUND_THRESHOLD

        const { fx, amountUsdMicros } = convertWalletToUsdBestEffort(debitedWalletMicros, currency)
        debitWallet(wallet, debitedWalletMicros)
        nextSeq += 1
        const refundId = `refund-${tid}-${nextSeq}`

        appendEntry(wallet, {
          kind: 'REFUND',
          deltaMicros: -debitedWalletMicros,
          currency,
          amountUsdMicros,
          fx,
          taskKey: null,
          idempotencyKey,
          createdAtIso: nowDate.toISOString(),
          meta: {
            refundId,
            refundMinor,
            feeDeductedMinor,
            netPayoutMinor,
            flaggedForRiskQueue,
          },
        })

        const result: RefundRequestResult = {
          refundId,
          tenantId: tid,
          currency,
          debitedWalletMicros,
          feeDeductedMinor,
          netPayoutMinor,
          flaggedForRiskQueue,
        }
        wallet.refundIdem.set(idempotencyKey, result)
        return { ...result }
      })
    },

    async postDisputeAdjustment(input: {
      tenantId: string
      creditMicros: number
      ticketId: string
      reason: string
      idempotencyKey: string
    }): Promise<WalletLedgerEntry> {
      const tid = assertValidTenantId(input.tenantId)
      const creditMicros = safeInt(input.creditMicros, 'creditMicros')
      if (creditMicros <= 0) {
        throw new AppError('invalid_input', '争议冲正金额必须为正整数')
      }
      const ticketId = assertNonEmptyKey(input.ticketId, 'ticketId')
      const reason = assertNonEmptyKey(input.reason, 'reason')
      const idempotencyKey = assertNonEmptyKey(input.idempotencyKey, 'idempotencyKey')

      return withTenantLock(tid, () => {
        const wallet = getOrCreateWallet(tid)
        const existing = wallet.disputeIdem.get(idempotencyKey)
        if (existing) {
          return { ...existing }
        }

        if (!wallet.exists || wallet.currency === null) {
          throw new AppError('precondition_failed', '租户钱包尚未初始化，无法执行账单争议冲正')
        }

        const currency = wallet.currency
        wallet.totalBalanceMicros = safeInt(wallet.totalBalanceMicros + creditMicros)
        const { fx, amountUsdMicros } = convertWalletToUsdBestEffort(creditMicros, currency)

        const entry = appendEntry(wallet, {
          kind: 'DISPUTE_ADJUSTMENT',
          deltaMicros: creditMicros,
          currency,
          amountUsdMicros,
          fx,
          taskKey: null,
          idempotencyKey,
          createdAtIso: nowFn().toISOString(),
          meta: { ticketId, reason },
        })
        wallet.disputeIdem.set(idempotencyKey, entry)
        return { ...entry }
      })
    },

    getWalletSnapshot(tenantId: string) {
      const wallet = wallets.get(tenantId.trim())
      if (!wallet?.exists || wallet.currency === null) {
        return {
          exists: false,
          currency: null,
          totalBalanceMicros: 0,
          activeHoldMicros: 0,
          availableMicros: 0,
          nonRefundablePromoMicros: 0,
        }
      }
      return {
        exists: true,
        currency: wallet.currency,
        totalBalanceMicros: wallet.totalBalanceMicros,
        activeHoldMicros: wallet.activeHoldMicros,
        availableMicros: safeInt(wallet.totalBalanceMicros - wallet.activeHoldMicros),
        nonRefundablePromoMicros: wallet.nonRefundablePromoMicros,
      }
    },

    listEntries(tenantId: string): readonly WalletLedgerEntry[] {
      const wallet = wallets.get(tenantId.trim())
      return wallet ? [...wallet.entries] : []
    },

    reconcileDaily(input?: { platformRecordedRawUsdMicros?: number; vendorBilledUsdMicros?: number }): DailyReconciliationReport {
      let checkedTenants = 0
      const gateLedgerMismatches: { tenantId: string; gateAvailableMicros: number; expectedAvailableMicros: number }[] = []

      for (const wallet of wallets.values()) {
        if (!wallet.exists) continue
        checkedTenants += 1

        let ledgerSumBig = 0n
        for (const entry of wallet.entries) {
          ledgerSumBig += BigInt(entry.deltaMicros)
        }
        const ledgerSumMicros = safeInt(ledgerSumBig, 'ledgerSumMicros')

        let activeHoldsBig = 0n
        for (const hold of wallet.holds.values()) {
          if (hold.status === 'ACTIVE') {
            activeHoldsBig += BigInt(hold.amountMicros)
          }
        }
        const expectedHoldMicros = safeInt(activeHoldsBig, 'expectedHoldMicros')
        const expectedAvailableMicros = safeInt(ledgerSumMicros - expectedHoldMicros)
        const gateAvailableMicros = safeInt(wallet.totalBalanceMicros - wallet.activeHoldMicros)

        if (
          gateAvailableMicros !== expectedAvailableMicros ||
          wallet.totalBalanceMicros !== ledgerSumMicros ||
          wallet.activeHoldMicros !== expectedHoldMicros
        ) {
          gateLedgerMismatches.push({
            tenantId: wallet.tenantId,
            gateAvailableMicros,
            expectedAvailableMicros,
          })
        }
      }

      let vendorDriftBps = 0
      if (input?.platformRecordedRawUsdMicros !== undefined || input?.vendorBilledUsdMicros !== undefined) {
        const platform = safeInt(input.platformRecordedRawUsdMicros ?? 0, 'platformRecordedRawUsdMicros')
        const vendor = safeInt(input.vendorBilledUsdMicros ?? 0, 'vendorBilledUsdMicros')
        if (platform < 0 || vendor < 0) {
          throw new AppError('invalid_input', '对账成本金额不能为负数')
        }
        const diff = Math.abs(platform - vendor)
        if (diff === 0) {
          vendorDriftBps = 0
        } else if (vendor === 0) {
          vendorDriftBps = 10_000
        } else {
          vendorDriftBps = mulDiv(diff, 10_000, vendor, 'up')
        }
      }

      const vendorDriftExceeded = vendorDriftBps > VENDOR_DRIFT_LIMIT_BPS
      return {
        ok: gateLedgerMismatches.length === 0 && !vendorDriftExceeded,
        checkedTenants,
        gateLedgerMismatches,
        vendorDriftExceeded,
        vendorDriftBps,
      }
    },
  }
}
