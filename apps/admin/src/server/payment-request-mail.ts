// E3-08: the mail that tells the buyer about a payment request, sent through outbound_message and the mail adapter. It
// names the quote, the amount and the due date and links to the public quote page; bank details, the merchant's note and
// payment links stay off the mail.

import { createHash, randomBytes } from 'node:crypto'
import { sendResendMail } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { formatLocalizedMinorAmount } from '@/app/quotes/payments/[requestId]/payment-request-detail-model'
import { shownPaymentLabel } from '@/lib/payment-label'
import { isValidUuid } from './api-http'
import { buyerSellerName, SELLER_NAME_COLUMNS, type SellerNames } from './buyer-seller-name'
import { quoteBuyerLinks } from './merchant-quotes-payments'
import { MAYBE_ACCEPTED, replySenderInTx } from './reply-dispatch'
import type { AdminSession } from './session'
import { resendConfig } from './verification-mail'

/** none: nothing was queued for this request; no_email: the quote has no buyer address; paused: platform sending is paused */
export type BuyerMailState = 'sent' | 'queued' | 'failed' | 'unconfirmed' | 'link_replaced' | 'suppressed' | 'no_email' | 'paused' | 'none'

/** Why no mail can leave for this request now */
export type BuyerMailBlock = 'not_pending' | 'request_expired' | 'quote_not_open' | 'link_withdrawn' | 'suppressed' | 'daily_limit' | 'paused' | 'no_email'

const DAILY_LIMIT = 3

export interface BuyerMail {
  readonly buyerMail: BuyerMailState
  /** the member may send (or send again) now */
  readonly canSend: boolean
  readonly blocked?: BuyerMailBlock
}

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

interface Facts {
  status: string
  amount_minor: string
  currency: string
  expires_at: Date
  number: string | null
  locale: string
  tenant_slug: string
  has_email: boolean
  may_send: boolean
  may_read: boolean
  paused: boolean
  blocker: 'ok' | Exclude<BuyerMailBlock, 'suppressed' | 'daily_limit' | 'paused' | 'no_email'>
  suppressed: boolean
}

interface Row {
  id: string
  status: string
  subject: string
  body_text: string
  from_name: string | null
  to_email: string
  failure_reason: string | null
  /** the link in this text still opens the quote */
  current: boolean
  /** written in the last 24 hours */
  recent: boolean
}

async function facts(tx: Tx, requestId: string): Promise<Facts & { readonly seller: string }> {
  const row = isValidUuid(requestId)
    ? (
        await tx.query<Facts & SellerNames>(
          `SELECT r.status, r.amount_minor::text AS amount_minor, r.currency, r.expires_at, q.number, q.locale, t.slug AS tenant_slug,
                  ${SELLER_NAME_COLUMNS}, coalesce(i.buyer_email, c.email) IS NOT NULL AS has_email,
                  app_member_can(app_tenant_id(), 'payment_request.create', 'write') AS may_send,
                  app_member_can(app_tenant_id(), 'payment_request.create', 'read') AS may_read,
                  EXISTS (SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = r.tenant_id AND s.sending_paused_at IS NOT NULL) AS paused,
                  e3_payment_mail_blocker(r.id) AS blocker,
                  EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = r.tenant_id AND s.email = lower(coalesce(i.buyer_email, c.email))) AS suppressed
             FROM payment_request r
             JOIN quote q ON q.tenant_id = r.tenant_id AND q.id = r.quote_id
             JOIN tenant t ON t.id = r.tenant_id
             LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
             LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
             LEFT JOIN company_profile p ON p.tenant_id = r.tenant_id
            WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`,
          [requestId],
        )
      ).rows[0]
    : undefined
  if (!row) throw new AppError('not_found', 'payment request not found')
  return { ...row, seller: buyerSellerName(row, row.locale).name }
}

