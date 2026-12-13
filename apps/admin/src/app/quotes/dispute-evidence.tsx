'use client'

import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import type zhCN from './messages/zh-CN.json'

const evidence = z.strictObject({
  item: z.enum(['PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF', 'OTHER']),
  status: z.enum(['MISSING', 'READY']),
})
const dispute = z.strictObject({
  id: z.guid(),
  status: z.literal('OPEN'),
  evidenceDueAt: z.iso.datetime().nullable(),
  checklist: z.array(evidence).max(20),
})
const queue = z
  .strictObject({
    items: z.array(dispute).max(20),
    hasMore: z.boolean(),
  })
  .refine(({ items, hasMore }) => (!hasMore || items.length === 20) && new Set(items.map(({ id }) => id)).size === items.length)

type Result = 'loading' | 'unauthenticated' | 'forbidden' | 'failed' | z.infer<typeof queue>
type Copy = typeof zhCN

async function readQueue(signal: AbortSignal): Promise<Result> {
  const response = await fetch('/api/merchant/disputes/evidence-queue', {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 401) return 'unauthenticated'
  if (response.status === 403) return 'forbidden'
  if (response.status !== 200) return 'failed'
  const parsed = queue.safeParse(await response.json())
  return parsed.success ? parsed.data : 'failed'
}

function Checklist({ entries, copy }: { entries: z.infer<typeof evidence>[]; copy: Copy }) {
  if (!entries.length) return <p className="mt-3 text-sm text-ink-muted">{copy.noChecklist}</p>
  // 同类材料可重复出现，接口不提供材料编号，按各自的出现次序区分。
  const occurrences = new Map<string, number>()
  return (
    <ul className="mt-3 divide-y divide-line text-sm">
      {entries.map(({ item, status }) => {
        const n = (occurrences.get(item) ?? 0) + 1
        occurrences.set(item, n)
        return (
          <li key={`${item}-${n}`} className="flex items-baseline justify-between gap-3 py-2">
            <span>{copy.items[item]}</span>
            <span className="shrink-0 font-medium text-ink">
              <span aria-hidden="true" className={`mr-2 inline-block size-1.5 rounded-full ${status === 'READY' ? 'bg-ok' : 'bg-warn'}`} />
              {copy.states[status]}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function Cases({ data, copy, locale }: { data: z.infer<typeof queue>; copy: Copy; locale: string }) {
  if (!data.items.length)
    return (
      <p role="status" className="mt-4 text-sm text-ink-muted">
        {copy.empty}
      </p>
    )
  // 客户端读取后再用设备时区格式化；保留原时间戳，不在浏览器推断是否过期。
  const dates = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  })
  return (
    <>
      {data.hasMore && (
        <p role="status" className="mt-3 text-sm text-ink-muted">
          {copy.more}
        </p>
      )}
      <div className="mt-4 space-y-4">
        {data.items.map(({ id, evidenceDueAt, checklist }) => (
          <article key={id} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
            <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">
              <span className="rounded-full bg-warn-soft px-2 py-1 text-xs">{copy.open}</span>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {copy.caseNumber}: {id}
              </span>
            </h3>
            <p className="mt-2 text-sm text-ink-muted">
              {evidenceDueAt ? (
                <>
                  {copy.deadline}: <time dateTime={evidenceDueAt}>{dates.format(new Date(evidenceDueAt))}</time>
                </>
              ) : (
                copy.noDeadline
              )}
            </p>
            <Checklist entries={checklist} copy={copy} />
          </article>
        ))}
      </div>
    </>
  )
}

export function DisputeEvidence({ locale, copy }: { locale: string; copy: Copy }) {
  const t = useTranslations()
  const [result, setResult] = useState<Result>('loading')
  useEffect(() => {
    if (result !== 'loading') return
    const controller = new AbortController()
    const { signal } = controller
    void readQueue(signal).then(
      (data) => {
        if (!signal.aborted) setResult(data)
      },
      () => {
        if (!signal.aborted) setResult('failed')
      },
    )
    return () => controller.abort()
  }, [result])

  return (
    <section aria-labelledby="dispute-evidence" className="max-w-3xl md:mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="dispute-evidence" className="text-base font-medium">
          {copy.title}
        </h2>
        {result !== 'unauthenticated' && result !== 'forbidden' && (
          <Button type="button" variant="outline" disabled={result === 'loading'} onClick={() => setResult('loading')}>
            {result === 'failed' ? t('common.retry') : copy.refresh}
          </Button>
        )}
      </div>
      <p className="mt-1 text-sm text-ink-muted">{copy.scope}</p>
      {typeof result !== 'string' ? (
        <Cases data={result} copy={copy} locale={locale} />
      ) : result === 'loading' ? (
        <p role="status" className="mt-4 text-sm text-ink-muted">
          {t('common.loading')}
        </p>
      ) : (
        <div className="mt-4 space-y-3 text-sm">
          <p role="alert">{copy[result]}</p>
          {result === 'unauthenticated' && (
            <Button asChild variant="outline">
              <a href="/login">{t('auth.signIn')}</a>
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
