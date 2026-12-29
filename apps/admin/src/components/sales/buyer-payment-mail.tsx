'use client'

// Whether the buyer got the mail for a payment request, and the button that sends it (again). Nothing is fetched on
// mount: the detail page reads the state on the server, the drawer asks when the merchant presses the button.
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'

const COPY = {
  en: {
    title: 'E-mail to the buyer',
    link_replaced: 'Sent, but the buyer link has changed since: the link in that mail no longer opens.',
    block_paused: 'No mail can be sent now: e-mail sending is paused for your workspace.',
    block_no_email: 'No mail can be sent now: the quote has no buyer e-mail address.',
    block_suppressed: 'No further mail can be sent: the buyer is on your do-not-send list.',
    sent: 'Sent to the buyer.',
    queued: 'Waiting, not sent: mail is not configured or the provider has not answered. Nothing sends it automatically.',
    unconfirmed: 'The mail provider did not confirm it, so it may not have arrived.',
    failed: 'Not delivered.',
    suppressed: 'Not sent: the buyer is on your do-not-send list.',
    no_email: 'Not sent: the quote has no buyer e-mail address.',
    paused: 'Not sent: e-mail sending is paused for your workspace.',
    none: 'No e-mail has been sent for this request.',
    check: 'Check e-mail status',
    send: 'Send e-mail',
    again: 'Send again',
    sending: 'Sending…',
    error: 'That did not work. Reload and try again.',
    not_pending: 'No mail can be sent: this request is no longer waiting for payment.',
    request_expired:
      'The due date of this request has passed, so this mail cannot be sent again. For a bank transfer, use Remind; for a payment link or card, use Edit to set a new due date.',
    quote_not_open: 'No mail can be sent: the quote has expired or was withdrawn, so the buyer could not open it.',
    link_withdrawn:
      'No mail can be sent: the quote was withdrawn and its buyer link no longer opens. To ask for payment again, cancel this request, then make a new version of the quote or copy it, send that, and create a new payment request.',
    daily_limit:
      'The limit is reached: in the last 24 hours, 3 mails for this request were sent, may have been sent or are waiting. You can send a new one later.',
  },
  'zh-CN': {
    title: '发给买家的邮件',
    link_replaced: '已发出，但之后买家链接换过了：那封邮件里的链接已打不开。',
    block_paused: '现在无法发送：您的工作区代发邮件已暂停。',
    block_no_email: '现在无法发送：这份报价没有买家邮箱。',
    block_suppressed: '不能再发送：买家在您的不再发送名单里。',
    sent: '已发给买家。',
    queued: '等待中，尚未发出：邮件服务未配置，或发信方还没有答复。系统不会自动发送。',
    unconfirmed: '发信方没有确认收到，这封邮件可能没有送达。',
    failed: '没有送达。',
    suppressed: '未发送：买家在您的不再发送名单里。',
    no_email: '未发送：这份报价没有买家邮箱。',
    paused: '未发送：您的工作区代发邮件已暂停。',
    none: '这笔收款请求还没有发过邮件。',
    check: '查看发送状态',
    send: '发送邮件',
    again: '再次发送',
    sending: '发送中…',
    error: '操作没有成功，请刷新后重试。',
    not_pending: '无法发送：这笔收款请求已不在待付款状态。',
    request_expired: '付款期限已过，这封收款请求邮件不能再发。银行转账请用“提醒”催付；付款链接或在线支付请用“编辑”设置新的到期时间。',
    quote_not_open: '无法发送：报价单已过期或已撤回，买家打不开。',
    link_withdrawn: '无法发送：报价单已撤回，买家链接打不开了。如需继续收款，请先取消这笔收款请求，再为报价单出新版本或复制一份并发送，然后新建收款请求。',
    daily_limit: '已达上限：24 小时内这笔收款请求已有 3 封邮件已发出、可能已发出或在等待发送。请稍后再发新邮件。',
  },
}

type Block = 'not_pending' | 'request_expired' | 'quote_not_open' | 'link_withdrawn' | 'suppressed' | 'daily_limit' | 'paused' | 'no_email'
type State = 'sent' | 'queued' | 'failed' | 'unconfirmed' | 'link_replaced' | 'suppressed' | 'no_email' | 'paused' | 'none'
interface Mail {
  readonly buyerMail: State
  readonly canSend: boolean
  readonly blocked?: Block
}

/** Sent by the request page after an action that changes what may be mailed */
export const PAYMENT_REQUEST_CHANGED = 'payment-request-changed'