/** The attempts for one request, oldest first */
async function attempts(tx: Tx, requestId: string): Promise<Row[]> {
  return (
    await tx.query<Row>(
      `SELECT id, status, subject, body_text, from_name, to_email, failure_reason, e3_payment_mail_link_current(body_text) AS current,
              created_at > now() - interval '24 hours' AS recent
         FROM outbound_message
        WHERE tenant_id = app_tenant_id() AND kind = 'PAYMENT_REQUEST' AND starts_with(idempotency_key, 'payreq:' || $1::text || ':')
        ORDER BY created_at, id`,
      [requestId],
    )
  ).rows
}

const mayHaveArrived = (row: Row) => row.status === 'FAILED' && new RegExp(MAYBE_ACCEPTED).test(row.failure_reason ?? '')

/** Mails that left or may still leave in the last day; the same words go under one provider key and count once */
const counted = (rows: readonly Row[]) =>
  new Set(
    rows
      .filter((r) => r.recent && r.status !== 'SUPPRESSED' && (r.status !== 'FAILED' || mayHaveArrived(r)) && (r.status !== 'QUEUED' || r.current))
      .map((r) => r.body_text),
  ).size

function blockOf(f: Facts, rows: readonly Row[]): BuyerMailBlock | undefined {
  const last = rows.at(-1)
  if (f.blocker !== 'ok') return f.blocker
  // before the first attempt the state itself says these, and a suppressed address is still recorded once
  if (last && !f.has_email) return 'no_email'
  if (last && f.paused) return 'paused'
  if (f.suppressed && last) return 'suppressed'
  // a waiting or unconfirmed mail is sent again as it is, which adds none
  if (!(last?.current && (last.status === 'QUEUED' || mayHaveArrived(last))) && counted(rows) >= DAILY_LIMIT) return 'daily_limit'
  return undefined
}

function view(f: Facts, rows: readonly Row[]): BuyerMail {
  const last = rows.at(-1)
  const blocked = blockOf(f, rows)
  const canSend = f.may_send && f.has_email && !f.paused && !blocked
  const buyerMail: BuyerMailState = last
    ? mayHaveArrived(last)
      ? 'unconfirmed'
      : last.status === 'FAILED' || last.status === 'BOUNCED' || last.status === 'COMPLAINED'
        ? 'failed'
        : last.status === 'QUEUED'
          ? 'queued'
          : last.status === 'SUPPRESSED'
            ? 'suppressed'
            : last.current
              ? 'sent'
              : 'link_replaced'
    : !f.has_email
      ? 'no_email'
      : f.paused
        ? 'paused'
        : 'none'
  return { buyerMail, canSend, ...(blocked ? { blocked } : {}) }
}

export async function readPaymentRequestMail(db: Db, session: AdminSession, requestId: string): Promise<BuyerMail> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const f = await facts(tx, requestId)
    if (!f.may_read) throw new AppError('forbidden', 'insufficient permission to read payment requests')
    return view(f, await attempts(tx, requestId))
  })
}

/** The quote's language among those the quote page is worded in; any other quote gets English */
function mailWords(locale: string) {
  const language = /^zh[-_](tw|hk|mo|hant)/i.test(locale) ? 'zh-TW' : locale.startsWith('zh') ? 'zh-CN' : /^ar\b/i.test(locale) ? 'ar' : 'en'
  return { words: MAIL_WORDS[language], language, amountLocale: language.startsWith('zh') ? ('zh-CN' as const) : ('en' as const) }
}

/** U+2068 … U+2069: in an Arabic sentence, a Latin name keeps its own order */
const iso = (value: string) => `\u2068${value}\u2069`

/** The code in brackets, unless the formatted amount already carries it */
const withCode = (amount: string, currency: string, open = ' (', close = ')') => (amount.includes(currency) ? amount : `${amount}${open}${currency}${close}`)

