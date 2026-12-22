// @platform/trade-payments E2 收款账户连接与 24h 冷静期防诈骗 + E1 报价单与形式发票领域服务

import { assertNoCardholderData } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { AppError, assertCan, isCurrencyCode, isoDateSchema, SYSTEM_ACTOR, safeInt } from '@platform/core'
import {
  clonePayoutAccount,
  cloneQuote,
  cloneQuoteLine,
  type MutablePayoutAccount,
  type MutableQuote,
  newId,
  PAYOUT_COOLDOWN_MS,
  recordAudit,
  requireNonEmptyString,
  requireTenantId,
  requireValidIsoTimeMs,
  signQuoteToken,
  type TradePaymentsStore,
  userActor,
  verifySignedQuoteToken,
} from './store.ts'
import type { IncotermCode, LockedPayoutAccount, QuoteLineItem, QuoteVersionRecord, TradePaymentsService } from './types.ts'

const VALID_PAYOUT_CHANNELS = new Set<LockedPayoutAccount['channel']>(['HYPERSWITCH_PAYPAL', 'AIRWALLEX_DIRECT', 'BANK_BENEFICIARY'])

// ICC Incoterms® 2020 关税指引（2025-04，第 2 页 §3）：以下六项只提示一般清关和关税责任。
function buyerImportHint(code: IncotermCode): string {
  const scope = code === 'FAS' || code === 'CFR' ? '（仅适用于海运或内河运输）' : ''
  return `${code}${scope}：一般由卖方办理出口清关，买方办理进口清关并承担适用的进口关税。平台不代算进口税费。`
}

const INCOTERM_TAX_HINTS: Record<IncotermCode, string> = {
  FCA: buyerImportHint('FCA'),
  CPT: buyerImportHint('CPT'),
  CIP: buyerImportHint('CIP'),
  DPU: buyerImportHint('DPU'),
  FAS: buyerImportHint('FAS'),
  CFR: buyerImportHint('CFR'),
  EXW: 'EXW（工厂交货）：买家承担全部出口清关、国际运输及目的国进口关税与税费；平台不代算进口税费。',
  FOB: 'FOB（装运港船上交货）：卖家承担装运前出口清关及装船费用，买家承担海运费及目的国进口关税与税费；平台不代算进口税费。',
  CIF: 'CIF（成本加保险费加运费）：卖家承担运费与保险至目的港，买家承担目的港清关、进口关税及当地税费；平台不代算进口税费。',
  DAP: 'DAP（目的地交货）：卖家承担运至指定目的地的运费与风险，买家承担目的国进口清关、进口关税及当地税费；平台不代算进口税费。',
  DDP: 'DDP（完税后交货）：卖家承担运至指定目的地并完成目的国进口清关、进口关税与税费的责任；平台仅汇总货款，不代算进口税费。',
}

// 0610 quote_line: PostgreSQL 按 Unicode 码点计长；numeric(14,3) 的整数部分最多 11 位。
const MAX_LINE_DESCRIPTION = 2_000
const MAX_LINE_QUANTITY = 99_999_999_999
const MAX_LINE_UNIT = 30

function normalizeLineUnit(raw: QuoteLineItem['unit']): QuoteLineItem['unit'] {
  if (raw === undefined || raw === null) return raw
  const unit = requireNonEmptyString(raw, 'unit')
  if (unit.length > 2 * MAX_LINE_UNIT || [...unit].length > MAX_LINE_UNIT || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(unit)) {
    throw new AppError('validation_failed', '行项目计量单位须为不超过 30 个字符的单行文本')
  }
  return unit
}

// 0610_e1_quote.sql incoterm_place 约束：显式传入时去两端空格后 1..200 字符，不含控制字符；未填不推断。
const MAX_INCOTERM_PLACE = 200

function normalizeIncotermPlace(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') {
    throw new AppError('validation_failed', '贸易术语指定地点 incotermPlace 必须为字符串')
  }
  const place = raw.trim()
  if (place.length === 0 || [...place].length > MAX_INCOTERM_PLACE || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(place)) {
    throw new AppError('validation_failed', `贸易术语指定地点 incotermPlace 去两端空格后须为 1..${MAX_INCOTERM_PLACE} 个字符且不含控制字符`)
  }
  return place
}

