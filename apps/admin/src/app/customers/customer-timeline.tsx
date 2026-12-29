'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { formatMinorAmount } from '@/app/finance/disputes/dispute-bankslip-model'
import { ReaderTime } from '@/components/local-time'
import type { TimelineEvent } from '@/server/customer-timeline'

const COPY = {
  en: {
    kinds: {
      inquiry: 'Inquiry received',
      inquiryLost: 'Inquiry marked lost',
      replySent: 'Reply sent',
      replyQueued: 'Reply waiting to be sent',
      replyFailed: 'Reply not delivered',
      replyReceived: 'Reply received',
      quoteSent: 'Quote sent',
      quoteViewed: 'Quote first viewed',
      quoteAccepted: 'Quote accepted',
      quoteMessage: 'Buyer message on a quote',
      quoteWithdrawn: 'Quote withdrawn',
      quoteExpired: 'Quote expired',
      paymentReceived: 'Payment received',
      paymentReturned: 'Money returned',
    },
    test: { paymentReceived: 'Test payment received', paymentReturned: 'Test money returned' },
    loading: 'Loading the timeline…',
    failed: 'The timeline could not be loaded. Close this customer and open it again.',
    more: 'Showing the 50 newest entries.',
  },
  'zh-CN': {
    kinds: {
      inquiry: '收到询盘',
      inquiryLost: '询盘标记为流失',
      replySent: '已发送回复',
      replyQueued: '回复待发送',
      replyFailed: '回复未送达',
      replyReceived: '收到买家回复',
      quoteSent: '已发送报价',
      quoteViewed: '报价首次被查看',
      quoteAccepted: '报价已接受',
      quoteMessage: '买家在报价上的留言',
      quoteWithdrawn: '报价已撤回',
      quoteExpired: '报价已过期',
      paymentReceived: '收到付款',
      paymentReturned: '已退回款项',
    },
    test: { paymentReceived: '收到测试付款', paymentReturned: '测试款项已退回' },
    loading: '正在读取往来记录…',
    failed: '往来记录读取失败，请关闭后重新打开这个客户。',
    more: '仅显示最近 50 条。',
  },
} as const

/** The stored history of one customer; `empty` is what the drawer says when there is none. */
export function CustomerTimeline({ contactId, locale, empty }: { readonly contactId: string; readonly locale: string; readonly empty: string }) {
  const lang: EnabledAdminLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = COPY[lang]
  const [data, setData] = useState<{ readonly events: readonly TimelineEvent[]; readonly more: boolean } | 'loading' | 'failed'>('loading')

  useEffect(() => {
    const controller = new AbortController()
    setData('loading')
    fetch(`/api/customers/${encodeURIComponent(contactId)}/timeline`, { cache: 'no-store', signal: controller.signal })
      .then(async (res) => {
        const body = res.ok ? ((await res.json()) as { events?: unknown; more?: unknown }) : null
        setData(body && Array.isArray(body.events) ? { events: body.events as TimelineEvent[], more: body.more === true } : 'failed')
      })
      .catch(() => {
        if (!controller.signal.aborted) setData('failed')
      })
    return () => controller.abort()
  }, [contactId])

  if (data === 'loading' || data === 'failed') {
    return (
      <p role="status" className="type-body text-ink-muted">
        {copy[data]}
      </p>
    )
  }
  if (data.events.length === 0) return <p className="type-body text-ink-muted">{empty}</p>
  return (
    <>
      <ol data-customer-timeline="" className="space-y-2">
        {data.events.map((event) => (
          <li
            key={`${event.kind}-${event.at}-${event.reference ?? ''}-${event.href ?? ''}`}
            data-timeline-kind={event.kind}
            className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-2 text-sm last:border-b-0"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-medium text-ink">
                {event.test ? copy.test[event.kind as 'paymentReceived' | 'paymentReturned'] : copy.kinds[event.kind]}
              </span>
              {event.reference && event.href ? (
                <Link href={event.href} prefetch={false} className="ml-2 text-brand underline underline-offset-4">
                  {event.reference}
                </Link>
              ) : null}
              {event.amountMinor && event.currency ? (
                <span className="ml-2 tabular-nums text-ink">{formatMinorAmount(event.amountMinor, event.currency, lang)}</span>
              ) : null}
              {event.text ? <span className="block whitespace-pre-line text-ink">{event.text}</span> : null}
            </span>
            <time dateTime={event.at} className="text-xs tabular-nums text-ink-muted">
              <ReaderTime value={`${event.at.slice(0, 16).replace('T', ' ')} UTC`} />
            </time>
          </li>
        ))}
      </ol>
      {data.more ? <p className="type-caption text-ink-muted">{copy.more}</p> : null}
    </>
  )
}
