// A6-01：站内收件箱只返回当前成员的通知摘要；读取列表不改变已读状态。
import { ERROR_CODES } from '@platform/core'
import en from '@/components/ui/notification-drawer-messages.en.json'
import zh from '@/components/ui/notification-drawer-messages.zh-CN.json'
import { plainAmountFromMicros } from '@/lib/format-micros'
import { getDb } from '@/server/db'
import { securityEventWords } from '@/server/security-event-words'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
type InboxRow = {
  id: string
  event_type: string | null
  created_at: Date
  read_at: Date | null
  payload: {
    note?: string
    payment_request_id?: string
    quoteId?: string
    reason?: string
    inquiryId?: string
    country?: string
    product?: string
    quantity?: number
    kind?: string
    request_id?: string
    name?: string
    result?: string
    amountMicros?: string
    balanceMicros?: string
    available_micros?: number | string
    sandbox?: boolean
    event?: string
    bankName?: string
    accountLast4?: string
    currency?: string
    title?: Record<string, string>
    count?: number
    /** certificate_expired: where the live site still names it, and whether it could be read */
    pages?: string[]
    more?: number
    checked?: boolean
    body?: Record<string, string>
  } | null
  refund_currency: string | null
  refund_approved: string | null
  refund_note: string | null
}

const both = (en: string, zh: string) => ({ en, 'zh-CN': zh })

/** What happened, for the events whose own name does not say it */
function eventNotice(row: InboxRow): { notice?: { title: Record<string, string>; body: Record<string, string> } } {
  if (row.event_type === 'security.alert') {
    const words = securityEventWords(row.payload?.kind, row.payload?.event)
    return words ? { notice: { title: {}, body: both(words.en, words.zh) } } : {}
  }
  if (row.event_type !== 'refund_request.decided') return {}
  // A5-17: a refund whose transfer failed says so
  if (row.payload?.result === 'FAILED') {
    return { notice: { title: both(en.refundFailed.title, zh.refundFailed.title), body: both(en.refundFailed.body, zh.refundFailed.body) } }
  }
  if (row.payload?.result === 'APPROVED' && row.refund_currency && row.refund_approved) {
    const amount = `${row.refund_currency} ${plainAmountFromMicros(row.refund_approved, row.refund_currency)}`
    return {
      notice: {
        title: both(en.refundApproved.title, zh.refundApproved.title),
        body: both(en.refundApproved.body.replace('{amount}', amount), zh.refundApproved.body.replace('{amount}', amount)),
      },
    }
  }
  if (row.payload?.result === 'REJECTED') {
    // what staff wrote for the merchant comes first
    const note = row.refund_note ? `${row.refund_note} ` : ''
    return {
      notice: {
        title: both(en.refundRefused.title, zh.refundRefused.title),
        body: both(note + en.refundRefused.body, note + zh.refundRefused.body),
      },
    }
  }
  return {}
}