const NOTICE: Record<'en' | 'zh-CN', Record<State, string>> = {
  en: {
    sent: 'The buyer has been e-mailed this request.',
    link_replaced: 'The buyer was e-mailed, but the link has changed since: open the request and send it again.',
    queued:
      'The buyer has not been e-mailed yet: mail is not configured or the provider has not answered. Nothing sends it automatically; open the request and press Send again.',
    unconfirmed: 'The e-mail to the buyer may not have arrived: open the request to check and send it again.',
    failed: 'The e-mail to the buyer was not delivered: open the request to send it again.',
    suppressed: 'The buyer was not e-mailed: the address is on your do-not-send list.',
    no_email: 'The buyer was not e-mailed: the quote has no buyer e-mail address. Open the request and share it yourself.',
    paused: 'The buyer was not e-mailed: sending is paused for your workspace. Open the request and share it yourself.',
    none: 'No e-mail went to the buyer. Open the request to check.',
  },
  'zh-CN': {
    sent: '已用邮件把这笔收款请求发给买家。',
    link_replaced: '邮件发过，但之后链接换过了：请打开收款单再次发送。',
    queued: '邮件还没有发给买家：邮件服务未配置，或发信方还没有答复。系统不会自动发送，请打开收款单点“再次发送”。',
    unconfirmed: '发给买家的邮件可能没有送达：请打开收款单查看并再次发送。',
    failed: '发给买家的邮件没有送达：请打开收款单再次发送。',
    suppressed: '没有给买家发邮件：该地址在您的不再发送名单里。',
    no_email: '没有给买家发邮件：这份报价没有买家邮箱。请打开收款单自行发给买家。',
    paused: '没有给买家发邮件：您的工作区代发邮件已暂停。请打开收款单自行发给买家。',
    none: '没有给买家发邮件，请打开收款单查看。',
  },
}

/** One line for the page that has just created or changed a request */
export function buyerMailNotice(locale: string, state: string): string {
  const notices = NOTICE[locale === 'en' ? 'en' : 'zh-CN']
  return notices[state as State] ?? notices.none
}

export function BuyerPaymentMail({ locale, requestId, initial }: { readonly locale: string; readonly requestId: string; readonly initial?: Mail | undefined }) {
  const text = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const [mail, setMail] = useState<Mail | null>(initial ?? null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const read = mail !== null

  // a panel that shows a state reads it again when the request changes, so it offers nothing that is no longer possible
  useEffect(() => {
    if (!read) return
    const refresh = () => {
      fetch(`/api/payment-requests/${encodeURIComponent(requestId)}/mail`, { cache: 'no-store' })
        .then((res) => (res.ok ? (res.json() as Promise<Mail>) : null))
        .then((next) => next && setMail(next))
        .catch(() => {})
    }
    window.addEventListener(PAYMENT_REQUEST_CHANGED, refresh)
    return () => window.removeEventListener(PAYMENT_REQUEST_CHANGED, refresh)
  }, [read, requestId])

  async function call(method: 'GET' | 'POST') {
    setBusy(true)
    setFailed(false)
    try {
      const res = await fetch(`/api/payment-requests/${encodeURIComponent(requestId)}/mail`, {
        method,
        cache: 'no-store',
        ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}),
      })
      const next = res.ok ? ((await res.json()) as Mail) : null
      if (next && next.buyerMail in text) setMail(next)
      else setFailed(true)
    } catch {
      setFailed(true)
    }
    setBusy(false)
  }

  // nothing is claimed about the mail until the server has said what happened to it
  return (
    <div data-buyer-mail={mail?.buyerMail ?? 'unread'} className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h3 className="type-body-strong text-ink">{text.title}</h3>
      <p role="status" className="type-caption text-ink-muted [overflow-wrap:anywhere]">
        {mail ? (busy ? text.sending : text[mail.buyerMail]) : ''}
      </p>
      {!mail ? (
        <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={busy} onClick={() => void call('GET')}>
          {text.check}
        </Button>
      ) : mail.canSend ? (
        <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={busy} onClick={() => void call('POST')}>
          {mail.buyerMail === 'none' ? text.send : text.again}
        </Button>
      ) : null}
      {/* a reason the line above already gives is not said twice */}
      {mail?.blocked && mail.blocked !== mail.buyerMail ? (
        <p className="type-caption text-ink-muted">
          {mail.blocked === 'suppressed' || mail.blocked === 'paused' || mail.blocked === 'no_email' ? text[`block_${mail.blocked}`] : text[mail.blocked]}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="type-caption text-danger">
          {text.error}
        </p>
      ) : null}
    </div>
  )
}