function validateAndSumQuoteLines(rawLines: readonly QuoteLineItem[]): { lines: QuoteLineItem[]; totalAmountMinor: number } {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new AppError('validation_failed', '报价单至少需要包含一条行项目')
  }
  assertNoCardholderData(rawLines)

  const normalizedLines: QuoteLineItem[] = []
  let totalBig = 0n

  for (const item of rawLines) {
    const sku = requireNonEmptyString(item.sku, 'sku')
    const description = requireNonEmptyString(item.description, 'description')
    if (description.length > 2 * MAX_LINE_DESCRIPTION || [...description].length > MAX_LINE_DESCRIPTION) {
      throw new AppError('validation_failed', `行项目 ${sku} 描述不能超过 ${MAX_LINE_DESCRIPTION} 个字符`)
    }
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new AppError('validation_failed', `行项目 ${sku} 数量必须为正整数`)
    }
    if (item.quantity > MAX_LINE_QUANTITY) {
      throw new AppError('validation_failed', `行项目 ${sku} 数量不能超过 ${MAX_LINE_QUANTITY}`)
    }
    if (!Number.isSafeInteger(item.unitPriceMinor) || item.unitPriceMinor < 0) {
      throw new AppError('validation_failed', `行项目 ${sku} 单价必须为非负整数最小货币单位`)
    }
    const unit = normalizeLineUnit(item.unit)
    const lineTotal = BigInt(item.quantity) * BigInt(item.unitPriceMinor)
    totalBig += lineTotal
    normalizedLines.push(
      cloneQuoteLine({
        sku,
        description,
        quantity: item.quantity,
        unitPriceMinor: item.unitPriceMinor,
        ...(item.sourceFactId !== undefined ? { sourceFactId: item.sourceFactId } : {}),
        ...(unit !== undefined ? { unit } : {}),
      }),
    )
  }

  return {
    lines: normalizedLines,
    totalAmountMinor: safeInt(totalBig, 'totalAmountMinor'),
  }
}

function nextQuoteNumber(store: TradePaymentsStore, tenantId: string, now: Date): string {
  const year = now.getUTCFullYear()
  const seqKey = `${tenantId}\0${year}`
  const nextSeq = (store.quoteSequenceByTenantYear.get(seqKey) ?? 0) + 1
  store.quoteSequenceByTenantYear.set(seqKey, nextSeq)
  return `QT-${year}-${String(nextSeq).padStart(4, '0')}`
}

function buildQuoteSignedLinks(
  store: TradePaymentsStore,
  tenantId: string,
  quoteId: string,
  version: number,
): { signedQrCode: string; signedBuyerCode: string } {
  return {
    signedQrCode: signQuoteToken(store, {
      kind: 'qr',
      tenantId,
      quoteId,
      version,
    }),
    signedBuyerCode: signQuoteToken(store, {
      kind: 'view',
      tenantId,
      quoteId,
      version,
    }),
  }
}

function hasActiveLockedPayoutAccount(store: TradePaymentsStore, tenantId: string): boolean {
  for (const acc of store.payoutAccounts.values()) {
    if (acc.tenantId === tenantId && acc.status === 'ACTIVE_LOCKED') {
      return true
    }
  }
  return false
}

export type PayoutAndQuotesHandlers = Pick<
  TradePaymentsService,
  | 'proposePayoutAccount'
  | 'activateMaturedPayoutAccounts'
  | 'verifyInvoiceQrToken'
  | 'createQuoteDraft'
  | 'reviseQuote'
  | 'approveAndSendQuote'
  | 'viewQuoteByBuyerToken'
>

