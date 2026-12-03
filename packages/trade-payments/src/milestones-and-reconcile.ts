// @platform/trade-payments E3 里程碑收款单、回调幂等与乱序容忍、对账修复与水单核销 + E4 零抽佣流水、退款、拒付争议与税务提示

import { assertNoCardholderData } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { AppError, assertCan, assertTrust, currencyExponent, SYSTEM_ACTOR, safeInt } from '@platform/core'
import {
  BASE_RISK_REVIEW_AMOUNT_MINOR,
  cloneDispute,
  clonePaymentRequest,
  cloneSettlementRow,
  DISPUTE_EVIDENCE_WINDOW_MS,
  type MutablePaymentRequest,
  newId,
  recordAudit,
  requireNonEmptyString,
  requireTenantId,
  requireValidIsoTimeMs,
  type TradePaymentsStore,
  userActor,
} from './store.ts'
import type { ChargebackDisputeRecord, MilestonePaymentRequest, PaymentRequestStatus, SettlementLedgerRow, TradePaymentsService } from './types.ts'

const VALID_MILESTONE_KINDS = new Set<MilestonePaymentRequest['milestoneKind']>(['SAMPLE', 'DEPOSIT', 'BALANCE', 'CUSTOM'])
const VALID_PAYMENT_CHANNELS = new Set<MilestonePaymentRequest['channel']>(['HYPERSWITCH_PAYPAL', 'AIRWALLEX_DIRECT'])
const HIGH_RISK_COUNTRY_CODES = new Set(['KP', 'IR', 'SY', 'CU', 'BY', 'RU'])

/** E3-05：评估单笔交易是否触发人工风控复核（大额新户、远超历史均值或高风险买家地区） */
function shouldRequireManualRiskReview(
  store: TradePaymentsStore,
  tenantId: string,
  amountMinor: number,
  currency: string,
  extraPayload?: Record<string, unknown>,
): boolean {
  const exp = currencyExponent(currency)
  const scaleFactor = exp === 0 ? 100 : exp === 3 ? 10 : 1
  const baseThreshold = BASE_RISK_REVIEW_AMOUNT_MINOR * scaleFactor

  let maxSettledMinor = 0
  for (const row of store.settlementRows) {
    if (row.tenantId === tenantId && row.currency === currency && row.grossMinor > maxSettledMinor) {
      maxSettledMinor = row.grossMinor
    }
  }
  const dynamicThreshold = Math.max(baseThreshold, maxSettledMinor * 5)
  if (amountMinor >= dynamicThreshold) {
    return true
  }

  const rawCountry = extraPayload?.buyerCountry
  if (typeof rawCountry === 'string' && HIGH_RISK_COUNTRY_CODES.has(rawCountry.trim().toUpperCase())) {
    return true
  }

  return false
}

/** E4-01 决策 94：仅在未入账时记录一笔零平台抽佣结算流水（netMinor === grossMinor - pspFeeMinor） */
function recordSettlementIfAbsent(store: TradePaymentsStore, req: MutablePaymentRequest, pspFeeMinor: number): void {
  if (store.settlementRowsByPaymentId.has(req.id)) {
    return
  }
  const fee = safeInt(pspFeeMinor, 'pspFeeMinor')
  if (fee < 0 || fee > req.amountMinor) {
    throw new AppError('validation_failed', `支付机构手续费 ${fee} 超出合法区间 [0, ${req.amountMinor}]`)
  }
  const netMinor = safeInt(req.amountMinor - fee, 'netMinor')
  const row: SettlementLedgerRow = {
    id: newId(),
    tenantId: req.tenantId,
    paymentRequestId: req.id,
    grossMinor: req.amountMinor,
    pspFeeMinor: fee,
    netMinor,
    currency: req.currency,
    settledAtIso: store.now().toISOString(),
  }
  store.settlementRowsByPaymentId.set(req.id, row)
  store.settlementRows.push(row)
}

