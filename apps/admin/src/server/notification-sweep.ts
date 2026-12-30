// A6-03/04: the hourly job. Adds the time-based events and sends every notification e-mail that has become due (held by
// quiet hours, or collected for the daily digest). Without a mail service nothing is claimed: rows stay QUEUED (not sent).
// Relative and package imports only: the script runs under plain node.
import { sendResendMail } from '@platform/adapters'
import { inquiryAlertTitle } from '@platform/core/inquiry-alert-title'
import type { Db } from '@platform/db'
import en from '../components/ui/notification-drawer-messages.en.json' with { type: 'json' }
import zh from '../components/ui/notification-drawer-messages.zh-CN.json' with { type: 'json' }
import { certificateCheckText, certificateExpiredText } from '../lib/certificate-form.ts'
import { lowBalanceText, refundDecisionText, topupCreditedText } from '../lib/format-micros.ts'
import { announceExpiredCertificates } from './certificate-expiry-notice.ts'
import { configuredAdminOrigin } from './public-admin-origin.ts'
import { SECURITY_EVENTS } from './security-event-words.ts'
import { resendConfig } from './verification-mail.ts'

const CTX = { workflowKey: 'a6.notification_sweep', runId: 'sweep' }

interface Due {
  readonly id: string
  readonly attempts: number
  readonly tenant_id: string
  readonly user_id: string
  readonly digest: boolean
  readonly email: string
  readonly locale: string
  readonly event_type: string
  readonly created_at: Date | string
  readonly time_zone: string
  readonly payload: {
    event?: string
    inquiryId?: string
    country?: string
    product?: string
    quantity?: number
    kind?: string
    reason?: string
    appealUsed?: boolean
    currency?: string
    amountMicros?: string
    balanceMicros?: string
    available_micros?: number | string
    sandbox?: boolean
    name?: string
    result?: string
    status?: string
    case_id?: string
    count?: number
    quote_id?: string
    quoteId?: string
    payment_request_id?: string
    request_id?: string
    note?: string
  }
}

