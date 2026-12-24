'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { FollowUpSnapshot } from '@/server/inquiry-follow-ups'
import en from './follow-up-messages.en.json'
import zhCN from './follow-up-messages.zh-CN.json'

const ENDPOINT = '/api/merchant/inquiry-follow-ups'

/** `data` is null when the list could not be read; the page reads it, so opening Inquiries sends no extra request. */
export function FollowUpPanel({ locale, data }: { locale: string; data: FollowUpSnapshot | null }) {
  const copy = locale === 'en' ? en : zhCN
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function act(taskId: string, action: 'dismiss' | 'draft') {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskId, action }) })
      if (!res.ok) return setError(copy.actionError)
      const { inquiryId } = (await res.json()) as { inquiryId: string }
      if (action === 'draft') router.push(`/inquiries/${inquiryId}`)
      else router.refresh()
    } catch {
      setError(copy.actionError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-labelledby="follow-up-heading"
      data-testid="follow-up-panel"
      className="mx-auto mb-4 w-full max-w-6xl space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4"
    >
      <h2 id="follow-up-heading" className="text-sm font-semibold text-ink">
        {copy.title}
        {data?.reminders.length ? ` (${data.reminders.length})` : ''}
      </h2>
      {data ? (
        <p
          data-testid="daily-send-state"
          className={`text-xs ${data.sending.sentToday >= data.sending.dailyLimit || data.sending.paused ? 'text-warn' : 'text-ink-muted'}`}
        >
          {copy.sentToday.replace('{sent}', String(data.sending.sentToday)).replace('{limit}', String(data.sending.dailyLimit))}
          {data.sending.paused ? ` ${copy.paused}` : data.sending.sentToday >= data.sending.dailyLimit ? ` ${copy.limitReached}` : ''}
        </p>
      ) : null}
      {error || !data ? (
        <p role="alert" className="text-sm text-danger">
          {error ?? copy.loadError}
        </p>
      ) : null}
      {data && data.reminders.length === 0 ? <p className="text-sm text-ink-muted">{copy.empty}</p> : null}
      <ul className="space-y-3">
        {data?.reminders.map((item) => (
          <li key={item.id} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="text-sm text-ink [overflow-wrap:anywhere]">
              <span className="font-medium">{item.buyer}</span>{' '}
              {copy.noNews.replace('{days}', String(item.stageDays)).replace('{date}', item.sentAt.slice(0, 10))}
            </p>
            <details>
              <summary className="min-h-11 cursor-pointer content-center text-xs text-ink-muted">{copy.draftSummary}</summary>
              <p className="whitespace-pre-wrap text-sm text-ink [overflow-wrap:anywhere]">{item.draft.body}</p>
            </details>
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11" disabled={busy} onClick={() => void act(item.id, 'draft')}>
                {copy.useDraft}
              </Button>
              <Button asChild variant="outline" className="min-h-11">
                <Link href={`/inquiries/${item.inquiryId}`}>{copy.open}</Link>
              </Button>
              <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void act(item.id, 'dismiss')}>
                {copy.dismiss}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
