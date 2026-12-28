import type { Db } from '@platform/db'
import { formatMinorMoney } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { isValidUuid } from './api-http'
import { readMerchantQuoteDetail } from './merchant-quotes-payments'
import type { AdminSession } from './session'

export interface ReplyPrefill {
  readonly subject: string
  readonly body: string
}

/**
 * The reply text for /inquiries/<id>?quote=<quote id>. Written here from the saved quote, never from the address: only a quote the
 * member may see, made for this inquiry, already sent and still valid.
 */
export async function readQuoteReplyPrefill(db: Db, session: AdminSession, inquiryId: string, quoteId: string): Promise<ReplyPrefill | null> {
  if (!isValidUuid(inquiryId) || !isValidUuid(quoteId)) return null
  const detail = await readMerchantQuoteDetail(db, session, quoteId).catch(() => null)
  if (!detail) return null
  const linked = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(
      `SELECT 1 FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND inquiry_id = $2::uuid
          AND status <> 'DRAFT' AND (valid_until IS NULL OR valid_until > now())`,
      [quoteId, inquiryId],
    ),
  )
  const { number, currency, totalMinor, incoterm, incotermPlace, validUntilIso, locale, hasIssuedVersion } = detail.quote
  if (linked.rows.length === 0 || !hasIssuedVersion || !number) return null
  // the buyer's language of the quote; merchants write the rest
  const zh = locale?.startsWith('zh') === true
  const total = formatMinorMoney(BigInt(totalMinor), currency, zh ? 'zh-CN' : 'en')
  const terms = [incoterm, incotermPlace].filter(Boolean).join(' ')
  const until = validUntilIso?.slice(0, 10)
  return zh
    ? {
        subject: `报价单 ${number}`,
        body: `您好：\n\n感谢您的询盘。我们的报价单 ${number} 已备好，总额 ${total}${terms ? `（${terms}）` : ''}${until ? `，有效期至 ${until}` : ''}。\n\n如有问题请直接回复本邮件。`,
      }
    : {
        subject: `Quotation ${number}`,
        body: `Hello,\n\nThank you for your inquiry. Our quotation ${number} is ready: total ${total}${terms ? ` (${terms})` : ''}${until ? `, valid until ${until}` : ''}.\n\nPlease reply to this email with any questions.`,
      }
}