/** E4-04：首次进入 DISPUTED 时生成含形式发票、沟通记录、物流签收与截止时间的证据包 */
function createDisputeIfAbsent(store: TradePaymentsStore, req: MutablePaymentRequest): ChargebackDisputeRecord {
  const existing = store.disputesByPaymentId.get(req.id)
  if (existing) {
    return existing
  }
  const quote = store.quotesById.get(req.quoteId)
  const quoteRef = quote ? quote.quoteNumber : req.quoteId
  const submitByIso = new Date(store.now().getTime() + DISPUTE_EVIDENCE_WINDOW_MS).toISOString()

  const dispute: ChargebackDisputeRecord = {
    id: newId(),
    tenantId: req.tenantId,
    paymentRequestId: req.id,
    evidenceChecklist: [
      `形式发票与双方确认的报价明细（Proforma Invoice / Quote ${quoteRef}）`,
      '买家询盘与邮件/在线沟通记录（Buyer Communication & Email History）',
      '国际物流运单、提单与签收凭证（Shipping Tracking & Proof of Delivery POD）',
    ],
    submitByIso,
  }
  store.disputesByPaymentId.set(req.id, dispute)
  store.disputes.push(dispute)
  return dispute
}

/** E4-05：计算租户拒付率是否严格超过 maxChargebackRateBps（使用 BigInt 避免浮点误差） */
function computeChargebackFrozen(store: TradePaymentsStore, tenantId: string): boolean {
  let settledCount = 0
  for (const row of store.settlementRows) {
    if (row.tenantId === tenantId) {
      settledCount += 1
    }
  }
  let disputedCount = 0
  for (const dispute of store.disputes) {
    if (dispute.tenantId === tenantId) {
      disputedCount += 1
    }
  }
  if (disputedCount === 0) {
    return false
  }
  const denominator = Math.max(settledCount, disputedCount)
  return BigInt(disputedCount) * 10_000n > BigInt(store.maxChargebackRateBps) * BigInt(denominator)
}

export type MilestonesAndReconcileHandlers = Pick<
  TradePaymentsService,
  | 'createMilestonePaymentLink'
  | 'ingestPaymentEvent'
  | 'reconcilePendingPaymentsWithAdapter'
  | 'reconcileBankTransferByFinance'
  | 'listSettlementRows'
  | 'refundMilestonePayment'
  | 'getDisputes'
  | 'isTenantPaymentFrozenByChargebackRate'
  | 'getTaxComplianceHint'
>

