// E1 报价单与形式发票（Proforma Invoice）可打印语义表格 HTML/纯文本单据渲染器 + A1/A2/A6/D1/E2/G4 中英双语后台通知及 15 语种买家回执模板引擎契约。

import type { AdminLocale, SiteLocale } from '@platform/core'
import type { WeeklyBusinessDigest } from '@platform/growth-ops'
import type { QuoteVersionRecord } from '@platform/trade-payments'

export interface ProformaInvoiceRenderInput {
  readonly quote: QuoteVersionRecord
  readonly sellerLegalName: string
  readonly sellerAddress: string
  readonly buyerCompanyName: string
  readonly buyerContactName: string
  readonly maskedBeneficiaryAccount: string
  readonly beneficiaryBankName: string
  /** E2 若收款户仍处于 24h 冷静期，单据必须拒绝生成正式付款指引或标红阻断 */
  readonly payoutAccountInCooldown?: boolean
  readonly verificationBaseUrl: string
  readonly locale: 'en' | 'zh-CN'
  readonly nowIso?: string
}

export interface RenderedProformaDocument {
  readonly documentNumber: string
  readonly statusBanner: 'OFFICIAL_ACTIVE' | 'DRAFT_NOT_VALID_FOR_PAYMENT' | 'EXPIRED_QUOTE'
  readonly verificationUrl: string
  readonly html: string
  readonly plainText: string
  readonly contentSha256: string
}

export type MerchantNotificationTemplateKind =
  | {
      readonly kind: 'OTP_VERIFICATION'
      readonly code: string
      readonly expiresMinutes: number
    }
  | {
      readonly kind: 'PAYOUT_ACCOUNT_COOLDOWN_ALERT'
      readonly maskedAccount: string
      readonly effectiveAtIso: string
    }
  | {
      readonly kind: 'OWNERSHIP_TRANSFER_COOLDOWN_ALERT'
      readonly targetUserEmail: string
      readonly effectiveAtIso: string
    }
  | {
      readonly kind: 'FREE_FALLBACK_INQUIRY_ALERT'
      readonly buyerName: string
      readonly inquirySummary: string
      readonly walletDepleted: boolean
    }
  | {
      readonly kind: 'WEEKLY_BUSINESS_DIGEST'
      readonly digest: WeeklyBusinessDigest
      readonly companyName: string
    }

export interface RenderedTransactionalMail {
  readonly subject: string
  readonly htmlBody: string
  readonly textBody: string
}

export interface TransactionalDocsEngine {
  /** E1 渲染可打印形式发票与报价单（遵循现代 Web responsive-table 语义表头 scope="col" + @media print + 严格 HTML 实体转义防 XSS） */
  renderProformaInvoice(input: ProformaInvoiceRenderInput): RenderedProformaDocument

  /** 渲染商户侧中英双语（zh-CN / en）关键安全、账务与经营周报邮件 */
  renderMerchantNotification(locale: AdminLocale, payload: MerchantNotificationTemplateKind): RenderedTransactionalMail

  /** D1 渲染覆盖全部 15 种买家站点语言（SITE_LOCALES）的询盘自动受理回执（绝不承诺未确认事实与价格） */
  renderBuyerInquiryReceipt(input: {
    readonly locale: SiteLocale
    readonly sellerDisplayName: string
    readonly buyerName: string
    readonly inquiryReferenceId: string
  }): RenderedTransactionalMail
}
