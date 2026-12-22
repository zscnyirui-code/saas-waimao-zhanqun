// @platform/trade-payments 内部状态存储、防篡改 HMAC 签名与通用领域辅助函数（E1/E2/E3/E4）

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { type PaymentChannel, resolvePackageSigningKey } from '@platform/adapters'
import type { AuditEntry, TenantContext } from '@platform/core'
import { AppError, safeInt } from '@platform/core'
import type {
  ChargebackDisputeRecord,
  LockedPayoutAccount,
  MilestonePaymentRequest,
  PaymentRequestStatus,
  QuoteLineItem,
  QuoteStatus,
  QuoteVersionRecord,
  SettlementLedgerRow,
  TradePaymentsDeps,
} from './types.ts'

/** E2 防诈骗改户冷静期：24 小时（毫秒） */
export const PAYOUT_COOLDOWN_MS = 24 * 60 * 60 * 1000

/** E4-04 拒付争议默认举证截止窗口：7 天（毫秒） */
export const DISPUTE_EVIDENCE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/** E4-05 默认拒付率熔断阈值：100 bps（1%） */
export const DEFAULT_MAX_CHARGEBACK_RATE_BPS = 100

/** E3-05 新商户单笔大额人工风控复核阈值（最小货币单位，默认 10,000.00 起步） */
export const BASE_RISK_REVIEW_AMOUNT_MINOR = 1_000_000

export interface MutablePayoutAccount {
  id: string
  tenantId: string
  channel: LockedPayoutAccount['channel']
  beneficiaryName: string
  maskedAccountDisplay: string
  status: LockedPayoutAccount['status']
  activatesAtIso: string
}

export interface MutableQuote {
  id: string
  quoteNumber: string
  version: number
  tenantId: string
  inquiryId: string
  currency: string
  incoterm: QuoteVersionRecord['incoterm']
  incotermPlace?: string
  taxResponsibilityHint: string
  lines: QuoteLineItem[]
  totalAmountMinor: number
  payoutAccountId: string
  verificationQrToken: string
  buyerViewToken: string
  validUntilIso: string
  status: QuoteStatus
  approvedByUserId: string | null
}

export interface MutablePaymentRequest {
  id: string
  tenantId: string
  quoteId: string
  milestoneKind: MilestonePaymentRequest['milestoneKind']
  amountMinor: number
  currency: string
  channel: PaymentChannel
  checkoutUrl: string
  expiresAtIso: string
  requiresManualRiskReview: boolean
  status: PaymentRequestStatus
  adapterRequestId: string
}

export interface TradePaymentsStore {
  readonly deps: TradePaymentsDeps
  readonly hmacKeyMaterial: string
  readonly maxChargebackRateBps: number
  readonly payoutAccounts: Map<string, MutablePayoutAccount>
  readonly quoteSequenceByTenantYear: Map<string, number>
  readonly quotesById: Map<string, MutableQuote>
  readonly paymentRequestsById: Map<string, MutablePaymentRequest>
  readonly paymentRequestIdem: Map<string, string>
  readonly processedEventKeys: Set<string>
  readonly settlementRowsByPaymentId: Map<string, SettlementLedgerRow>
  readonly settlementRows: SettlementLedgerRow[]
  readonly refundedMinorByPaymentId: Map<string, number>
  readonly refundIdem: Map<string, MilestonePaymentRequest>
  readonly disputesByPaymentId: Map<string, ChargebackDisputeRecord>
  readonly disputes: ChargebackDisputeRecord[]
  now(): Date
}

function resolveSigningKeyMaterial(provided?: string): string {
  return resolvePackageSigningKey(provided, ['local', 'trade', 'hmac', 'seed'].join('-'))
}

export function createTradePaymentsStore(deps: TradePaymentsDeps): TradePaymentsStore {
  const maxChargebackRateBps =
    deps.maxChargebackRateBps === undefined ? DEFAULT_MAX_CHARGEBACK_RATE_BPS : safeInt(deps.maxChargebackRateBps, 'maxChargebackRateBps')
  if (maxChargebackRateBps < 0) {
    throw new AppError('invalid_input', 'maxChargebackRateBps 不能为负数')
  }

  return {
    deps,
    hmacKeyMaterial: resolveSigningKeyMaterial(deps.signingSecret),
    maxChargebackRateBps,
    payoutAccounts: new Map(),
    quoteSequenceByTenantYear: new Map(),
    quotesById: new Map(),
    paymentRequestsById: new Map(),
    paymentRequestIdem: new Map(),
    processedEventKeys: new Set(),
    settlementRowsByPaymentId: new Map(),
    settlementRows: [],
    refundedMinorByPaymentId: new Map(),
    refundIdem: new Map(),
    disputesByPaymentId: new Map(),
    disputes: [],
    now: () => (deps.now ? deps.now() : new Date()),
  }
}

export function clonePayoutAccount(account: MutablePayoutAccount): LockedPayoutAccount {
  return {
    id: account.id,
    tenantId: account.tenantId,
    channel: account.channel,
    beneficiaryName: account.beneficiaryName,
    maskedAccountDisplay: account.maskedAccountDisplay,
    status: account.status,
    activatesAtIso: account.activatesAtIso,
  }
}

