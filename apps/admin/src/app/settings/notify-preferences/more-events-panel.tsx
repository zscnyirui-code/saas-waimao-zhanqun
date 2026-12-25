'use client'

// A6-04: the catalogue events that the matrix above does not list, each with the same two choices (e-mail, daily digest).
import { type FormEvent, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import en from '@/components/ui/notification-drawer-messages.en.json'
import zh from '@/components/ui/notification-drawer-messages.zh-CN.json'

const EVENTS = [
  'payment.succeeded',
  'post.failed',
  'content_plan.upcoming',
  'kyb.decided',
  'certificate.expiring',
  'domain.status_changed',
  'wallet.empty',
  'wallet.auto_topup_failed',
  'budget.reached',
] as const

const COPY = {
  'zh-CN': {
    title: '更多事件',
    hint: '站内消息总是保留；这里决定是否另发邮件，以及是否并入每日摘要（每天 08:00）。',
    email: '邮件',
    digest: '每日摘要',
    save: '保存这些事件',
    saved: '已保存。',
    failed: '没有保存，请重试。',
    loadFailed: '暂时读不到当前设置。',
  },
  en: {
    title: 'More events',
    hint: 'The in-app notification is always kept. Choose whether it is also e-mailed, and whether it waits for the daily digest (08:00).',
    email: 'E-mail',
    digest: 'Daily digest',
    save: 'Save these events',
    saved: 'Saved.',
    failed: 'Not saved. Please try again.',
    loadFailed: 'The current settings cannot be read right now.',
  },
}

interface Row {
  eventType: (typeof EVENTS)[number]
  email: boolean
  digest: boolean
  webPush: boolean
}

export function MoreEventsPanel({ locale }: { locale: 'en' | 'zh-CN' }) {
  const copy = COPY[locale]
  const labels: Record<string, string> = (locale === 'en' ? en : zh).events
  const [rows, setRows] = useState<Row[] | null>(null)
  const [status, setStatus] = useState<'loadFailed' | 'saving' | 'saved' | 'failed' | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/notifications/preferences', { cache: 'no-store', signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('unavailable')
        const { preferences } = (await res.json()) as { preferences: Record<string, { channels: string[] | null; digest: boolean | null }> }
        setRows(
          EVENTS.map((eventType) => {
            const channels = preferences[eventType]?.channels
            return {
              eventType,
              email: channels ? channels.includes('EMAIL') : true,
              digest: preferences[eventType]?.digest ?? false,
              webPush: channels?.includes('WEB_PUSH') ?? false,
            }
          }),
        )
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('loadFailed')
      })
    return () => controller.abort()
  }, [])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!rows) return
    setStatus('saving')
    const res = await fetch('/api/notifications/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        preferences: rows.map((row) => ({
          eventType: row.eventType,
          channels: [...(row.email ? ['EMAIL'] : []), ...(row.webPush ? ['WEB_PUSH'] : [])],
          digest: row.digest,
        })),
      }),
    }).catch(() => null)
    setStatus(res?.ok ? 'saved' : 'failed')
  }

  const toggle = (eventType: Row['eventType'], field: 'email' | 'digest') => {
    setStatus(null)
    setRows((current) => current?.map((row) => (row.eventType === eventType ? { ...row, [field]: !row[field] } : row)) ?? null)
  }

  return (
    <section aria-labelledby="more-events-heading" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 md:p-5">
      <h2 id="more-events-heading" className="type-h2 text-ink">
        {copy.title}
      </h2>
      <p className="text-xs leading-5 text-ink-muted">{copy.hint}</p>
      <form onSubmit={save} className="space-y-2">
        {rows?.map((row) => (
          <fieldset
            key={row.eventType}
            data-more-event={row.eventType}
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-1.5"
          >
            <legend className="sr-only">{labels[row.eventType]}</legend>
            <span aria-hidden="true" className="min-w-0 text-sm font-medium text-ink [overflow-wrap:anywhere]">
              {labels[row.eventType]}
            </span>
            <span className="flex flex-wrap gap-4">
              {(['email', 'digest'] as const).map((field) => (
                <label key={field} className="inline-flex min-h-11 items-center gap-2 text-xs text-ink">
                  <input type="checkbox" className="size-4" checked={row[field]} onChange={() => toggle(row.eventType, field)} />
                  {copy[field]}
                </label>
              ))}
            </span>
          </fieldset>
        ))}
        <Button type="submit" disabled={!rows || status === 'saving'} className="min-h-11">
          {copy.save}
        </Button>
        {status && status !== 'saving' ? (
          <p role={status === 'saved' ? 'status' : 'alert'} className={`text-sm ${status === 'saved' ? 'text-ok' : 'text-danger'}`}>
            {copy[status]}
          </p>
        ) : null}
      </form>
    </section>
  )
}