// Security notices say what happened, when (workspace time) and what to do. No address or device is named: the app does
// not show the member one for these events.
function securityNotice(mail: Due): { subject: string; line: string } | null {
  const event = mail.event_type === 'security.alert' ? SECURITY_EVENTS[[mail.payload.kind, mail.payload.event].filter(Boolean).join('.')] : undefined
  if (!event) return null
  const zhCN = mail.locale.startsWith('zh')
  const what = zhCN ? event.zh : event.en
  const ownership = mail.payload.kind === 'ownership_transfer'
  const at = new Intl.DateTimeFormat('sv-SE', { timeZone: mail.time_zone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(mail.created_at))
  const advice = ownership
    ? zhCN
      ? '如果不是你本人或你们团队发起的：请立即打开下面的页面核对，并联系工作区所有者和平台客服。'
      : 'If neither you nor your team did this: open the page below now, check it, and contact the workspace owner and platform support.'
    : zhCN
      ? '如果不是你本人操作：请立即打开下面的页面，退出其他设备、删除不认识的通行密钥，检查两步验证，并告知工作区所有者。'
      : 'If this was not you: open the page below now, sign out your other devices, remove passkeys you do not know, check two-step verification and tell the workspace owner.'
  const origin = configuredAdminOrigin()
  const link = origin ? `${origin}${ownership ? '/settings/ownership' : '/settings/devices'}` : undefined
  return {
    subject: zhCN ? `安全提醒：${what}` : `Security notice: ${what}`,
    line: [what, zhCN ? `时间：${at}（${mail.time_zone}）` : `Time: ${at} (${mail.time_zone})`, advice, link].filter(Boolean).join('\n'),
  }
}

const MONEY_IN = new Set(['payment.slip_uploaded', 'payment.succeeded', 'payment.balance_due'])

/** The quote or payment request an e-mail is about: its quote number and its page in the admin. */
async function recordOf(db: Db, row: Due): Promise<{ number: string | null; path: string } | null> {
  const requestId = MONEY_IN.has(row.event_type) ? row.payload.payment_request_id : undefined
  const quoteId = row.event_type === 'quote.accepted' ? row.payload.quote_id : row.event_type === 'quote.buyer_message' ? row.payload.quoteId : undefined
  // every certificate notice leads to where it is renewed
  // one still named on the site leads to the pages that are live
  if (row.event_type === 'certificate.expiring') return { number: null, path: (row.payload as { pages?: string[] }).pages?.length ? '/site/pages' : '/facts' }
  if (row.event_type === 'wallet.topup_refused') return { number: null, path: '/wallet/transfer' }
  if (row.event_type === 'kyb.decided') return { number: null, path: '/settings/verification' }
  if (row.event_type === 'refund_request.decided') return { number: null, path: '/wallet/refund-invoice-sample' }
  // the approval notices carry `quoteId`; the page they ask the reader to act on is the quote itself
  if (row.event_type.startsWith('quote.approval_') && (row.payload as { quoteId?: string }).quoteId)
    return { number: null, path: `/quotes/editor/${(row.payload as { quoteId: string }).quoteId}` }
  if (!requestId && !quoteId) return null
  const found = await db.asSystem(CTX, (tx) =>
    tx.query<{ number: string | null }>(
      requestId
        ? `SELECT q.number FROM payment_request r JOIN quote q ON q.tenant_id = r.tenant_id AND q.id = r.quote_id
            WHERE r.tenant_id = $1 AND r.id = $2`
        : 'SELECT number FROM quote WHERE tenant_id = $1 AND id = $2',
      [row.tenant_id, requestId ?? quoteId],
    ),
  )
  return { number: found.rows[0]?.number ?? null, path: requestId ? `/quotes/payments/${requestId}` : `/quotes/editor/${quoteId}` }
}

// long enough to know what is asked, short enough that a stranger cannot fill the merchant's mail
const EXCERPT = 180

/**
 * What a buyer wrote on a quote, read when the mail goes out: the notification itself stores no buyer text. One mail covers
 * the hour, so it quotes the newest message since the notice, says how many there are, and that later ones are not mailed.
 */
async function buyerMessage(db: Db, row: Due): Promise<string[]> {
  if (row.event_type !== 'quote.buyer_message' || !row.payload.quoteId) return []
  const found = await db.asSystem(CTX, (tx) =>
    tx.query<{ body: string; total: number; name: string | null; company: string | null }>(
      // the note written with an acceptance is not a message (as in a6_on_quote_comment)
      `SELECT m.body, count(*) OVER ()::int AS total,
              coalesce(nullif(btrim(c.name), ''), i.buyer_name) AS name, coalesce(nullif(btrim(co.name), ''), i.buyer_company) AS company
         FROM notification_delivery d
         JOIN notification n ON n.tenant_id = d.tenant_id AND n.id = d.notification_id
         JOIN quote_comment m ON m.tenant_id = d.tenant_id AND m.quote_id = $3 AND m.created_at >= n.created_at
         JOIN quote q ON q.tenant_id = m.tenant_id AND q.id = m.quote_id AND q.accepted_at IS DISTINCT FROM m.created_at
         -- never one buyer's name with another's company: the inquiry speaks only when it is the contact's own, or there is none
         LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id AND (q.contact_id IS NULL OR i.contact_id = q.contact_id)
         LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
         LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
        WHERE d.tenant_id = $1 AND d.id = $2
        ORDER BY m.created_at DESC LIMIT 1`,
      [row.tenant_id, row.id, row.payload.quoteId],
    ),
  )
  const message = found.rows[0]
  if (!message) return []
  const copy = row.locale.startsWith('zh') ? zh : en
  // one line each, so that buyer text cannot pose as other lines of the mail; no format characters (they can reverse the
  // reading order) but the two joiners that Arabic, Persian and emoji need
  const line = (text: string) => {
    const kept = text
      .replace(/(?![\u200C\u200D])\p{Cf}/gu, '')
      .replace(/[\s\p{Cc}]+/gu, ' ')
      .trim()
    // joiners alone show nothing
    return kept.replace(/\u200C|\u200D/g, '').trim() ? kept : ''
  }
  const chars = [...line(message.body)]
  const text = chars.length > EXCERPT ? `${chars.slice(0, EXCERPT).join('')}…` : chars.join('')
  const buyer = [message.name, message.company].flatMap((part) => (part && line(part) ? [line(part)] : [])).join(', ')
  return [
    ...(buyer ? [copy.quoteBuyer.replace('{name}', () => buyer)] : []),
    ...(text
      ? [(message.total > 1 ? copy.quoteMessagesNewest.replace('{count}', String(message.total)) : copy.quoteMessage).replace('{text}', () => text)]
      : []),
    copy.quoteMessageLater,
  ]
}

/**
 * A refused or returned business verification carries the note the reviewer wrote for the merchant, which the event payload
 * does not. decision_reason is the reviewers' internal basis and is never read here. No note, or a case that has since moved
 * on, means a mail without a reason.
 */
async function withReason(db: Db, row: Due): Promise<Due> {
  if (row.event_type !== 'kyb.decided' || row.payload.result === 'APPROVED' || !row.payload.case_id) return row
  const found = await db.asSystem(CTX, (tx) =>
    tx.query<{ reason: string | null; appeal_used: boolean }>(
      "SELECT merchant_request ->> 'note' AS reason, appeal_used FROM kyb_case WHERE tenant_id = $1 AND id = $2 AND status = $3",
      [row.tenant_id, row.payload.case_id, row.payload.result],
    ),
  )
  return { ...row, payload: { ...row.payload, reason: found.rows[0]?.reason ?? '', appealUsed: found.rows[0]?.appeal_used === true } }
}

/** The bell's words for a decided refund request, with the approved amount or the note staff wrote for the merchant */
async function refundNotice(db: Db, row: Due): Promise<{ title: string; body: string } | null> {
  if (row.event_type !== 'refund_request.decided' || !row.payload.request_id) return null
  const found = await db.asSystem(CTX, (tx) =>
    tx.query<{ currency: string; approved: string | null; fee: string | null; payout: string | null; note: string | null }>(
      'SELECT currency, approved_micros::text AS approved, fee_minor::text AS fee, payout_minor::text AS payout, decision_note AS note FROM refund_request WHERE tenant_id = $1 AND id = $2',
      [row.tenant_id, row.payload.request_id],
    ),
  )
  const request = found.rows[0]
  if (!request) return null
  const copy = row.locale.startsWith('zh') ? zh : en
  return refundDecisionText(copy, {
    result: row.payload.result ?? '',
    currency: request.currency,
    approvedMicros: request.approved,
    feeMinor: request.fee,
    payoutMinor: request.payout,
    note: request.note,
  })
}

/** What a verification decision means for the merchant now: where to appeal, or that the site must be published again. */
function nextStep(mail: Due): string | undefined {
  if (mail.event_type !== 'kyb.decided') return undefined
  const copy = mail.locale.startsWith('zh') ? zh : en
  const { result, appealUsed } = mail.payload
  // one appeal per review round: once used, only the ticket is left
  return (copy.kybNext as Record<string, string>)[result === 'REJECTED' && appealUsed ? 'REJECTED_FINAL' : (result ?? '')]
}

/** A subject names no page addresses. */
function shortTitle(mail: Due): string | null {
  if (mail.payload.kind !== 'certificate_expired') return null
  const copy = mail.locale.startsWith('zh') ? zh : en
  return copy.certificateExpiredSubject.replace('{name}', () => (mail.payload as { name?: string }).name ?? '')
}

const isFailedRefund = (mail: Due) => mail.event_type === 'refund_request.decided' && mail.payload.result === 'FAILED'

function title(mail: Due): string {
  if (mail.event_type === 'inquiry.received') return inquiryAlertTitle(mail.locale, mail.payload)
  const copy = mail.locale.startsWith('zh') ? zh : en
  if (mail.payload.kind === 'unread') return copy.unreadInquiry
  if (mail.payload.kind === 'budget_warning') return copy.budgetWarning
  if (mail.payload.kind === 'certificate_expired') {
    const { name = '', pages = [], more = 0, checked = true } = mail.payload as { name?: string; pages?: string[]; more?: number; checked?: boolean }
    return certificateExpiredText(copy, { name, pages, more, checked })
  }
  if (mail.payload.kind === 'certificate_check') {
    const { name = '', result, reason = null } = mail.payload
    return certificateCheckText(copy, { name, passed: result === 'PASSED', reason })
  }
  if (mail.event_type === 'kyb.decided' || mail.event_type === 'ticket.closed') {
    const outcomes = (mail.event_type === 'kyb.decided' ? copy.kybOutcome : copy.ticketOutcome) as Record<string, string>
    const outcome = outcomes[mail.payload.result ?? mail.payload.status ?? '']
    // the note is free text: one line, so that it can be a subject
    const reason = (mail.payload.reason ?? '').replace(/\s+/g, ' ').trim()
    if (outcome) return reason ? outcome.replace('{reason}', () => reason) : outcome.replace(/(: |：)\{reason\}/, '')
  }
  if (isFailedRefund(mail)) return copy.refundFailed.title
  if (mail.payload.kind === 'handover') return copy.handoverAssigned.replace('{count}', String(mail.payload.count))
  const { currency, amountMicros, balanceMicros } = mail.payload
  if (mail.event_type === 'wallet.topped_up' && currency && amountMicros && balanceMicros) {
    return topupCreditedText(copy, { currency, amountMicros, balanceMicros, sandbox: mail.payload.sandbox === true })
  }
  if (mail.event_type === 'wallet.low_balance' && currency && mail.payload.available_micros !== undefined) {
    return lowBalanceText(copy, { currency, availableMicros: String(mail.payload.available_micros) })
  }
  if (mail.payload.kind === 'scheduled_publish') {
    const why = copy.publishFailed as Record<string, string>
    return why[mail.payload.reason ?? 'unknown'] ?? (why.unknown as string)
  }
  return (copy.events as Record<string, string>)[mail.event_type] ?? copy.fallbackEventTitle
}

// The budget warning line the merchant saved (below 100 percent, which a6_scan reports itself): one in-app notice per
// member who manages the wallet and per month, while the warning and the inbox switch are on. Spend is counted as the
// budget page counts it.
const BUDGET_WARNING_SQL = `
  SELECT a6_emit(b.tenant_id, 'budget.reached', 'budget.warning:TOTAL:' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'),
                 jsonb_build_object('scope', b.scope, 'kind', 'budget_warning'), ARRAY['wallet.manage'])
    FROM budget b
   CROSS JOIN LATERAL (
     SELECT coalesce(-sum(l.amount_micros), 0) AS spent FROM wallet_ledger l
      WHERE l.tenant_id = b.tenant_id AND l.kind = 'USAGE'
        AND l.created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
        AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id)
   ) s
   WHERE b.scope = 'TOTAL' AND b.period = 'MONTHLY' AND b.limit_micros > 0 AND b.warning_80_enabled AND b.zero_balance_inbox_enabled
     AND s.spent * 100 >= b.limit_micros::numeric * b.warning_ratio_pct AND s.spent < b.limit_micros`

export async function sweepNotifications(db: Db): Promise<{ sent: number; failed: number; mail: boolean }> {
  await db.asSystem(CTX, (tx) => tx.query('SELECT a6_scan()'))
  await announceExpiredCertificates(db)
  await db.asSystem(CTX, (tx) => tx.query(BUDGET_WARNING_SQL))
  await db.asSystem(CTX, (tx) => tx.query('SELECT h2_scan_quote_approvals()'))
  return sendDueNotificationMails(db)
}

/** What a buyer did and the merchant is waiting for: the per-minute job sends these, not only the hourly one. */
export const PROMPT_EVENTS: readonly string[] = ['quote.accepted', 'quote.buyer_message', 'payment.slip_uploaded']

/** A colleague is blocked until the other one reads it: a quote to approve, and the decision. */
const APPROVAL_EVENTS = ['quote.approval_requested', 'quote.approval_approved', 'quote.approval_rejected']

/**
 * Everything the per-minute job sends. A security alert is in it and waits for neither quiet hours nor the daily digest:
 * news of a foreign sign-in is worthless hours later. The person's e-mail switch still decides whether it is sent.
 */
export const MINUTE_EVENTS: readonly string[] = [...PROMPT_EVENTS, ...APPROVAL_EVENTS, 'security.alert', 'kyb.decided']

// Some security alerts are written in-app only (new device, account recovery, payout account); give them their mail now
// rather than at the next hourly a6_scan. a6_queue_mail honours the e-mail switch and never queues one twice.
const QUEUE_ALERTS_SQL = `
  SELECT a6_queue_mail(n.id) FROM notification n
   WHERE n.event_type = 'security.alert' AND n.created_at > greatest(now() - interval '2 days', a6_activated_at())
     AND NOT EXISTS (SELECT 1 FROM notification_delivery d WHERE d.tenant_id = n.tenant_id AND d.notification_id = n.id AND d.channel = 'EMAIL')`

// A new-device notice carries the switch as it stood at the sign-in, so whoever signed in cannot turn the mail off first.
const QUEUE_NEW_DEVICE_SQL = `
  INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, digest, not_before)
  SELECT n.tenant_id, n.id, 'EMAIL', n.id || ':EMAIL', false, now()
    FROM notification n JOIN user_account u ON u.id = n.user_id AND u.email IS NOT NULL
   WHERE n.event_type = 'security.alert' AND n.payload ->> 'kind' = 'new_device' AND n.payload ->> 'mail' = 'true'
     AND n.created_at > greatest(now() - interval '2 days', a6_activated_at())
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`

// A temporary failure releases the row for a later try; the same idempotency key keeps the provider from sending twice.
const MAX_ATTEMPTS = 4
const RETRY_MINUTES = [2, 10, 60]
const isTemporary = (failure: string) => /^provider_unreachable|^provider_rejected:(408|409|425|429|5\d\d)\b/.test(failure)

// $1: only these event types. A claim older than the jobs' 600 s limit was left by a killed job and is taken over, within
// the day the provider remembers its key. A row the merchant already resent by hand is left alone.
const DUE_FROM = 'notification n, user_account u'
const DUE_WHERE = `
       d.channel = 'EMAIL' AND d.status = 'QUEUED' AND d.provider_message_id IS NULL
   AND (d.provider IS NULL OR (d.provider = 'resend_sweep' AND d.updated_at < now() - interval '10 minutes'
                               AND d.updated_at > now() - interval '23 hours'))
   AND (d.not_before <= now() OR (n.event_type = 'security.alert' AND d.attempts = 0)) AND d.not_before > now() - interval '2 days'
   AND n.tenant_id = d.tenant_id AND n.id = d.notification_id AND u.id = n.user_id
   AND n.created_at > a6_activated_at()
   AND ($1::text[] IS NULL OR (n.event_type = ANY($1::text[]) AND (NOT d.digest OR n.event_type = 'security.alert')))
   AND NOT EXISTS (SELECT 1 FROM notification_delivery f WHERE f.tenant_id = d.tenant_id AND f.fallback_of_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = n.tenant_id AND s.email = lower(u.email)
                     -- anyone who answers inquiries can add an address by hand: that must not silence a security alert
                     AND (s.reason <> 'MANUAL' OR n.event_type <> 'security.alert'))
   AND EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = n.tenant_id AND m.user_id = n.user_id AND m.status = 'ACTIVE')`
// A5-14: a wallet whose low-balance line the merchant never chose starts at a fifth of its first real top-up (shown in the
// budget settings, where it can be changed or set to 0). Chosen = the settings save left a 'wallet.low_balance_set' audit
// row; a 0 without one is the column default. Audit rows may be purged after 24 months (R-054), so an older wallet's 0 is
// left alone. Sandbox test money is not a top-up.
const LINE_UNCHOSEN = `w.low_balance_threshold_micros = 0 AND w.created_at > now() - interval '24 months'
  AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.tenant_id = w.tenant_id AND a.action = 'wallet.low_balance_set')
  AND EXISTS (SELECT 1 FROM topup t WHERE t.tenant_id = w.tenant_id AND t.status = 'CREDITED'
                 AND coalesce(t.provider, '') NOT IN ('sandbox', 'airwallex_sandbox'))`

// The ledger trigger only speaks when a charge crosses the line, so a balance already under the new line is told here,
// with the same event and the same "really spendable" figure as that trigger
const SET_DEFAULT_LINE_SQL = `
  WITH changed AS (
    UPDATE wallet w SET low_balance_threshold_micros = (
             SELECT t.credited_micros / 5 / a5_micros_per_minor(t.currency) * a5_micros_per_minor(t.currency)
               FROM topup t
              WHERE t.tenant_id = w.tenant_id AND t.status = 'CREDITED' AND coalesce(t.provider, '') NOT IN ('sandbox', 'airwallex_sandbox')
              ORDER BY t.credited_at, t.id LIMIT 1)
     WHERE w.tenant_id = ANY($1::uuid[]) AND ${LINE_UNCHOSEN}
    RETURNING w.tenant_id, w.currency, w.low_balance_threshold_micros AS line)
  SELECT a6_emit(c.tenant_id, 'wallet.low_balance', 'wallet.low:default:' || c.tenant_id, jsonb_build_object('currency', c.currency,
           'available_micros', greatest(g.balance_micros - g.held_micros - greatest(coalesce((SELECT sum(l.amount_micros) FROM wallet_ledger l
              WHERE l.tenant_id = c.tenant_id
                AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id)
                AND (EXISTS (SELECT 1 FROM topup t WHERE t.tenant_id = l.tenant_id AND t.id = l.topup_id AND t.provider IN ('sandbox', 'airwallex_sandbox'))
                  OR EXISTS (SELECT 1 FROM usage_charge u WHERE u.tenant_id = l.tenant_id AND u.id = l.usage_charge_id AND u.task_key = 'sandbox.test_charge'))), 0), 0), 0)),
           ARRAY['wallet.manage'])
    FROM changed c JOIN balance_gate g ON g.tenant_id = c.tenant_id
   WHERE g.balance_micros > 0 AND g.balance_micros <= c.line`

async function setDefaultLowBalanceLines(db: Db): Promise<void> {
  await db.asSystem(CTX, async (tx) => {
    // Lock first, decide in a later statement: a settings save running right now commits before the lock is granted and
    // its audit row is then visible, so the merchant's 0 wins
    const open = await tx.query<{ tenant_id: string }>(`SELECT w.tenant_id FROM wallet w WHERE ${LINE_UNCHOSEN} ORDER BY w.tenant_id FOR UPDATE OF w`)
    if (open.rows.length) await tx.query(SET_DEFAULT_LINE_SQL, [open.rows.map((r) => r.tenant_id)])
  })
}

/**
 * Sends the e-mails that are due. With `events` only those event types and no digest mail (a digest is one mail over
 * every type). Each mail is claimed just before it is sent, so overlapping jobs never mail it twice.
 */
export async function sendDueNotificationMails(db: Db, events: readonly string[] | null = null): Promise<{ sent: number; failed: number; mail: boolean }> {
  // the page promises the verification result: raise it within the minute, mail service or not (the hourly sweep's a6_scan does too)
  if (events?.includes('kyb.decided')) await db.asSystem(CTX, (tx) => tx.query('SELECT a6_announce_kyb()'))
  // within the minute, whichever way the top-up was credited, and with or without a mail service
  await setDefaultLowBalanceLines(db).catch((error) =>
    // the code only: a database message can quote row values
    console.error('default low-balance line failed', (error as { code?: string }).code ?? 'unknown'),
  )
  const config = resendConfig()
  if (!config) return { sent: 0, failed: 0, mail: false }
  if (!events || events.includes('security.alert')) {
    await db.asSystem(CTX, (tx) => tx.query(QUEUE_NEW_DEVICE_SQL))
    await db.asSystem(CTX, (tx) => tx.query(QUEUE_ALERTS_SQL))
  }

  const waiting = await db.asSystem(CTX, async (tx) => {
    const res = await tx.query<{ id: string; tenant_id: string; user_id: string; digest: boolean; attempts: number }>(
      `SELECT d.id, d.tenant_id, n.user_id, d.digest AND n.event_type <> 'security.alert' AS digest, d.attempts FROM notification_delivery d, ${DUE_FROM} WHERE ${DUE_WHERE} ORDER BY d.id`,
      [events],
    )
    return res.rows
  })

  // one mail per digest member and workspace, one mail per other delivery; retried digest rows stay together
  const mails = new Map<string, string[]>()
  for (const row of waiting) {
    const key = row.digest ? `digest:${row.tenant_id}:${row.user_id}:${row.attempts}` : row.id
    mails.set(key, [...(mails.get(key) ?? []), row.id])
  }
  const total = { sent: 0, failed: 0, mail: true }
  for (const ids of mails.values()) {
    const rows = await db.asSystem(CTX, async (tx) => {
      const res = await tx.query<Due & Record<string, unknown>>(
        `UPDATE notification_delivery d SET provider = 'resend_sweep', attempts = d.attempts + 1
           FROM ${DUE_FROM}
          WHERE ${DUE_WHERE} AND d.id = ANY($2::uuid[])
         RETURNING d.id, d.tenant_id, n.user_id, d.digest AND n.event_type <> 'security.alert' AS digest, d.attempts, u.email, u.preferred_locale AS locale, n.event_type, n.payload, n.created_at,
                   (SELECT time_zone FROM tenant t WHERE t.id = d.tenant_id) AS time_zone`,
        [events, ids],
      )
      return res.rows.sort((a, b) => (a.id < b.id ? -1 : 1))
    })
    // another job took it in the meantime
    if (!rows.length) continue
    const first = rows[0] as Due
    const zhCN = first.locale.startsWith('zh')
    const origin = configuredAdminOrigin()
    const items = await Promise.all(
      rows.map(async (row) => {
        const security = securityNotice(row)
        if (security) return { name: security.subject, subject: security.subject, line: security.line }
        // a lookup that fails must not hold back a mail already claimed
        const record = await recordOf(db, row).catch(() => null)
        const refund = await refundNotice(db, row).catch(() => null)
        const decided = await withReason(db, row).catch(() => row)
        const written = await buyerMessage(db, row).catch(() => [])
        const subject = refund?.title ?? title(decided)
        const name = record?.number ? `${subject} · ${record.number}` : subject
        // a refused transfer carries the note staff wrote for the merchant; their internal reason is never in the payload
        const note = isFailedRefund(row) ? (zhCN ? zh : en).refundFailed.body : row.event_type === 'wallet.topup_refused' ? row.payload.note : refund?.body
        const link = record && origin ? `${origin}${record.path}` : undefined
        return { name, subject: shortTitle(row) ?? name, line: [name, ...written, note, nextStep(decided), link].filter(Boolean).join('\n') }
      }),
    )
    const subject = first.digest ? (zhCN ? `今日通知摘要（${rows.length} 条）` : `Daily summary: ${rows.length} notifications`) : (items[0]?.subject as string)
    const lines = items.map((item) => item.line).join('\n')
    const result = await sendResendMail(config.apiKey, {
      from: config.from,
      to: first.email,
      subject,
      text: `${lines}\n\n${zhCN ? '请登录商户后台，在通知中心查看。' : 'Sign in to your dashboard and open Notifications.'}`,
      idempotencyKey: first.id,
    })
    const ok = 'messageId' in result
    const retry = !ok && isTemporary(result.failure) && first.attempts < MAX_ATTEMPTS
    const delay = retry ? (RETRY_MINUTES[first.attempts - 1] ?? 60) : 0
    await db.asSystem(CTX, async (tx) => {
      for (const [index, row] of rows.entries()) {
        await tx.query(
          `UPDATE notification_delivery SET status = $3, provider_message_id = $4, error_code = $5, error = $6,
                  provider = CASE WHEN $3 = 'QUEUED' THEN NULL ELSE 'resend' END,
                  not_before = CASE WHEN $3 = 'QUEUED' THEN now() + make_interval(mins => $7::int) ELSE not_before END
            WHERE tenant_id = $1 AND id = $2`,
          [
            row.tenant_id,
            row.id,
            ok ? 'SENT' : retry ? 'QUEUED' : 'FAILED',
            // the provider's id is unique per message, so a digest keeps it on its first row
            ok && index === 0 ? result.messageId : null,
            ok ? null : retry ? 'send_retry' : 'send_failed',
            ok ? null : result.failure.slice(0, 500),
            delay,
          ],
        )
      }
    })
    if (ok) total.sent += 1
    else total.failed += 1
  }
  return total
}
