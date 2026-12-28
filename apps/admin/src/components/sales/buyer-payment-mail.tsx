'use client'

// Whether the buyer got the mail for a payment request, and the button that sends it (again). Nothing is fetched on
// mount: the detail page reads the state on the server, the drawer asks when the merchant presses the button.
import { useState } from 'react'
import { Button } from '@/components/ui/button'

const COPY = {
  en: {
    title: 'E-mail to the buyer',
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
    request_expired: 'No mail can be sent: the due date of this request has passed.',
    quote_not_open: 'No mail can be sent: the quote has expired or was withdrawn, so the buyer could not open it.',
    link_withdrawn:
      'No mail can be sent: the quote was withdrawn and its buyer link no longer opens. To ask for payment again, cancel this request, then make a new version of the quote or copy it, send that, and create a new payment request.',
    daily_limit:
      'The limit is reached: in the last 24 hours, 3 mails for this request were sent, may have been sent or are waiting. You can send a new one later.',
  },
  'zh-CN': {
    title: '发给买家的邮件',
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
    request_expired: '无法发送：这笔收款请求的付款期限已过。',
    quote_not_open: '无法发送：报价单已过期或已撤回，买家打不开。',
    link_withdrawn: '无法发送：报价单已撤回，买家链接打不开了。如需继续收款，请先取消这笔收款请求，再为报价单出新版本或复制一份并发送，然后新建收款请求。',
    daily_limit: '已达上限：24 小时内这笔收款请求已有 3 封邮件已发出、可能已发出或在等待发送。请稍后再发新邮件。',
  },
}

type Block = 'not_pending' | 'request_expired' | 'quote_not_open' | 'link_withdrawn' | 'suppressed' | 'daily_limit'
type State = keyof Omit<(typeof COPY)['en'], 'title' | 'check' | 'send' | 'again' | 'sending' | 'error' | Exclude<Block, 'suppressed'>>
interface Mail {
  readonly buyerMail: State
  readonly canSend: boolean
  readonly blocked?: Block
}

export function BuyerPaymentMail({ locale, requestId, initial }: { readonly locale: string; readonly requestId: string; readonly initial?: Mail | undefined }) {
  const text = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const [mail, setMail] = useState<Mail | null>(initial ?? null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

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
      {/* a suppressed address is already what the line above says */}
      {mail?.blocked && mail.blocked !== 'suppressed' ? <p className="type-caption text-ink-muted">{text[mail.blocked]}</p> : null}
      {failed ? (
        <p role="alert" className="type-caption text-danger">
          {text.error}
        </p>
      ) : null}
    </div>
  )
}
