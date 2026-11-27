// A5 钱包与按量计费 + I4 计量与成本（Lago builtin 本地确定性预付账本、并发余额闸、五币种汇率折算与对账契约）。

import type { FxRate, Money, WalletCurrency, WalletGate } from '@platform/core'

/** A5-24 第三方按次费用项目与公开美元原价（micros USD） */
export const THIRD_PARTY_UNIT_COSTS_MICROS_USD = {
  x_post: 10_000,
  kyb_verification: 2_000_000,
  login_sms: 50_000,
  whatsapp_notification: 40_000,
  /** 决策 108：社媒聚合原价 $0.004/帖 = 4000 micros USD，加 30% 后 $0.0052 = 5200 micros USD */
  social_aggregator_post: 4_000,
} as const
export type ThirdPartyFeeKind = keyof typeof THIRD_PARTY_UNIT_COSTS_MICROS_USD

/** A5-06 最低充值额：10 美元（10_000_000 micros USD）或等值 */
export const MIN_TOPUP_MICROS_USD = 10_000_000

export type AutomationBudgetCategory = 'social' | 'inquiry' | 'chat' | 'weekly_report'

export interface TenantBudgetConfig {
  readonly monthlyTotalCapMicros?: number
  readonly automationMonthlyCapsMicros?: Partial<Record<AutomationBudgetCategory, number>>
  /** A5-22 买家触发项（询盘处理、站点客服）每日费用上限（钱包币种 micros） */
  readonly buyerTriggeredDailyCapsMicros?: Partial<Record<'inquiry' | 'chat', number>>
}

export type LedgerEntryKind =
  | 'TOPUP_GATEWAY'
  | 'TOPUP_BANK_TRANSFER'
  | 'PROMO_CREDIT'
  | 'USAGE_CHARGE'
  | 'THIRD_PARTY_FEE'
  | 'HOLD_SETTLE'
  | 'REFUND'
  | 'DISPUTE_ADJUSTMENT'

export interface WalletLedgerEntry {
  readonly id: string
  readonly tenantId: string
  readonly kind: LedgerEntryKind
  readonly deltaMicros: number
  readonly balanceAfterMicros: number
  readonly currency: WalletCurrency
  readonly amountUsdMicros: number
  readonly fxVersion: string | null
  readonly fxRate: string | null
  readonly taskKey: string | null
  readonly idempotencyKey: string
  readonly createdAtIso: string
  readonly meta?: Record<string, unknown>
}

export interface TopupInput {
  readonly tenantId: string
  readonly amount: Money
  readonly channel: 'AIRWALLEX' | 'STRIPE' | 'BANK_TRANSFER' | 'PROMO_COMPENSATION'
  /** 支付通道手续费（最小货币单位，原路退款时需扣除，A5-17 决策 72） */
  readonly channelFeeMinor?: number
  /** A5-06 决策 103：银行转账人工入账必填银行流水号，全局唯一防重复入账 */
  readonly bankReference?: string
  readonly idempotencyKey: string
}

export interface RefundRequestResult {
  readonly refundId: string
  readonly tenantId: string
  readonly currency: WalletCurrency
  readonly debitedWalletMicros: number
  readonly feeDeductedMinor: number
  readonly netPayoutMinor: number
  readonly flaggedForRiskQueue: boolean
}

export interface DailyReconciliationReport {
  readonly ok: boolean
  readonly checkedTenants: number
  readonly gateLedgerMismatches: readonly { tenantId: string; gateAvailableMicros: number; expectedAvailableMicros: number }[]
  readonly vendorDriftExceeded: boolean
  readonly vendorDriftBps: number
}

export interface BuiltinWalletLedger {
  /** 获取绑定到特定租户的 @platform/core WalletGate 实例（并发安全、不透支） */
  gateForTenant(tenantId: string): WalletGate
  upsertFxRate(rate: FxRate): void
  setMarkupBps(markupBps: number): void
  setTenantBudget(tenantId: string, config: TenantBudgetConfig): void
  topup(input: TopupInput): Promise<{ balanceMicros: number; currency: WalletCurrency; deduplicated: boolean }>
  chargeThirdPartyFee(input: {
    tenantId: string
    feeKind: ThirdPartyFeeKind
    units?: number
    idempotencyKey: string
  }): Promise<{ chargedWalletMicros: number; chargedUsdMicros: number }>
  requestRefund(input: { tenantId: string; amountMinor?: number; idempotencyKey: string }): Promise<RefundRequestResult>
  postDisputeAdjustment(input: { tenantId: string; creditMicros: number; ticketId: string; reason: string; idempotencyKey: string }): Promise<WalletLedgerEntry>
  getWalletSnapshot(tenantId: string): {
    readonly exists: boolean
    readonly currency: WalletCurrency | null
    readonly totalBalanceMicros: number
    readonly activeHoldMicros: number
    readonly availableMicros: number
    readonly nonRefundablePromoMicros: number
  }
  listEntries(tenantId: string): readonly WalletLedgerEntry[]
  /** A5 验收 + I4：核对余额闸与账本流水零误差，并对比平台记录 USD 成本与供应商账单差异是否 <= 1% */
  reconcileDaily(input?: { platformRecordedRawUsdMicros?: number; vendorBilledUsdMicros?: number }): DailyReconciliationReport
}