/** 构建 E3 里程碑收款与对账 + E4 流水/退款/拒付/税务提示处理器 */
export function createMilestonesAndReconcileHandlers(store: TradePaymentsStore): MilestonesAndReconcileHandlers {
  return {
    // E3-01..E3-05：生成里程碑托管支付链接（T2 门槛、权限、零卡号守卫、拒付熔断检查、风控标记）
    async createMilestonePaymentLink(ctx: TenantContext, input): Promise<MilestonePaymentRequest> {
      const tenantId = requireTenantId(ctx.tenantId)
      assertTrust(ctx.trustLevel, 'payment.collect_online')
      assertCan({ role: ctx.role, grants: ctx.grants }, 'payment_request.create', 'write')

      // 原则四：任何传入额外载荷先过零卡号/CVV/PAN 扫描
      if (input.extraPayload !== undefined) {
        assertNoCardholderData(input.extraPayload)
      }

      if (computeChargebackFrozen(store, tenantId)) {
        throw new AppError('gate_blocked', '租户拒付率已超过安全阈值，收款链接创建已冻结并进入人工复核')
      }

      const idempotencyKey = requireNonEmptyString(input.idempotencyKey, 'idempotencyKey')
      const idemMapKey = `${tenantId}\0${idempotencyKey}`
      const existingReqId = store.paymentRequestIdem.get(idemMapKey)
      if (existingReqId) {
        const existing = store.paymentRequestsById.get(existingReqId)
        if (existing) {
          if (existing.quoteId !== input.quoteId || existing.amountMinor !== input.amountMinor || existing.channel !== input.channel) {
            throw new AppError('idempotency_conflict', '幂等键已被不同参数的收款请求占用')
          }
          return clonePaymentRequest(existing)
        }
      }

      if (!VALID_MILESTONE_KINDS.has(input.milestoneKind)) {
        throw new AppError('validation_failed', `不支持的里程碑类型: ${String(input.milestoneKind)}`)
      }
      if (!VALID_PAYMENT_CHANNELS.has(input.channel)) {
        throw new AppError('validation_failed', `不支持的在线支付通道: ${String(input.channel)}`)
      }
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw new AppError('validation_failed', '收款金额必须为正整数最小货币单位')
      }

      const nowMs = store.now().getTime()
      const expiresAtMs = requireValidIsoTimeMs(input.expiresAtIso, 'expiresAtIso')
      if (expiresAtMs <= nowMs) {
        throw new AppError('validation_failed', '收款链接过期时间必须晚于当前时间')
      }

      const quote = store.quotesById.get(input.quoteId)
      if (!quote || quote.tenantId !== tenantId) {
        throw new AppError('not_found', '关联报价单不存在')
      }
      if (quote.status === 'DRAFT' || quote.status === 'SUPERSEDED' || quote.status === 'EXPIRED') {
        throw new AppError('invalid_state', `报价单状态 ${quote.status} 不允许发起收款`)
      }
      if (nowMs > Date.parse(quote.validUntilIso)) {
        quote.status = 'EXPIRED'
        throw new AppError('invalid_state', '报价单已过期，无法发起收款')
      }

      const payoutAccount = store.payoutAccounts.get(quote.payoutAccountId)
      if (!payoutAccount || payoutAccount.tenantId !== tenantId || payoutAccount.status !== 'ACTIVE_LOCKED') {
        throw new AppError('precondition_failed', '报价单关联的收款账户未激活或已被风控停用')
      }

      const paymentRequestId = newId()
      const requiresManualRiskReview = shouldRequireManualRiskReview(store, tenantId, input.amountMinor, quote.currency, input.extraPayload)

      const session = await store.deps.paymentAdapter.createHostedCheckout({
        tenantId,
        requestId: paymentRequestId,
        channel: input.channel,
        amountMinor: input.amountMinor,
        currency: quote.currency,
        idempotencyKey,
        ...(input.extraPayload ? { extraPayload: input.extraPayload } : {}),
      })

      const record: MutablePaymentRequest = {
        id: paymentRequestId,
        tenantId,
        quoteId: quote.id,
        milestoneKind: input.milestoneKind,
        amountMinor: input.amountMinor,
        currency: quote.currency,
        channel: input.channel,
        checkoutUrl: session.checkoutUrl,
        expiresAtIso: input.expiresAtIso,
        requiresManualRiskReview,
        status: 'PENDING',
        adapterRequestId: session.requestId,
      }
      store.paymentRequestsById.set(record.id, record)
      store.paymentRequestIdem.set(idemMapKey, record.id)

      await recordAudit(store, {
        tenantId,
        actor: userActor(ctx),
        action: 'payment_request.created',
        targetType: 'payment_request',
        targetId: record.id,
        ip: ctx.ip,
        metadata: {
          quoteId: record.quoteId,
          milestoneKind: record.milestoneKind,
          amountMinor: record.amountMinor,
          currency: record.currency,
          channel: record.channel,
          requiresManualRiskReview: record.requiresManualRiskReview,
        },
      })

      return clonePaymentRequest(record)
    },

    // E3-07 / E4-01 / E4-04：支付事件摄入（10 次重放幂等去重 + 乱序回调不倒退终态 + 结算流水与争议证据生成）
    async ingestPaymentEvent(input): Promise<{ deduplicated: boolean; currentStatus: PaymentRequestStatus }> {
      const eventId = requireNonEmptyString(input.eventId, 'eventId')
      const tenantId = requireTenantId(input.tenantId)
      const paymentRequestId = requireNonEmptyString(input.paymentRequestId, 'paymentRequestId')

      if (input.pspFeeMinor !== undefined && (!Number.isSafeInteger(input.pspFeeMinor) || input.pspFeeMinor < 0)) {
        throw new AppError('validation_failed', 'pspFeeMinor 必须为非负整数')
      }

      const req = store.paymentRequestsById.get(paymentRequestId)
      if (!req || req.tenantId !== tenantId) {
        throw new AppError('not_found', '收款单不存在')
      }

      const dedupKey = `${tenantId}\0${eventId}`
      if (store.processedEventKeys.has(dedupKey)) {
        return {
          deduplicated: true,
          currentStatus: req.status,
        }
      }

      const target = input.reportedStatus
      const prevStatus = req.status

      // 所有者 2026-12-03 裁定：SUCCEEDED 回调必须带金额与币种且与收款单一致，否则在任何写入之前拒收
      if (target === 'SUCCEEDED') {
        if (!Number.isSafeInteger(input.amountMinor) || typeof input.currency !== 'string' || input.currency.trim().length === 0) {
          throw new AppError('validation_failed', '收款成功回调必须带整数金额 amountMinor 与币种 currency')
        }
        if (input.amountMinor !== req.amountMinor || input.currency.trim().toUpperCase() !== req.currency.toUpperCase()) {
          throw new AppError('validation_failed', '收款成功回调的金额或币种与收款单不符')
        }
      }

      // 结算前置校验：手续费越界必须在任何写入（状态、去重键、流水、审计、争议）之前拒收
      if (
        target === 'SUCCEEDED' &&
        (prevStatus === 'PENDING' || prevStatus === 'PROCESSING' || prevStatus === 'DISPUTED') &&
        !store.settlementRowsByPaymentId.has(req.id)
      ) {
        const fee = input.pspFeeMinor ?? 0
        if (!Number.isSafeInteger(fee) || fee < 0 || fee > req.amountMinor) {
          throw new AppError('validation_failed', `支付机构手续费 ${fee} 超出合法区间 [0, ${req.amountMinor}]`)
        }
      }

      if (prevStatus === 'PENDING' || prevStatus === 'PROCESSING') {
        if (target === 'PROCESSING' && prevStatus === 'PENDING') {
          req.status = 'PROCESSING'
        } else if (target === 'SUCCEEDED') {
          req.status = 'SUCCEEDED'
          recordSettlementIfAbsent(store, req, input.pspFeeMinor ?? 0)
        } else if (target === 'FAILED') {
          req.status = 'FAILED'
        } else if (target === 'DISPUTED') {
          req.status = 'DISPUTED'
          createDisputeIfAbsent(store, req)
        }
      } else if (prevStatus === 'SUCCEEDED') {
        // E3-07：已 SUCCEEDED 终态绝不被晚到的 PROCESSING / FAILED 倒退；仅允许进入 DISPUTED
        if (target === 'DISPUTED') {
          req.status = 'DISPUTED'
          const dispute = createDisputeIfAbsent(store, req)
          await recordAudit(store, {
            tenantId,
            actor: { type: 'PROVIDER', id: req.channel.toLowerCase() },
            action: 'payment.disputed',
            targetType: 'payment_request',
            targetId: req.id,
            metadata: {
              disputeId: dispute.id,
              submitByIso: dispute.submitByIso,
            },
          })
        }
      } else if (prevStatus === 'DISPUTED' && target === 'SUCCEEDED') {
        // 争议胜诉恢复 SUCCEEDED（如未记账则补齐）
        req.status = 'SUCCEEDED'
        recordSettlementIfAbsent(store, req, input.pspFeeMinor ?? 0)
      }

      store.processedEventKeys.add(dedupKey)

      if (req.status !== prevStatus && req.status === 'SUCCEEDED') {
        await recordAudit(store, {
          tenantId,
          actor: { type: 'PROVIDER', id: req.channel.toLowerCase() },
          action: 'payment.succeeded',
          targetType: 'payment_request',
          targetId: req.id,
          metadata: {
            amountMinor: req.amountMinor,
            currency: req.currency,
            pspFeeMinor: input.pspFeeMinor ?? 0,
          },
        })
      }

      return {
        deduplicated: false,
        currentStatus: req.status,
      }
    },

    // E3-07：小时级主动向支付机构对账兜底（仅修复本租户待付/处理中单据，幂等不重复记账）
    async reconcilePendingPaymentsWithAdapter(tenantId: string): Promise<{ repairedCount: number }> {
      const tid = requireTenantId(tenantId)
      let repairedCount = 0

      for (const req of store.paymentRequestsById.values()) {
        if (req.tenantId !== tid) {
          continue
        }
        if (req.status !== 'PENDING' && req.status !== 'PROCESSING') {
          continue
        }

        const session = store.deps.paymentAdapter.getSession(tid, req.adapterRequestId)
        if (!session) {
          continue
        }

        const amountsMatch =
          Number.isSafeInteger(session.amountMinor) &&
          session.amountMinor === req.amountMinor &&
          typeof session.currency === 'string' &&
          session.currency.trim().toUpperCase() === req.currency.toUpperCase() &&
          Number.isSafeInteger(session.settledAmountMinor) &&
          session.settledAmountMinor === req.amountMinor &&
          typeof session.settledCurrency === 'string' &&
          session.settledCurrency.trim().toUpperCase() === req.currency.toUpperCase()

        if (session.status === 'SUCCEEDED') {
          // 应收回显或实收金额币种缺失/不符：跳过该单，不抛错、不计数
          if (!amountsMatch) {
            continue
          }
          req.status = 'SUCCEEDED'
          recordSettlementIfAbsent(store, req, 0)
          repairedCount += 1
          await recordAudit(store, {
            tenantId: tid,
            actor: SYSTEM_ACTOR,
            action: 'payment.reconciled_from_adapter',
            targetType: 'payment_request',
            targetId: req.id,
            metadata: {
              externalRef: session.externalRef,
              amountMinor: req.amountMinor,
            },
          })
        } else if (session.status === 'FAILED') {
          req.status = 'FAILED'
          repairedCount += 1
          await recordAudit(store, {
            tenantId: tid,
            actor: SYSTEM_ACTOR,
            action: 'payment.reconciled_failed_from_adapter',
            targetType: 'payment_request',
            targetId: req.id,
            metadata: {
              externalRef: session.externalRef,
            },
          })
        } else if (session.status === 'REFUNDED') {
          // 须证明这笔先成功收过款（实收字段与请求一致）
          if (!amountsMatch) {
            continue
          }
          recordSettlementIfAbsent(store, req, 0)
          req.status = 'REFUNDED'
          repairedCount += 1
          await recordAudit(store, {
            tenantId: tid,
            actor: SYSTEM_ACTOR,
            action: 'payment.reconciled_refunded_from_adapter',
            targetType: 'payment_request',
            targetId: req.id,
            metadata: {
              externalRef: session.externalRef,
              amountMinor: req.amountMinor,
            },
          })
        }
      }

      return { repairedCount }
    },

    // E3-09：银行转账水单人工核销（需 payment.reconcile 权限、非空水单号与备注、写审计日志）
    async reconcileBankTransferByFinance(ctx: TenantContext, input): Promise<MilestonePaymentRequest> {
      const tenantId = requireTenantId(ctx.tenantId)
      assertCan({ role: ctx.role, grants: ctx.grants }, 'payment.reconcile', 'write')
      assertNoCardholderData(input)

      const paymentRequestId = requireNonEmptyString(input.paymentRequestId, 'paymentRequestId')
      const bankSlipRef = requireNonEmptyString(input.bankSlipRef, 'bankSlipRef')
      const financeNote = requireNonEmptyString(input.financeNote, 'financeNote')

      const req = store.paymentRequestsById.get(paymentRequestId)
      if (!req || req.tenantId !== tenantId) {
        throw new AppError('not_found', '收款单不存在')
      }
      if (req.status !== 'PENDING' && req.status !== 'PROCESSING') {
        throw new AppError('invalid_state', `收款单当前状态为 ${req.status}，不允许重复或跨状态水单核销`)
      }

      req.status = 'SUCCEEDED'
      recordSettlementIfAbsent(store, req, 0)

      await recordAudit(store, {
        tenantId,
        actor: userActor(ctx),
        action: 'payment.bank_transfer_reconciled',
        targetType: 'payment_request',
        targetId: req.id,
        ip: ctx.ip,
        metadata: {
          bankSlipRef,
          financeNote,
          amountMinor: req.amountMinor,
          currency: req.currency,
        },
      })

      return clonePaymentRequest(req)
    },

    // E4-01 决策 94：按租户列出零平台抽佣结算流水
    listSettlementRows(tenantId: string): readonly SettlementLedgerRow[] {
      const tid = requireTenantId(tenantId)
      const out: SettlementLedgerRow[] = []
      for (const row of store.settlementRows) {
        if (row.tenantId === tid) {
          out.push(cloneSettlementRow(row))
        }
      }
      return out
    },

    // E4-03：财务/所有者原路退款（refund.create 权限 + 2FA + 幂等 + 部分/全额余额校验 + 经支付适配器原路退回）
    async refundMilestonePayment(ctx: TenantContext, input): Promise<MilestonePaymentRequest> {
      const tenantId = requireTenantId(ctx.tenantId)
      assertCan({ role: ctx.role, grants: ctx.grants }, 'refund.create', 'write')
      if (!input.stepUpVerified) {
        throw new AppError('unauthenticated', '发起原路退款前必须完成两步验证（2FA）')
      }

      const paymentRequestId = requireNonEmptyString(input.paymentRequestId, 'paymentRequestId')
      const idempotencyKey = requireNonEmptyString(input.idempotencyKey, 'idempotencyKey')
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw new AppError('validation_failed', '退款金额必须为正整数最小货币单位')
      }

      const idemKey = `${tenantId}\0${idempotencyKey}`
      const cached = store.refundIdem.get(idemKey)
      if (cached) {
        return clonePaymentRequest(cached)
      }

      const req = store.paymentRequestsById.get(paymentRequestId)
      if (!req || req.tenantId !== tenantId) {
        throw new AppError('not_found', '收款单不存在')
      }
      if (req.status !== 'SUCCEEDED') {
        throw new AppError('invalid_state', `收款单当前状态 ${req.status} 不允许退款`)
      }

      const alreadyRefunded = store.refundedMinorByPaymentId.get(req.id) ?? 0
      const remainingMinor = req.amountMinor - alreadyRefunded
      if (input.amountMinor > remainingMinor) {
        throw new AppError('validation_failed', `退款金额 ${input.amountMinor} 超过剩余可退额度 ${remainingMinor}`)
      }

      const refundRes = await store.deps.paymentAdapter.refundPayment({
        tenantId,
        requestId: req.adapterRequestId,
        amountMinor: input.amountMinor,
        idempotencyKey,
      })

      const totalRefunded = alreadyRefunded + input.amountMinor
      store.refundedMinorByPaymentId.set(req.id, totalRefunded)
      if (totalRefunded === req.amountMinor) {
        req.status = 'REFUNDED'
      }

      const snapshot = clonePaymentRequest(req)
      store.refundIdem.set(idemKey, snapshot)

      await recordAudit(store, {
        tenantId,
        actor: userActor(ctx),
        action: 'payment.refunded',
        targetType: 'payment_request',
        targetId: req.id,
        ip: ctx.ip,
        metadata: {
          refundId: refundRes.refundId,
          amountMinor: input.amountMinor,
          totalRefundedMinor: totalRefunded,
          currency: req.currency,
          fullRefund: totalRefunded === req.amountMinor,
        },
      })

      return snapshot
    },

    // E4-04：按租户查询拒付争议记录与证据清单
    getDisputes(tenantId: string): readonly ChargebackDisputeRecord[] {
      const tid = requireTenantId(tenantId)
      const out: ChargebackDisputeRecord[] = []
      for (const dispute of store.disputes) {
        if (dispute.tenantId === tid) {
          out.push(cloneDispute(dispute))
        }
      }
      return out
    },

    // E4-05：判断租户是否因拒付率超过 maxChargebackRateBps 触发收款冻结
    isTenantPaymentFrozenByChargebackRate(tenantId: string): boolean {
      const tid = requireTenantId(tenantId)
      return computeChargebackFrozen(store, tid)
    },

    // E4-06：税务合规自理提示与马来西亚 LHDN MyInvois 电子发票门槛提示
    getTaxComplianceHint(country: string): { merchantSelfManaged: true; eInvoiceHint: string | null } {
      const normalized = typeof country === 'string' ? country.trim().toUpperCase() : ''
      if (normalized === 'MY') {
        return {
          merchantSelfManaged: true,
          eInvoiceHint:
            '开票与报税由商户自理。马来西亚商户请按 LHDN MyInvois 电子发票规范及适用年营业额门槛（MYR 门槛）自行开具与申报电子发票，可导出结算流水字段核对。',
        }
      }
      return {
        merchantSelfManaged: true,
        eInvoiceHint: null,
      }
    },
  }
}