/** 构建 E2 收款账户（含 24h 防改号冷静期）与 E1 报价单/形式发票处理器 */
export function createPayoutAndQuotesHandlers(store: TradePaymentsStore): PayoutAndQuotesHandlers {
  return {
    // E2 / E1-08：绑定或变更收款账户（财务/所有者权限 + 所有者同意 + 步进两步验证 + 变更进 24h 冷静期）
    async proposePayoutAccount(ctx: TenantContext, input) {
      const tenantId = requireTenantId(ctx.tenantId)
      const conditions = assertCan({ role: ctx.role, grants: ctx.grants }, 'psp.manage', 'write')
      if (conditions.includes('owner_consent_required') && !input.ownerConsented) {
        throw new AppError('forbidden', '财务操作收款账户必须经过所有者明确同意')
      }
      if (!input.stepUpVerified) {
        throw new AppError('unauthenticated', '绑定或变更收款账户前必须完成两步验证（2FA）')
      }
      if (!VALID_PAYOUT_CHANNELS.has(input.channel)) {
        throw new AppError('validation_failed', `不支持的收款通道: ${String(input.channel)}`)
      }

      assertNoCardholderData(input)
      const beneficiaryName = requireNonEmptyString(input.beneficiaryName, 'beneficiaryName')
      const maskedAccountDisplay = requireNonEmptyString(input.maskedAccountDisplay, 'maskedAccountDisplay')

      const nowMs = store.now().getTime()
      const alreadyHasActive = hasActiveLockedPayoutAccount(store, tenantId)
      const status: LockedPayoutAccount['status'] = alreadyHasActive ? 'PENDING_COOLDOWN' : 'ACTIVE_LOCKED'
      const activatesAtIso = new Date(alreadyHasActive ? nowMs + PAYOUT_COOLDOWN_MS : nowMs).toISOString()

      const account: MutablePayoutAccount = {
        id: newId(),
        tenantId,
        channel: input.channel,
        beneficiaryName,
        maskedAccountDisplay,
        status,
        activatesAtIso,
      }
      store.payoutAccounts.set(account.id, account)

      await recordAudit(store, {
        tenantId,
        actor: userActor(ctx),
        action: 'payout_account.proposed',
        targetType: 'payout_account',
        targetId: account.id,
        ip: ctx.ip,
        metadata: {
          channel: account.channel,
          status: account.status,
          activatesAtIso: account.activatesAtIso,
        },
      })

      return clonePayoutAccount(account)
    },

    // E2 / E1-08：按租户隔离激活已满 24h 冷静期的收款账户
    activateMaturedPayoutAccounts(tenantId: string): readonly LockedPayoutAccount[] {
      const tid = requireTenantId(tenantId)
      const nowMs = store.now().getTime()
      const activated: LockedPayoutAccount[] = []

      for (const account of store.payoutAccounts.values()) {
        if (account.tenantId !== tid || account.status !== 'PENDING_COOLDOWN') {
          continue
        }
        if (nowMs >= Date.parse(account.activatesAtIso)) {
          account.status = 'ACTIVE_LOCKED'
          activated.push(clonePayoutAccount(account))
          void recordAudit(store, {
            tenantId: tid,
            actor: SYSTEM_ACTOR,
            action: 'payout_account.activated',
            targetType: 'payout_account',
            targetId: account.id,
            metadata: {
              channel: account.channel,
              activatesAtIso: account.activatesAtIso,
            },
          })
        }
      }

      return activated
    },

    // E1-08：校验形式发票二维码令牌，返回锁定收款户名、掩码账号与单号
    verifyInvoiceQrToken(qrToken: string) {
      const claims = verifySignedQuoteToken(store, qrToken, 'qr')
      if (!claims) {
        return { valid: false }
      }
      const quote = store.quotesById.get(claims.quoteId)
      if (!quote || quote.tenantId !== claims.tenantId || quote.version !== claims.version) {
        return { valid: false }
      }
      if (quote.status === 'SUPERSEDED' || quote.status === 'EXPIRED') {
        return { valid: false }
      }
      const account = store.payoutAccounts.get(quote.payoutAccountId)
      if (!account || account.tenantId !== quote.tenantId || account.status !== 'ACTIVE_LOCKED') {
        return { valid: false }
      }
      return {
        valid: true,
        beneficiaryName: account.beneficiaryName,
        maskedAccountDisplay: account.maskedAccountDisplay,
        quoteNumber: quote.quoteNumber,
      }
    },

    // E1-01/E1-05/E1-08/E1-11：创建报价单草稿（整数汇总、连续单号、已锁定收款账户、贸易术语税责提示）
    async createQuoteDraft(ctx: TenantContext, input): Promise<QuoteVersionRecord> {
      const tenantId = requireTenantId(ctx.tenantId)
      assertCan({ role: ctx.role, grants: ctx.grants }, 'quote.create', 'write')

      const inquiryId = requireNonEmptyString(input.inquiryId, 'inquiryId')
      const currency = requireNonEmptyString(input.currency, 'currency').toUpperCase()
      if (!isCurrencyCode(currency)) {
        throw new AppError('validation_failed', `非法货币代码: ${currency}`)
      }
      if (!Object.hasOwn(INCOTERM_TAX_HINTS, input.incoterm)) {
        throw new AppError('validation_failed', `不支持的贸易术语: ${String(input.incoterm)}`)
      }
      const incotermPlace = normalizeIncotermPlace(input.incotermPlace)

      const now = store.now()
      const validUntilMs = requireValidIsoTimeMs(input.validUntilIso, 'validUntilIso')
      // Date.parse 会把某些无效日期滚入下月；校验输入当地的日历日，而不是转换后的 UTC 日期。
      if (!isoDateSchema.safeParse(input.validUntilIso.trim().slice(0, 10)).success) {
        throw new AppError('validation_failed', '报价有效期必须包含真实的日历日期')
      }
      if (validUntilMs <= now.getTime()) {
        throw new AppError('validation_failed', '报价有效期必须晚于当前时间')
      }

      const payoutAccount = store.payoutAccounts.get(input.payoutAccountId)
      if (!payoutAccount || payoutAccount.tenantId !== tenantId) {
        throw new AppError('not_found', '收款账户不存在')
      }
      if (payoutAccount.status !== 'ACTIVE_LOCKED') {
        throw new AppError('precondition_failed', `收款账户当前状态 ${payoutAccount.status} 不可用于开票，需先通过冷静期激活`)
      }

      const { lines, totalAmountMinor } = validateAndSumQuoteLines(input.lines)
      const quoteId = newId()
      const version = 1
      const quoteNumber = nextQuoteNumber(store, tenantId, now)
      const signedLinks = buildQuoteSignedLinks(store, tenantId, quoteId, version)

      const quote: MutableQuote = {
        id: quoteId,
        quoteNumber,
        version,
        tenantId,
        inquiryId,
        currency,
        incoterm: input.incoterm,
        ...(incotermPlace !== undefined ? { incotermPlace } : {}),
        taxResponsibilityHint: INCOTERM_TAX_HINTS[input.incoterm],
        lines,
        totalAmountMinor,
        payoutAccountId: payoutAccount.id,
        verificationQrToken: signedLinks.signedQrCode,
        buyerViewToken: signedLinks.signedBuyerCode,
        validUntilIso: input.validUntilIso,
        status: 'DRAFT',
        approvedByUserId: null,
      }
      store.quotesById.set(quote.id, quote)

      await recordAudit(store, {
        tenantId,
        actor: userActor(ctx),
        action: 'quote.created',
        targetType: 'quote',
        targetId: quote.id,
        ip: ctx.ip,
        metadata: {
          quoteNumber: quote.quoteNumber,
          version: quote.version,
          currency: quote.currency,
          totalAmountMinor: quote.totalAmountMinor,
          ...(incotermPlace !== undefined ? { incotermPlace } : {}),
        },
      })

      return cloneQuote(quote)
    },

    // E1-07：修订报价生成新版本，旧版自动置为 SUPERSEDED 作废且链接失效
    async reviseQuote(ctx: TenantContext, quoteId: string, updatedLines: readonly QuoteLineItem[]): Promise<QuoteVersionRecord> {
      const tenantId = requireTenantId(ctx.tenantId)
      assertCan({ role: ctx.role, grants: ctx.grants }, 'quote.create', 'write')

      const oldQuote = store.quotesById.get(quoteId)
      if (!oldQuote || oldQuote.tenantId !== tenantId) {
        throw new AppError('not_found', '报价单不存在')
      }
      if (oldQuote.status !== 'DRAFT' && oldQuote.status !== 'SENT' && oldQuote.status !== 'VIEWED') {
        throw new AppError('invalid_state', `报价状态 ${oldQuote.status} 不允许再次修订`)
      }

      const { lines, totalAmountMinor } = validateAndSumQuoteLines(updatedLines)
      // 0610 约束 quote.revision 为 1..999，越界时不能先作废当前版本。
      if (oldQuote.version >= 999) {
        throw new AppError('invalid_state', '报价已达修订版本上限')
      }
      oldQuote.status = 'SUPERSEDED'

      const nextId = newId()
      const nextVersion = oldQuote.version + 1
      const signedLinks = buildQuoteSignedLinks(store, tenantId, nextId, nextVersion)

      const nextQuote: MutableQuote = {
        id: nextId,
        quoteNumber: oldQuote.quoteNumber,
        version: nextVersion,
        tenantId,
        inquiryId: oldQuote.inquiryId,
        currency: oldQuote.currency,
        incoterm: oldQuote.incoterm,
        ...(oldQuote.incotermPlace !== undefined ? { incotermPlace: oldQuote.incotermPlace } : {}),
        taxResponsibilityHint: oldQuote.taxResponsibilityHint,
        lines,
        totalAmountMinor,
        payoutAccountId: oldQuote.payoutAccountId,
        verificationQrToken: signedLinks.signedQrCode,
        buyerViewToken: signedLinks.signedBuyerCode,
        validUntilIso: oldQuote.validUntilIso,
        status: 'DRAFT',
        approvedByUserId: null,
      }
      store.quotesById.set(nextQuote.id, nextQuote)

      await recordAudit(store, {
        tenantId,
        actor: userActor(ctx),
        action: 'quote.revised',
        targetType: 'quote',
        targetId: nextQuote.id,
        ip: ctx.ip,
        metadata: {
          quoteNumber: nextQuote.quoteNumber,
          previousQuoteId: oldQuote.id,
          previousVersion: oldQuote.version,
          version: nextQuote.version,
          totalAmountMinor: nextQuote.totalAmountMinor,
        },
      })

      return cloneQuote(nextQuote)
    },

    // E1-04：人工强制批准发送报价（需 quote.send 权限，严禁自动发送）
    async approveAndSendQuote(ctx: TenantContext, quoteId: string): Promise<QuoteVersionRecord> {
      const tenantId = requireTenantId(ctx.tenantId)
      assertCan({ role: ctx.role, grants: ctx.grants }, 'quote.send', 'write')

      const quote = store.quotesById.get(quoteId)
      if (!quote || quote.tenantId !== tenantId) {
        throw new AppError('not_found', '报价单不存在')
      }
      if (quote.status !== 'DRAFT') {
        throw new AppError('invalid_state', `报价单当前状态为 ${quote.status}，仅草稿状态可批准发送`)
      }
      if (store.now().getTime() >= Date.parse(quote.validUntilIso)) {
        throw new AppError('invalid_state', '报价单已超过有效期，无法发送')
      }

      const account = store.payoutAccounts.get(quote.payoutAccountId)
      if (!account || account.tenantId !== tenantId || account.status !== 'ACTIVE_LOCKED') {
        throw new AppError('precondition_failed', '关联收款账户未处于激活锁定状态，无法发送')
      }

      quote.status = 'SENT'
      quote.approvedByUserId = ctx.userId

      await recordAudit(store, {
        tenantId,
        actor: userActor(ctx),
        action: 'quote.sent',
        targetType: 'quote',
        targetId: quote.id,
        ip: ctx.ip,
        metadata: {
          quoteNumber: quote.quoteNumber,
          version: quote.version,
        },
      })

      return cloneQuote(quote)
    },

    // E1-06：买家通过签名令牌只读查看报价，自动拦截未发送草稿、已作废旧版与过期单据
    viewQuoteByBuyerToken(buyerViewToken: string): QuoteVersionRecord {
      const claims = verifySignedQuoteToken(store, buyerViewToken, 'view')
      if (!claims) {
        throw new AppError('not_found', '无效的买家报价查看链接')
      }
      const quote = store.quotesById.get(claims.quoteId)
      if (!quote || quote.tenantId !== claims.tenantId || quote.version !== claims.version) {
        throw new AppError('not_found', '报价单不存在')
      }
      if (quote.status === 'DRAFT') {
        throw new AppError('invalid_state', '报价草稿尚未经商户批准发送')
      }
      if (quote.status === 'SUPERSEDED') {
        throw new AppError('invalid_state', '该版本报价已作废，请使用最新报价链接')
      }
      if (quote.status === 'EXPIRED' || store.now().getTime() > Date.parse(quote.validUntilIso)) {
        quote.status = 'EXPIRED'
        throw new AppError('invalid_state', '报价单已过期')
      }

      if (quote.status === 'SENT') {
        quote.status = 'VIEWED'
        void recordAudit(store, {
          tenantId: quote.tenantId,
          actor: { type: 'BUYER', id: null },
          action: 'quote.viewed',
          targetType: 'quote',
          targetId: quote.id,
          metadata: {
            quoteNumber: quote.quoteNumber,
            version: quote.version,
          },
        })
      }

      return cloneQuote(quote)
    },
  }
}
