'use client'

import { isoDateSchema } from '@platform/core/fact'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { ListItem } from '@/components/ui/data-row'
import type en from './en.json'
import type { DealDisplayDetail } from './workspace'

// 0550：日历日不转换时区，非负 bigint 金额和币种必须同时存在或都未设置。
const amountMinor = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,18})$/)
  .refine((value) => value.length < 19 || value <= '9223372036854775807')
const deal = z.strictObject({
  id: z.guid(),
  expectedNextFollowUpOn: isoDateSchema.refine((day) => !day.startsWith('0000')).nullable(),
  expected: z.strictObject({ amountMinor, currency: z.string().regex(/^[A-Z]{3}$/) }).nullable(),
})
const batch = z.strictObject({ items: z.array(deal).max(50), nextCursor: z.guid().nullable() })
type Result = z.infer<typeof batch> | 'idle' | 'loading' | 'invalid' | 'login' | 'forbidden' | 'failed'

async function read(after: string | null, signal: AbortSignal): Promise<Result> {
  const path = '/api/crm/deals/edit-baselines'
  const response = await fetch(after ? `${path}?after=${after}` : path, {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status === 400 && after) return 'invalid'
  if (response.status !== 200) return 'failed'
  const page = batch.parse(await response.json())
  // #490：UUID 升序，排他 after，仅服务端确有第 51 条才提供本页末项作为游标。
  let prior = after?.toLowerCase() ?? ''
  for (const row of page.items) {
    const id = row.id.toLowerCase()
    if (id <= prior) return 'failed'
    prior = id
  }
  if (page.nextCursor !== null && (page.items.length !== 50 || page.nextCursor !== page.items.at(-1)?.id)) return 'failed'
  return page
}

export function OpenDeals({
  t,
  labels,
  details,
}: {
  t: typeof en
  labels?: Readonly<Record<string, string>>
  details?: Readonly<Record<string, DealDisplayDetail>>
}) {
  const [result, setResult] = useState<Result>('idle')
  const pending = useRef<AbortController | null>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const action = useRef<HTMLButtonElement>(null)
  const page = typeof result === 'object' ? result : null
  const denied = result === 'login' || result === 'forbidden'

  useEffect(() => () => pending.current?.abort(), [])

  function load(after: string | null) {
    if (pending.current || denied) return
    const controller = new AbortController()
    pending.current = controller
    if (after) feedback.current?.focus()
    setResult('loading')

    function finish(next: Result) {
      if (controller.signal.aborted || controller !== pending.current) return
      pending.current = null
      window.clearTimeout(timeout)
      if ((next === 'login' || next === 'forbidden') && document.activeElement === action.current) feedback.current?.focus()
      setResult(next)
    }
    const timeout = window.setTimeout(() => {
      finish('failed')
      controller.abort()
    }, 30_000)
    controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    void read(after, controller.signal).then(finish, () => finish('failed'))
  }

  return (
    <section
      aria-label={t.title}
      className="space-y-4 text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <p className="text-ink-muted">{t.scope}</p>
      {!denied && (
        <Button ref={action} type="button" className="min-h-11" aria-disabled={result === 'loading' || undefined} onClick={() => load(null)}>
          {result === 'idle' ? t.view : t.refresh}
        </Button>
      )}
      <div ref={feedback} tabIndex={-1}>
        <div role="status" className="text-ink-muted">
          {result === 'loading' && t.loading}
          {page && (page.items.length ? t.loaded : t.empty)}
        </div>
        {typeof result === 'string' && result !== 'idle' && result !== 'loading' && <p role="alert">{t[result]}</p>}
      </div>
      {result === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {page && page.items.length > 0 && (
        <ul aria-label={t.title} className="divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface">
          {page.items.map(({ id, expectedNextFollowUpOn, expected }) => {
            const detail = details?.[id]
            const buyerSummary = detail ? [detail.buyerName, detail.companyName].filter(Boolean).join(' · ') : ''
            return (
              <li key={id}>
                <ListItem
                  title={
                    detail ? (
                      <span className="block space-y-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink [overflow-wrap:anywhere]">{detail.title || detail.inquirySubject || detail.shortRef}</span>
                          <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                            {t.stages[detail.stage]}
                          </span>
                          <span className="font-mono text-xs font-normal text-ink-muted">{detail.shortRef}</span>
                        </span>
                        <span className="block text-xs font-normal text-ink-muted [overflow-wrap:anywhere]">
                          {t.buyer} <span className="font-medium text-ink">{buyerSummary || t.unlinkedBuyer}</span>
                          {detail.quoteNumber ? ` · ${t.quote} ${detail.quoteNumber}` : ''}
                          {detail.formattedValue ? ` · ${detail.formattedValue}` : ''}
                        </span>
                        <span className="block text-xs font-normal text-ink-subtle">
                          {t.deal}{' '}
                          <bdi dir="ltr" translate="no" className="[overflow-wrap:anywhere]">
                            {id}
                          </bdi>
                        </span>
                      </span>
                    ) : (
                      <>
                        {labels?.[id] && <span className="block [overflow-wrap:anywhere]">{labels[id]}</span>}
                        {t.deal}{' '}
                        <bdi dir="ltr" translate="no" className="[overflow-wrap:anywhere]">
                          {id}
                        </bdi>
                      </>
                    )
                  }
                  description={
                    <span className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
                      <span>
                        {t.day}{' '}
                        {expectedNextFollowUpOn ? (
                          <time dateTime={expectedNextFollowUpOn} className="tabular-nums text-ink">
                            {expectedNextFollowUpOn}
                          </time>
                        ) : (
                          t.unset
                        )}
                      </span>
                      <span>
                        {t.amount}{' '}
                        {expected ? (
                          <bdi dir="ltr" translate="no" className="tabular-nums text-ink [overflow-wrap:anywhere]">
                            {expected.amountMinor} {expected.currency}
                          </bdi>
                        ) : (
                          t.unset
                        )}
                      </span>
                    </span>
                  }
                />
              </li>
            )
          })}
        </ul>
      )}
      {page?.nextCursor && (
        <Button type="button" className="min-h-11" variant="outline" onClick={() => load(page.nextCursor)}>
          {t.next}
        </Button>
      )}
    </section>
  )
}
