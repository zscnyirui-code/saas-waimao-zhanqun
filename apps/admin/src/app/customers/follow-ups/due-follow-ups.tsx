'use client'

import { isoDateSchema } from '@platform/core/fact'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { ListItem } from '@/components/ui/data-row'
import type zhCN from './zh-CN.json'

// 跟进日是日历日期，和 #577 一样不取本机今天，也不转换时区。
const calendarDay = isoDateSchema.refine((day) => !day.startsWith('0000'))
const entry = z.strictObject({ id: z.guid(), expectedNextFollowUpOn: calendarDay })
const batch = z.strictObject({ items: z.array(entry).max(50) })
type Entries = z.infer<typeof entry>[]
type Result = Entries | 'idle' | 'loading' | 'invalid' | 'login' | 'forbidden' | 'failed'

function validList(items: Entries, throughOn: string) {
  const seen = new Set<string>()
  let previousDay = ''
  let previousId = ''
  for (const item of items) {
    const day = item.expectedNextFollowUpOn
    const id = item.id.toLowerCase()
    if (day > throughOn || day < previousDay || (day === previousDay && id <= previousId) || seen.has(id)) return false
    seen.add(id)
    previousDay = day
    previousId = id
  }
  return true
}

async function read(throughOn: string, signal: AbortSignal): Promise<Result> {
  const response = await fetch(`/api/crm/deals/due-followups?throughOn=${throughOn}`, {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status === 400) return 'invalid'
  if (response.status !== 200) return 'failed'
  const { items } = batch.parse(await response.json())
  return validList(items, throughOn) ? items : 'failed'
}

export function DueFollowUps({ t, labels }: { t: typeof zhCN; labels?: Readonly<Record<string, string>> }) {
  const [day, setDay] = useState('')
  const [result, setResult] = useState<Result>('idle')
  const pending = useRef<AbortController | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const action = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const loading = result === 'loading'
  const denied = result === 'login' || result === 'forbidden'

  useEffect(() => () => pending.current?.abort(), [])

  function change(value: string) {
    pending.current?.abort()
    pending.current = null
    setDay(value)
    setResult('idle')
  }

  async function search() {
    if (pending.current || denied) return
    const cutoff = calendarDay.safeParse(day)
    if (!cutoff.success) {
      setResult('invalid')
      field.current?.focus()
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setResult('loading')
    const timeout = window.setTimeout(() => {
      controller.abort()
      pending.current = null
      setResult('failed')
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    try {
      const next = await read(cutoff.data, signal)
      if (signal.aborted) return
      if (next === 'login' || next === 'forbidden') {
        setDay('')
        if (action.current === document.activeElement || field.current === document.activeElement) feedback.current?.focus()
      }
      setResult(next)
    } catch {
      if (!signal.aborted) setResult('failed')
    } finally {
      window.clearTimeout(timeout)
      if (pending.current === controller) pending.current = null
    }
  }

  return (
    <section
      aria-label={t.title}
      className="space-y-4 text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <p id="follow-up-scope" className="text-ink-muted">
        {t.scope}
      </p>
      {!denied && (
        <form
          aria-label={t.title}
          noValidate
          className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
          onSubmit={(event) => {
            event.preventDefault()
            void search()
          }}
        >
          <div className="min-w-0">
            <label htmlFor="through-on" className="mb-1 block font-medium text-ink">
              {t.day}
            </label>
            <input
              id="through-on"
              ref={field}
              type="date"
              required
              min="0001-01-01"
              max="9999-12-31"
              autoComplete="off"
              value={day}
              onChange={(event) => change(event.currentTarget.value)}
              aria-invalid={result === 'invalid'}
              aria-describedby={result === 'invalid' ? 'follow-up-error' : 'follow-up-scope'}
              className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-ink"
            />
          </div>
          <Button ref={action} type="submit" className="min-h-11" aria-disabled={loading || undefined}>
            {result === 'failed' ? t.retry : t.search}
          </Button>
        </form>
      )}
      <div ref={feedback} tabIndex={-1}>
        <div role="status" className="text-ink-muted">
          {loading && t.loading}
          {Array.isArray(result) && (result.length ? t.loaded : t.empty)}
        </div>
        {typeof result === 'string' && result !== 'idle' && !loading && (
          <p id="follow-up-error" role="alert">
            {t[result]}
          </p>
        )}
      </div>
      {result === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {Array.isArray(result) && result.length > 0 && (
        <ul aria-label={t.loaded} className="divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface">
          {result.map(({ id, expectedNextFollowUpOn }) => (
            <li key={id}>
              <ListItem
                title={
                  <time dateTime={expectedNextFollowUpOn} className="tabular-nums">
                    {expectedNextFollowUpOn}
                  </time>
                }
                description={
                  <>
                    {labels?.[id] && <span className="block text-ink [overflow-wrap:anywhere]">{labels[id]}</span>}
                    {t.dealId}{' '}
                    <bdi translate="no" className="[overflow-wrap:anywhere]">
                      {id}
                    </bdi>
                  </>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