const MAIL_WORDS = {
  en: {
    noNumber: 'your quote',
    subject: (ref: string, seller: string) => `Payment request: ${ref} from ${seller}`,
    sent: (ref: string, seller: string) => `${seller} has sent you a payment request for quote ${ref}.`,
    amount: (amount: string, currency: string) => `Amount: ${withCode(amount, currency)}`,
    due: (date: string) => `Due date: ${date}`,
    view: 'View the quote and how to pay: ',
    reminderSubject: (ref: string, seller: string) => `Payment reminder: ${ref} from ${seller}`,
    reminder: (ref: string, seller: string, label: string) => `This is a reminder from ${seller} about ${ref} (${label}).`,
    amountDue: (amount: string, _currency: string) => `Amount due: ${amount}`,
    dueBy: (date: string) => `Due by: ${date}`,
    overdue: (date: string) => `This payment is overdue: it was due by ${date}.`,
    cancelledSubject: (ref: string, seller: string) => `Payment request cancelled: quote ${ref} from ${seller}`,
    cancelled: (ref: string, seller: string) =>
      `${seller} has cancelled a payment request for quote ${ref}. Do not send money for it. If you have already sent money for it, contact the seller.`,
    payLink: 'Payment link: ',
    transferRef: 'Bank transfer reference: ',
  },
  'zh-CN': {
    noNumber: '（见链接）',
    subject: (ref: string, seller: string) => `付款请求：报价单 ${ref}（${seller}）`,
    sent: (ref: string, seller: string) => `${seller} 就报价单 ${ref} 向您发出付款请求。`,
    amount: (amount: string, currency: string) => `金额：${withCode(amount, currency, '（', '）')}`,
    due: (date: string) => `请在 ${date} 前付款。`,
    view: '查看报价与付款方式：',
    reminderSubject: (ref: string, seller: string) => `付款提醒：报价单 ${ref}（${seller}）`,
    reminder: (ref: string, seller: string, label: string) => `${seller} 提醒您支付报价单 ${ref} 的款项（${label}）。`,
    amountDue: (amount: string, currency: string) => `应付金额：${withCode(amount, currency, '（', '）')}`,
    dueBy: (date: string) => `请在 ${date} 前付款。`,
    overdue: (date: string) => `这笔款项已逾期：原应在 ${date} 前支付。`,
    cancelledSubject: (ref: string, seller: string) => `付款请求已取消：报价单 ${ref}（${seller}）`,
    cancelled: (ref: string, seller: string) => `${seller} 已取消报价单 ${ref} 的一笔付款请求。请不要再为它付款；如果您已经付款，请联系卖家。`,
    payLink: '付款链接：',
    transferRef: '银行转账附言：',
  },
  'zh-TW': {
    noNumber: '（見連結）',
    subject: (ref: string, seller: string) => `付款請求：報價單 ${ref}（${seller}）`,
    sent: (ref: string, seller: string) => `${seller} 就報價單 ${ref} 向您發出付款請求。`,
    amount: (amount: string, currency: string) => `金額：${withCode(amount, currency, '（', '）')}`,
    due: (date: string) => `請在 ${date} 前付款。`,
    view: '查看報價與付款方式：',
    reminderSubject: (ref: string, seller: string) => `付款提醒：報價單 ${ref}（${seller}）`,
    reminder: (ref: string, seller: string, label: string) => `${seller} 提醒您支付報價單 ${ref} 的款項（${label}）。`,
    amountDue: (amount: string, currency: string) => `應付金額：${withCode(amount, currency, '（', '）')}`,
    dueBy: (date: string) => `請在 ${date} 前付款。`,
    overdue: (date: string) => `這筆款項已逾期：原應在 ${date} 前支付。`,
    cancelledSubject: (ref: string, seller: string) => `付款請求已取消：報價單 ${ref}（${seller}）`,
    cancelled: (ref: string, seller: string) => `${seller} 已取消報價單 ${ref} 的一筆付款請求。請不要再為它付款；如果您已經付款，請聯絡賣家。`,
    payLink: '付款連結：',
    transferRef: '銀行匯款附言：',
  },
  // What a buyer may copy (quote number, amount, date, bank reference) stands on a line of its own with nothing added:
  // there it reads in order without the invisible isolates, which would be copied along. Names keep theirs.
  ar: {
    noNumber: '(انظر الرابط)',
    subject: (ref: string, seller: string) => `طلب دفع: عرض السعر ${ref} من ${iso(seller)}`,
    sent: (ref: string, seller: string) => `أرسل إليك ${iso(seller)} طلب دفع لعرض السعر:\n${ref}`,
    amount: (amount: string, currency: string) => `المبلغ:\n${withCode(amount, currency)}`,
    due: (date: string) => `تاريخ الاستحقاق:\n${date}`,
    view: 'اعرض عرض السعر وطرق الدفع: ',
    reminderSubject: (ref: string, seller: string) => `تذكير بالدفع: ${ref} من ${iso(seller)}`,
    reminder: (ref: string, seller: string, label: string) => `هذا تذكير من ${iso(seller)} بخصوص دفعة (${iso(label)}) لعرض السعر:\n${ref}`,
    amountDue: (amount: string, currency: string) => `المبلغ المستحق:\n${withCode(amount, currency)}`,
    dueBy: (date: string) => `يُرجى الدفع قبل:\n${date}`,
    overdue: (date: string) => `هذه الدفعة متأخرة، وكان تاريخ استحقاقها:\n${date}`,
    cancelledSubject: (ref: string, seller: string) => `تم إلغاء طلب الدفع: عرض السعر ${ref} من ${iso(seller)}`,
    cancelled: (ref: string, seller: string) =>
      `ألغى ${iso(seller)} طلب دفع. لا ترسل أي مبلغ مقابله. إذا كنت قد دفعت بالفعل، فتواصل مع البائع. عرض السعر:\n${ref}`,
    payLink: 'رابط الدفع: ',
    transferRef: 'بيان التحويل المصرفي:\n',
  },
} as const

