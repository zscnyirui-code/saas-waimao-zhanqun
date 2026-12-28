'use client'

// Whether the buyer got the mail for a payment request, and the button that sends it (again). Nothing is fetched on
// mount: the detail page reads the state on the server, the drawer asks when the merchant presses the button.
import { useState } from 'react'
import { Button } from '@/components/ui/button'

const COPY = {
  en: {
    title: 'E-mail to the buyer',
    sent: 'Sent to the buyer.',
    queued: 'Queued, not sent yet: mail is not configured or the provider has not answered.',
    failed: 'Not delivered. You can send it again.',
    suppressed: 'Not sent: the buyer is on your do-not-send list.',
    no_email: 'Not sent: the quote has no buyer e-mail address.',
    paused: 'Not sent: e-mail sending is paused for your workspace.',
    none: 'No e-mail has been sent for this request.',
    check: 'Check e-mail status',
    send: 'Send e-mail',
    again: 'Send again',
    sending: 'Sending…',
    error: 'That did not work. Reload and try again.',
  },
  'zh-CN': {
    title: '发给买家的邮件',
    sent: '已发给买家。',
    queued: '排队中，尚未发出：邮件服务未配置，或发信方还没有答复。',
    failed: '没有送达，可以重新发送。',
    suppressed: '未发送：买家在您的不再发送名单里。',
    no_email: '未发送：这份报价没有买家邮箱。',
    paused: '未发送：您的工作区代发邮件已暂停。',
    none: '这笔收款请求还没有发过邮件。',
    check: '查看发送状态',
    send: '发送邮件',
    again: '再次发送',
    sending: '发送中…',
    error: '操作没有成功，请刷新后重试。',
  },
}

type State = keyof Omit<(typeof COPY)['en'], 'title' | 'check' | 'send' | 'again' | 'sending' | 'error'>
interface Mail {
  readonly buyerMail: State
  readonly canSend: boolean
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
      ) : mail.canSend && mail.buyerMail !== 'suppressed' ? (
        <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={busy} onClick={() => void call('POST')}>
          {mail.buyerMail === 'none' ? text.send : text.again}
        </Button>
      ) : null}
      {failed ? (
        <p role="alert" className="type-caption text-danger">
          {text.error}
        </p>
      ) : null}
    </div>
  )
}