function failure(code: 'unauthenticated' | 'forbidden' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<InboxRow>(
        `SELECT n.id, n.event_type, n.created_at, n.read_at, n.payload,
                r.currency AS refund_currency, r.approved_micros::text AS refund_approved, r.decision_note AS refund_note
           FROM notification n
           LEFT JOIN refund_request r
             ON n.event_type = 'refund_request.decided' AND r.tenant_id = n.tenant_id AND r.id::text = n.payload ->> 'request_id'
          WHERE n.tenant_id = $1::uuid AND n.user_id = $2::uuid AND n.channel = 'IN_APP'
          ORDER BY n.created_at DESC, n.id DESC
          LIMIT 50`,
        [session.tenantId, session.userId],
      ),
    )
    const items = rows.map((row) => ({
      id: row.id,
      eventType: row.event_type,
      createdAt: row.created_at.toISOString(),
      // H2-06: which quote is waiting or decided, and why it was rejected. No amount is stored.
      ...(row.payload?.kind === 'quote_approval' && row.payload.quoteId
        ? { quoteApproval: { quoteId: row.payload.quoteId, reason: row.payload.reason ?? null } }
        : {}),
      // E1-06: a buyer wrote on this quote; the drawer links to its editor.
      ...(row.payload?.kind === 'quote_message' && row.payload.quoteId ? { quoteMessage: { quoteId: row.payload.quoteId } } : {}),
      // C6-10: why a scheduled publish did not go out.
      ...(row.payload?.kind === 'scheduled_publish' ? { publishFailure: { reason: row.payload.reason ?? 'unknown' } } : {}),
      readAt: row.read_at?.toISOString() ?? null,
      // A5: what a credited top-up brought; only those who manage the wallet receive this notification.
      ...(row.event_type === 'wallet.topped_up' && row.payload?.currency && row.payload.amountMicros && row.payload.balanceMicros
        ? {
            topup: {
              currency: row.payload.currency,
              amountMicros: row.payload.amountMicros,
              balanceMicros: row.payload.balanceMicros,
              sandbox: row.payload.sandbox === true,
            },
          }
        : {}),
      // A5-04: what is left, for the low-balance notice.
      ...(row.event_type === 'wallet.low_balance' && row.payload?.currency && row.payload.available_micros !== undefined
        ? { lowBalance: { currency: row.payload.currency, availableMicros: String(row.payload.available_micros) } }
        : {}),
      // E2-08: a receiving bank account was added or turned on; masked tail only.
      ...(row.payload?.kind === 'payout_account' && row.payload.accountLast4 && row.payload.currency
        ? {
            bankAccount: {
              event: row.payload.event === 'activated' ? 'activated' : 'added',
              bankName: row.payload.bankName ?? '',
              accountLast4: row.payload.accountLast4,
              currency: row.payload.currency,
            },
          }
        : {}),
      // E3-09: a slip the buyer sent; the drawer links to that payment request.
      ...(row.event_type === 'payment.slip_uploaded' && row.payload?.payment_request_id ? { paymentRequestId: row.payload.payment_request_id } : {}),
      // A6-05 / D2-04: which inquiry an unread reminder or an assignment is about.
      ...((row.event_type === 'inquiry.assigned' || row.payload?.kind === 'unread') && row.payload?.inquiryId
        ? { inquiryRef: { id: row.payload.inquiryId, unread: row.payload.kind === 'unread' } }
        : {}),
      // D2-04: several inquiries handed over at once are one notice.
      ...(row.payload?.kind === 'budget_warning' ? { budgetWarning: true } : {}),
      // B2-09: what staff decided about a certificate, and why it was refused
      ...(row.payload?.kind === 'certificate_check' && row.payload.name
        ? { certificateCheck: { name: row.payload.name, passed: row.payload.result === 'PASSED', reason: row.payload.reason ?? null } }
        : {}),
      ...(row.payload?.kind === 'certificate_expired' && row.payload.name
        ? {
            certificateExpired: { name: row.payload.name, pages: row.payload.pages ?? [], more: row.payload.more ?? 0, checked: row.payload.checked !== false },
          }
        : {}),
      ...(row.payload?.kind === 'handover' && row.payload.count ? { handover: { count: row.payload.count } } : {}),
      // A6-07: only the inquiry facts leave the payload; the drawer words the title and links to the inquiry.
      ...((row.event_type === 'inquiry.received' || row.event_type === 'inquiry.buyer_replied') && row.payload?.inquiryId
        ? {
            inquiry: {
              id: row.payload.inquiryId,
              country: row.payload.country ?? null,
              product: row.payload.product ?? null,
              quantity: row.payload.quantity ?? null,
            },
          }
        : {}),
      // A5-06: why staff refused a bank transfer, as they wrote it for the merchant; the title is the event's own name.
      // an approval changes nothing on a site that is already live until it is published again
      ...(row.event_type === 'kyb.decided' && row.payload?.result === 'APPROVED'
        ? { notice: { title: {}, body: { en: en.kybNext.APPROVED, 'zh-CN': zh.kybNext.APPROVED } } }
        : {}),
      ...(row.event_type === 'wallet.topup_refused' && row.payload?.note
        ? { notice: { title: {}, body: { en: row.payload.note, 'zh-CN': row.payload.note } } }
        : {}),
      ...eventNotice(row),
      // I1-07: a platform notice carries its own wording, per language.
      ...(row.event_type === 'announcement.published' && row.payload?.title && row.payload.body
        ? { notice: { title: row.payload.title, body: row.payload.body } }
        : {}),
    }))
    return Response.json({ items }, { headers })
  } catch (error) {
    // asTenant 在进入查询回调前核对 ACTIVE 成员；它目前抛普通 Error，而非带错误码的异常。
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
