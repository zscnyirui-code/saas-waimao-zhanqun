// E1 报价单与形式发票 + E2 支付机构连接与防诈骗改户冷静期 + E3 收款单与里程碑（乱序回调容忍+小时级主动对账） + E4 零抽佣流水、退款与拒付争议。

import type { PaymentAdapter, PaymentChannel } from '@platform/adapters'
import type { AuditSink, TenantContext } from '@platform/core'

export type QuoteStatus = 'DRAFT' | 'SENT' | 'VIEWED' | 'ACCEPTED' | 'EXPIRED' | 'SUPERSEDED' | 'CONVERTED_TO_ORDER'
export type PaymentRequestStatus = 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'REFUNDED' | 'DISPUTED'
export type IncotermCode = 'EXW' | 'FCA' | 'CPT' | 'CIP' | 'DAP' | 'DPU' | 'DDP' | 'FAS' | 'FOB' | 'CFR' | 'CIF'

export interface QuoteLineItem {
  readonly sku: string
  readonly description: string
  readonly quantity: number
  readonly unitPriceMinor: number
  readonly sourceFactId?: string | null
  readonly unit?: string | null
}

export interface LockedPayoutAccount {
  readonly id: string
  readonly tenantId: string
  readonly channel: PaymentChannel | 'BANK_BENEFICIARY'
  readonly beneficiaryName: string
  readonly maskedAccountDisplay: string
  readonly status: 'PENDING_COOLDOWN' | 'ACTIVE_LOCKED' | 'DISABLED_BY_RISK'
  readonly activatesAtIso: string
}

export interface QuoteVersionRecord {
  readonly id: string
  readonly quoteNumber: string
  readonly version: number
  readonly tenantId: string
  readonly inquiryId: string
  readonly currency: string
  readonly incoterm: IncotermCode
  readonly incotermPlace?: string
  readonly taxResponsibilityHint: string
  readonly lines: readonly QuoteLineItem[]
  readonly totalAmountMinor: number
  readonly payoutAccountId: string
  readonly verificationQrToken: string
  readonly buyerViewToken: string
  readonly validUntilIso: string
  readonly status: QuoteStatus
  readonly approvedByUserId: string | null
}

export interface MilestonePaymentRequest {
  readonly id: string
  readonly tenantId: string
  readonly quoteId: string
  readonly milestoneKind: 'SAMPLE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM'
  readonly amountMinor: number
  readonly currency: string
  readonly channel: PaymentChannel
  readonly checkoutUrl: string
  readonly expiresAtIso: string
  readonly requiresManualRiskReview: boolean
  readonly status: PaymentRequestStatus
}

export interface SettlementLedgerRow {
  readonly id: string
  readonly tenantId: string
  readonly paymentRequestId: string
  readonly grossMinor: number
  readonly pspFeeMinor: number
  /** E4-01 决策 94：平台不抽佣，net === gross - pspFee，无 platformCommission 字段 */
  readonly netMinor: number
  readonly currency: string
  readonly settledAtIso: string
}

export interface ChargebackDisputeRecord {
  readonly id: string
  readonly tenantId: string
  readonly paymentRequestId: string
  readonly evidenceChecklist: readonly string[]
  readonly submitByIso: string
}

export interface TradePaymentsDeps {
  readonly paymentAdapter: PaymentAdapter
  readonly audit: AuditSink
  readonly signingSecret?: string
  readonly now?: () => Date
  /** E4-05 商户拒付率熔断阈值（万分比，默认如 100 bps = 1%） */
  readonly maxChargebackRateBps?: number
}

export interface TradePaymentsService {
  // E2 绑定或变更收款账户（财务/所有者权限 + 步进两步验证 + 所有者同意 + 变更需 24 小时冷静期防冒充改户诈骗 E1-08）
  proposePayoutAccount(
    ctx: TenantContext,
    input: {
      channel: LockedPayoutAccount['channel']
      beneficiaryName: string
      maskedAccountDisplay: string
      stepUpVerified: boolean
      ownerConsented: boolean
    },
  ): Promise<LockedPayoutAccount>
  activateMaturedPayoutAccounts(tenantId: string): readonly LockedPayoutAccount[]
  verifyInvoiceQrToken(qrToken: string): { valid: boolean; beneficiaryName?: string; maskedAccountDisplay?: string; quoteNumber?: string }

  // E1 报价单创建、版本修订（旧版自动 SUPERSEDED 作废）、人工强制批准发送（严禁系统自动发送 E1-04）、买家签名查看
  createQuoteDraft(
    ctx: TenantContext,
    input: {
      inquiryId: string
      currency: string
      incoterm: IncotermCode
      incotermPlace?: string
      lines: readonly QuoteLineItem[]
      payoutAccountId: string
      validUntilIso: string
    },
  ): Promise<QuoteVersionRecord>
  reviseQuote(ctx: TenantContext, quoteId: string, updatedLines: readonly QuoteLineItem[]): Promise<QuoteVersionRecord>
  approveAndSendQuote(ctx: TenantContext, quoteId: string): Promise<QuoteVersionRecord>
  viewQuoteByBuyerToken(buyerViewToken: string): QuoteVersionRecord

  // E3 生成里程碑托管支付链接（零卡号拦截、新商户风控限额）、Webhook 10次重放幂等与乱序容忍（已 SUCCEEDED 不被晚到的 PROCESSING 倒退）、小时级主动对账兜底、财务水单核销
  createMilestonePaymentLink(
    ctx: TenantContext,
    input: {
      quoteId: string
      milestoneKind: MilestonePaymentRequest['milestoneKind']
      amountMinor: number
      channel: PaymentChannel
      expiresAtIso: string
      idempotencyKey: string
      extraPayload?: Record<string, unknown>
    },
  ): Promise<MilestonePaymentRequest>
  ingestPaymentEvent(input: {
    eventId: string
    tenantId: string
    paymentRequestId: string
    reportedStatus: 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'DISPUTED'
    pspFeeMinor?: number
    amountMinor?: number
    currency?: string
  }): Promise<{ deduplicated: boolean; currentStatus: PaymentRequestStatus }>
  reconcilePendingPaymentsWithAdapter(tenantId: string): Promise<{ repairedCount: number }>
  reconcileBankTransferByFinance(
    ctx: TenantContext,
    input: { paymentRequestId: string; bankSlipRef: string; financeNote: string },
  ): Promise<MilestonePaymentRequest>

  // E4 零抽佣流水报表、财务+2FA 原路退款、拒付争议证据包与拒付率超标收款冻结、马来西亚电子发票提示
  listSettlementRows(tenantId: string): readonly SettlementLedgerRow[]
  refundMilestonePayment(
    ctx: TenantContext,
    input: { paymentRequestId: string; amountMinor: number; stepUpVerified: boolean; idempotencyKey: string },
  ): Promise<MilestonePaymentRequest>
  getDisputes(tenantId: string): readonly ChargebackDisputeRecord[]
  isTenantPaymentFrozenByChargebackRate(tenantId: string): boolean
  getTaxComplianceHint(country: string): { merchantSelfManaged: true; eInvoiceHint: string | null }
}