/** Sent once, when the merchant cancels a request the buyer was mailed; the merchant's reason never goes out */
export function paymentCancelledMail(input: {
  readonly locale: string
  readonly seller: string
  readonly number: string | null
  readonly amountMinor: bigint
  readonly currency: string
}): { readonly subject: string; readonly text: string } {
  const { words, amountLocale } = mailWords(input.locale)
  const reference = input.number ?? words.noNumber
  const amount = formatLocalizedMinorAmount(input.amountMinor, input.currency, amountLocale)
  return {
    subject: words.cancelledSubject(reference, input.seller),
    text: [words.cancelled(reference, input.seller), words.amount(amount, input.currency)].join('\n'),
  }
}

/** The reminder a member sends by hand, in the quote's language like the payment mail */
export function paymentReminderMail(input: {
  readonly locale: string
  readonly seller: string
  readonly number: string | null
  readonly label: string
  readonly remainingMinor: bigint
  readonly currency: string
  readonly expiresAt: Date
  readonly viewUrl: string | undefined
  readonly paymentUrl: string | null | undefined
  readonly transferReference: string | null | undefined
  readonly note: string | undefined
}): { readonly subject: string; readonly text: string } {
  const { words, amountLocale, language } = mailWords(input.locale)
  const reference = input.number ?? words.noNumber
  const amount = formatLocalizedMinorAmount(input.remainingMinor, input.currency, amountLocale)
  const due = input.expiresAt.toISOString().slice(0, 10)
  return {
    subject: words.reminderSubject(reference, input.seller),
    text: [
      words.reminder(reference, input.seller, shownPaymentLabel(input.label, language)),
      words.amountDue(amount, input.currency),
      input.expiresAt.getTime() <= Date.now() ? words.overdue(due) : words.dueBy(due),
      input.viewUrl ? `${words.view}${input.viewUrl}` : '',
      input.paymentUrl ? `${words.payLink}${input.paymentUrl}` : '',
      input.transferReference ? `${words.transferRef}${input.transferReference}` : '',
      input.note ? `\n${input.note}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

async function compose(tx: Tx, session: AdminSession, f: Facts & { readonly seller: string }) {
  const token = randomBytes(24).toString('base64url')
  const { buyerViewUrl } = await quoteBuyerLinks(tx, session, f.tenant_slug, f.locale, token)
  const { words, amountLocale } = mailWords(f.locale)
  const amount = formatLocalizedMinorAmount(BigInt(f.amount_minor), f.currency, amountLocale)
  const due = f.expires_at.toISOString().slice(0, 10)
  const reference = f.number ?? words.noNumber
  return {
    tokenHash: createHash('sha256').update(token, 'utf8').digest('hex'),
    subject: words.subject(reference, f.seller),
    text: [words.sent(reference, f.seller), words.amount(amount, f.currency), words.due(due), `${words.view}${buyerViewUrl}`].join('\n'),
  }
}

/**
 * Queues the mail for one request and hands it to the provider. A waiting mail whose link still opens is sent as it is;
 * otherwise a new attempt is queued. Nothing else sends a waiting mail: the merchant has to ask again. `automatic` is the send on creating the request: it happens only while there is no attempt yet.
 */
export async function sendPaymentRequestMail(db: Db, session: AdminSession, requestId: string, automatic = false): Promise<BuyerMail> {
  const memberCtx = { ...session, actor: 'MEMBER' } as const
  const config = resendConfig()
  const queued = await db.asTenant(memberCtx, async (tx) => {
    const f = await facts(tx, requestId)
    if (!f.may_send) throw new AppError('forbidden', 'insufficient permission to send payment requests')
    if (f.status !== 'PENDING') throw new AppError('conflict', 'only PENDING payment requests can be mailed')
    const before = await attempts(tx, requestId)
    const last = before.at(-1)
    if (blockOf(f, before) || (automatic && last)) return undefined
    if (last?.status === 'QUEUED' && last.current) return last
    if (!f.has_email || f.paused) return undefined
    // a failure that may still have been accepted is sent again as the same mail, under the same provider key
    const repeat = last && mayHaveArrived(last) && last.current
    const mail = repeat ? { subject: last.subject, text: last.body_text, tokenHash: null } : await compose(tx, session, f)
    const sender = await replySenderInTx(tx, 'payments@platform-mail.example')
    const res = await tx.query<Row>(
      `SELECT id, status, subject, body_text, from_name, to_email, failure_reason, true AS current, true AS recent
         FROM e3_queue_payment_mail($1::uuid, $2::int, $3, $4, $5, $6, decode($7, 'hex'))`,
      [requestId, before.length + 1, sender.fromEmail, f.seller, mail.subject, mail.text, mail.tokenHash],
    )
    return res.rows[0]
  })

  if (queued?.status === 'QUEUED' && config) {
    const claimed = await db.asTenant(memberCtx, async (tx) => {
      const res = await tx.query<{ from_email: string; reply_to_email: string | null }>(
        `SELECT from_email, reply_to_email FROM e3_claim_payment_mail($1::uuid, 'resend')`,
        [queued.id],
      )
      const row = res.rows[0]
      if (!row) return undefined
      // the first attempt with these very words that may have reached the provider keeps naming the send
      const key = (await attempts(tx, requestId)).find((a) => a.body_text === queued.body_text && a.to_email === queued.to_email && mayHaveArrived(a))
      return { ...row, key: key?.id ?? queued.id }
    })
    if (claimed) {
      const name = (queued.from_name ?? '').replace(/["<>\r\n]/g, '').trim()
      const result = await sendResendMail(config.apiKey, {
        from: name ? `"${name}" <${claimed.from_email}>` : claimed.from_email,
        to: queued.to_email,
        ...(claimed.reply_to_email ? { replyTo: claimed.reply_to_email } : {}),
        subject: queued.subject,
        text: queued.body_text,
        idempotencyKey: claimed.key,
      })
      await db.asTenant(memberCtx, (tx) =>
        tx.query('SELECT e3_record_payment_mail($1::uuid, $2, $3)', [
          queued.id,
          'messageId' in result ? result.messageId : null,
          'failure' in result ? result.failure : null,
        ]),
      )
    }
  }
  return readPaymentRequestMail(db, session, requestId)
}

/** The mail that goes with a new request. The request stands whatever happens to it: the merchant sees the state and can resend */
export async function mailNewPaymentRequest(db: Db, session: AdminSession, requestId: string): Promise<BuyerMailState> {
  return sendPaymentRequestMail(db, session, requestId, true).then(
    (mail) => mail.buyerMail,
    (error) => {
      console.error('payment request mail not sent', error instanceof Error ? error.message : error)
      return 'none' as const
    },
  )
}