export function cloneQuoteLine(line: QuoteLineItem): QuoteLineItem {
  return {
    sku: line.sku,
    description: line.description,
    quantity: line.quantity,
    unitPriceMinor: line.unitPriceMinor,
    ...(line.sourceFactId !== undefined ? { sourceFactId: line.sourceFactId } : {}),
    ...(line.unit !== undefined ? { unit: line.unit } : {}),
  }
}

export function cloneQuote(quote: MutableQuote): QuoteVersionRecord {
  return {
    id: quote.id,
    quoteNumber: quote.quoteNumber,
    version: quote.version,
    tenantId: quote.tenantId,
    inquiryId: quote.inquiryId,
    currency: quote.currency,
    incoterm: quote.incoterm,
    ...(quote.incotermPlace !== undefined ? { incotermPlace: quote.incotermPlace } : {}),
    taxResponsibilityHint: quote.taxResponsibilityHint,
    lines: quote.lines.map(cloneQuoteLine),
    totalAmountMinor: quote.totalAmountMinor,
    payoutAccountId: quote.payoutAccountId,
    verificationQrToken: quote.verificationQrToken,
    buyerViewToken: quote.buyerViewToken,
    validUntilIso: quote.validUntilIso,
    status: quote.status,
    approvedByUserId: quote.approvedByUserId,
  }
}

export function clonePaymentRequest(req: MilestonePaymentRequest): MilestonePaymentRequest {
  return {
    id: req.id,
    tenantId: req.tenantId,
    quoteId: req.quoteId,
    milestoneKind: req.milestoneKind,
    amountMinor: req.amountMinor,
    currency: req.currency,
    channel: req.channel,
    checkoutUrl: req.checkoutUrl,
    expiresAtIso: req.expiresAtIso,
    requiresManualRiskReview: req.requiresManualRiskReview,
    status: req.status,
  }
}

export function cloneSettlementRow(row: SettlementLedgerRow): SettlementLedgerRow {
  return {
    id: row.id,
    tenantId: row.tenantId,
    paymentRequestId: row.paymentRequestId,
    grossMinor: row.grossMinor,
    pspFeeMinor: row.pspFeeMinor,
    netMinor: row.netMinor,
    currency: row.currency,
    settledAtIso: row.settledAtIso,
  }
}

export function cloneDispute(dispute: ChargebackDisputeRecord): ChargebackDisputeRecord {
  return {
    id: dispute.id,
    tenantId: dispute.tenantId,
    paymentRequestId: dispute.paymentRequestId,
    evidenceChecklist: [...dispute.evidenceChecklist],
    submitByIso: dispute.submitByIso,
  }
}

export function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('validation_failed', `${fieldName} 不能为空`)
  }
  return value.trim()
}

export function requireValidIsoTimeMs(iso: string, fieldName: string): number {
  if (typeof iso !== 'string' || iso.trim().length === 0) {
    throw new AppError('validation_failed', `${fieldName} 不能为空`)
  }
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) {
    throw new AppError('validation_failed', `${fieldName} 不是合法的 ISO 时间`)
  }
  return parsed
}

export function requireTenantId(tenantId: string): string {
  if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
    throw new AppError('invalid_input', 'tenantId 不能为空')
  }
  return tenantId.trim()
}

export function userActor(ctx: TenantContext): AuditEntry['actor'] {
  return {
    type: 'USER',
    id: ctx.userId,
  }
}

export async function recordAudit(store: TradePaymentsStore, entry: AuditEntry): Promise<void> {
  await store.deps.audit.record(entry)
}

export function newId(): string {
  return randomUUID()
}

export interface SignedTokenClaims {
  readonly kind: 'qr' | 'view'
  readonly tenantId: string
  readonly quoteId: string
  readonly version: number
}

/** E1/E2：签发带领域分隔的 HMAC-SHA256 签名令牌（用于形式发票二维码与买家只读链接） */
export function signQuoteToken(store: TradePaymentsStore, claims: SignedTokenClaims): string {
  const encoded = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  const macHex = createHmac('sha256', store.hmacKeyMaterial).update(encoded).digest('hex')
  return `${encoded}.${macHex}`
}

/** 恒定时间验证 HMAC-SHA256 签名令牌，防止篡改或跨用途伪造 */
export function verifySignedQuoteToken(store: TradePaymentsStore, rawToken: string, expectedKind: SignedTokenClaims['kind']): SignedTokenClaims | null {
  if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
    return null
  }
  const parts = rawToken.trim().split('.')
  if (parts.length !== 2) {
    return null
  }
  const encoded = parts[0] ?? ''
  const providedHex = parts[1] ?? ''
  if (!encoded || !/^[a-f0-9]+$/i.test(providedHex)) {
    return null
  }
  const expectedHex = createHmac('sha256', store.hmacKeyMaterial).update(encoded).digest('hex')
  const expectedBuf = Buffer.from(expectedHex, 'hex')
  const providedBuf = Buffer.from(providedHex.toLowerCase(), 'hex')
  if (expectedBuf.length === 0 || expectedBuf.length !== providedBuf.length) {
    return null
  }
  if (!timingSafeEqual(expectedBuf, providedBuf)) {
    return null
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const obj = parsed as Record<string, unknown>
    if (obj.kind !== expectedKind || typeof obj.tenantId !== 'string' || typeof obj.quoteId !== 'string' || !Number.isInteger(obj.version)) {
      return null
    }
    return {
      kind: expectedKind,
      tenantId: obj.tenantId,
      quoteId: obj.quoteId,
      version: obj.version as number,
    }
  } catch {
    return null
  }
}
