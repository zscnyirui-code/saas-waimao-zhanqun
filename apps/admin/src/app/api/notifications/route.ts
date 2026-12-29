// A6-01：站内收件箱只返回当前成员的通知摘要；读取列表不改变已读状态。
import { ERROR_CODES } from '@platform/core'
import en from '@/components/ui/notification-drawer-messages.en.json'
import zh from '@/components/ui/notification-drawer-messages.zh-CN.json'
import { getDb } from '@/server/db'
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
        `SELECT id, event_type, created_at, read_at, payload
           FROM notification
          WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND channel = 'IN_APP'
          ORDER BY created_at DESC, id DESC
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
      ...(row.event_type === 'kyb.decided' && row.payload?.result && Object.hasOwn(en.kybNext, row.payload.result)
        ? {
            notice: {
              title: {},
              body: {
                en: en.kybNext[row.payload.result as keyof typeof en.kybNext],
                'zh-CN': zh.kybNext[row.payload.result as keyof typeof zh.kybNext],
              },
            },
          }
        : {}),
      ...(row.event_type === 'wallet.topup_refused' && row.payload?.note
        ? { notice: { title: {}, body: { en: row.payload.note, 'zh-CN': row.payload.note } } }
        : {}),
      // A5-17: a refund whose transfer failed says so; the event's own name only says a request was decided.
      ...(row.event_type === 'refund_request.decided' && row.payload?.result === 'FAILED'
        ? {
            notice: {
              title: { en: en.refundFailed.title, 'zh-CN': zh.refundFailed.title },
              body: { en: en.refundFailed.body, 'zh-CN': zh.refundFailed.body },
            },
          }
        : {}),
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
