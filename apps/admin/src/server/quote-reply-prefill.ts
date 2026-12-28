import type { Db } from '@platform/db'
import { formatMinorMoney } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import type { ValueRef } from './ai-claim-filter'
import { isValidUuid } from './api-http'
import { readMerchantQuoteDetail } from './merchant-quotes-payments'
import type { AdminSession } from './session'

export interface ReplyPrefill {
  readonly subject: string
  readonly body: string
  readonly quoteId: string
  /** to check a buyer link handed over by the quote page; null when the quote has none */
  readonly linkTokenSha256: string | null
  /** the quote's figures, for a model to point to */
  readonly values: readonly ValueRef[]
  /** what stands before the buyer link in the text */
  readonly linkLabel: string
}

/**
 * The reply text for /inquiries/<id>?quote=<quote id>. Written here from the saved quote, never from the address: only a quote the
 * member may see, made for this inquiry, sent, not withdrawn or replaced, and still valid.
 */
export async function readQuoteReplyPrefill(db: Db, session: AdminSession, inquiryId: string, quoteId: string): Promise<ReplyPrefill | null> {
  if (!isValidUuid(inquiryId) || !isValidUuid(quoteId)) return null
  const detail = await readMerchantQuoteDetail(db, session, quoteId).catch(() => null)
  if (!detail) return null
  const linked = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ token_sha256: string | null }>(
      `SELECT encode(public_token_hash, 'hex') AS token_sha256 FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND inquiry_id = $2::uuid
          AND (status = 'ACCEPTED' OR (status IN ('SENT', 'VIEWED') AND public_token_hash IS NOT NULL)) AND (valid_until IS NULL OR valid_until > now())`,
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
  const values: ValueRef[] = [
    { id: 'q1', topic: 'price', label: 'quotation number', value: number },
    { id: 'q2', topic: 'price', label: 'quotation total', value: total },
    ...(terms ? [{ id: 'q3', topic: 'price' as const, label: 'trade terms', value: terms }] : []),
    ...(until ? [{ id: 'q4', topic: 'price' as const, label: 'quotation valid until', value: until }] : []),
  ]
  const link = { values, quoteId, linkTokenSha256: linked.rows[0]?.token_sha256 ?? null, linkLabel: zh ? '查看并确认报价：' : 'View and accept the quote: ' }
  return zh
    ? {
        ...link,
        subject: `报价单 ${number}`,
        body: `您好：\n\n感谢您的询盘。我们的报价单 ${number} 已备好，总额 ${total}${terms ? `（${terms}）` : ''}${until ? `，有效期至 ${until}` : ''}。\n\n如有问题请直接回复本邮件。`,
      }
    : {
        ...link,
        subject: `Quotation ${number}`,
        body: `Hello,\n\nThank you for your inquiry. Our quotation ${number} is ready: total ${total}${terms ? ` (${terms})` : ''}${until ? `, valid until ${until}` : ''}.\n\nPlease reply to this email with any questions.`,
      }
}
