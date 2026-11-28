// @platform/transactional-docs 统一导出入口：E1 形式发票单据渲染器、商户中英双语安全/周报邮件与 15 语种买家询盘回执引擎。

import { renderBuyerInquiryReceiptMail } from './buyer-receipts.ts'
import { renderMerchantNotificationMail } from './merchant-notifications.ts'
import { renderProformaInvoiceDocument } from './proforma.ts'
import type { TransactionalDocsEngine } from './types.ts'

export * from './types.ts'

export function createTransactionalDocsEngine(): TransactionalDocsEngine {
  return {
    renderProformaInvoice(input) {
      return renderProformaInvoiceDocument(input)
    },
    renderMerchantNotification(locale, payload) {
      return renderMerchantNotificationMail(locale, payload)
    },
    renderBuyerInquiryReceipt(input) {
      return renderBuyerInquiryReceiptMail(input)
    },
  }
}
