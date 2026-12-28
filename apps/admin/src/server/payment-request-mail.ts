// E3-08: the mail that tells the buyer about a payment request, sent through outbound_message and the mail adapter. It
// names the quote, the amount and the due date and links to the public quote page; bank details, the merchant's note and
// payment links stay off the mail.
import { createHash, randomBytes } from 'node:crypto'
import { sendResendMail } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { formatLocalizedMinorAmount } from '@/app/quotes/payments/[requestId]/payment-request-detail-model'
import { isValidUuid } from './api-http'
import { quoteBuyerLinks, SELLER_LEGAL_NAME_SQL } from './merchant-quotes-payments'
import { MAYBE_ACCEPTED, replySenderInTx } from './reply-dispatch'
import type { AdminSession } from './session'
import { resendConfig } from './verification-mail'

/** none: nothing was queued for this request; no_email: the quote has no buyer address; paused: platform sending is paused */
export type BuyerMailState = 'sent' | 'queued' | 'failed' | 'suppressed' | 'no_email' | 'paused' | 'none'

export interface BuyerMail {
  readonly buyerMail: BuyerMailState
  /** the member may send (or send again) now */
  readonly canSend: boolean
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
  seller: string
  has_email: boolean
  may_send: boolean
  may_read: boolean
  paused: boolean
}

interface Row {
  id: string
  status: string
  subject: string
  body_text: string
  from_name: string | null
  to_email: string
  failure_reason: string | null
}

async function facts(tx: Tx, requestId: string): Promise<Facts> {
  const row = isValidUuid(requestId)
    ? (
        await tx.query<Facts>(
          `SELECT r.status, r.amount_minor::text AS amount_minor, r.currency, r.expires_at, q.number, q.locale, t.slug AS tenant_slug,
                  coalesce((SELECT v.document->>'sellerLegalName' FROM quote_version v WHERE v.tenant_id = q.tenant_id AND v.quote_id = q.id
                             ORDER BY v.revision DESC LIMIT 1), ${SELLER_LEGAL_NAME_SQL}) AS seller, coalesce(i.buyer_email, c.email) IS NOT NULL AS has_email,
                  app_member_can(app_tenant_id(), 'payment_request.create', 'write') AS may_send,
                  app_member_can(app_tenant_id(), 'payment_request.create', 'read') AS may_read,
                  EXISTS (SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = r.tenant_id AND s.sending_paused_at IS NOT NULL) AS paused
             FROM payment_request r
             JOIN quote q ON q.tenant_id = r.tenant_id AND q.id = r.quote_id
             JOIN tenant t ON t.id = r.tenant_id
             LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
             LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
            WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`,
          [requestId],
        )
      ).rows[0]
    : undefined
  if (!row) throw new AppError('not_found', 'payment request not found')
  return row
}

/** The attempts for one request, oldest first */
async function attempts(tx: Tx, requestId: string): Promise<Row[]> {
  return (
    await tx.query<Row>(
      `SELECT id, status, subject, body_text, from_name, to_email, failure_reason FROM outbound_message
        WHERE tenant_id = app_tenant_id() AND kind = 'PAYMENT_REQUEST' AND starts_with(idempotency_key, 'payreq:' || $1::text || ':')
        ORDER BY created_at, id`,
      [requestId],
    )
  ).rows
}

function view(f: Facts, last: Row | undefined): BuyerMail {
  const canSend = f.may_send && f.status === 'PENDING' && f.has_email && !f.paused
  const buyerMail: BuyerMailState = last
    ? last.status === 'FAILED' || last.status === 'BOUNCED' || last.status === 'COMPLAINED'
      ? 'failed'
      : last.status === 'QUEUED'
        ? 'queued'
        : last.status === 'SUPPRESSED'
          ? 'suppressed'
          : 'sent'
    : !f.has_email
      ? 'no_email'
      : f.paused
        ? 'paused'
        : 'none'
  return { buyerMail, canSend }
}

export async function readPaymentRequestMail(db: Db, session: AdminSession, requestId: string): Promise<BuyerMail> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const f = await facts(tx, requestId)
    if (!f.may_read) throw new AppError('forbidden', 'insufficient permission to read payment requests')
    return view(f, (await attempts(tx, requestId)).at(-1))
  })
}

async function compose(tx: Tx, session: AdminSession, f: Facts) {
  const token = randomBytes(24).toString('base64url')
  const { buyerViewUrl } = await quoteBuyerLinks(tx, session, f.tenant_slug, f.locale, token)
  const zh = f.locale.startsWith('zh')
  const amount = formatLocalizedMinorAmount(BigInt(f.amount_minor), f.currency, zh ? 'zh-CN' : 'en')
  const due = f.expires_at.toISOString().slice(0, 10)
  const reference = f.number ?? (zh ? '（见链接）' : 'your quote')
  return {
    tokenHash: createHash('sha256').update(token, 'utf8').digest('hex'),
    subject: zh ? `付款请求：报价单 ${reference}（${f.seller}）` : `Payment request: ${reference} from ${f.seller}`,
    text: (zh
      ? [
          `${f.seller} 就报价单 ${reference} 向您发出付款请求。`,
          `金额：${amount}（${f.currency}）`,
          `请在 ${due} 前付款。`,
          `查看报价与付款方式：${buyerViewUrl}`,
        ]
      : [
          `${f.seller} has sent you a payment request for quote ${reference}.`,
          `Amount: ${amount} (${f.currency})`,
          `Due date: ${due}`,
          `View the quote and how to pay: ${buyerViewUrl}`,
        ]
    ).join('\n'),
  }
}

/**
 * Queues the mail for one request and hands it to the provider. A waiting mail is sent as it is; otherwise a new attempt
 * is queued. `automatic` is the send on creating the request: it happens only while there is no attempt yet.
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
    if (last && (automatic || last.status === 'QUEUED')) return last.status === 'QUEUED' ? last : undefined
    if (!f.has_email || f.paused) return undefined
    // a failure that may still have been accepted is sent again as the same mail, under the same provider key
    const repeat = last?.status === 'FAILED' && new RegExp(MAYBE_ACCEPTED).test(last.failure_reason ?? '')
    const mail = repeat ? { subject: last.subject, text: last.body_text, tokenHash: '00'.repeat(32) } : await compose(tx, session, f)
    const sender = await replySenderInTx(tx, 'payments@platform-mail.example')
    const res = await tx.query<Row>(
      `SELECT id, status, subject, body_text, from_name, to_email, failure_reason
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
      const key = (await attempts(tx, requestId)).find(
        (a) =>
          a.body_text === queued.body_text &&
          a.to_email === queued.to_email &&
          a.status === 'FAILED' &&
          new RegExp(MAYBE_ACCEPTED).test(a.failure_reason ?? ''),
      )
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
