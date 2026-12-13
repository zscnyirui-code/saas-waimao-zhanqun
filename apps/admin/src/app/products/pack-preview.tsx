'use client'

import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import type zhCN from './messages/zh-CN.json'

// 保留数据库里的版本文本和十进制计数。候选顺序由接口决定，不在此处按语义版本排序。
const version = z.string().regex(/^[0-9]+\.[0-9]+(?:\.[0-9]+)?$/)
const count = z.string().regex(/^(?:0|[1-9][0-9]*)$/)
const pin = z
  .strictObject({
    packCode: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
    version,
    status: z.enum(['DRAFT', 'PUBLISHED', 'RETIRED']),
    publishedAt: z.iso.datetime().nullable(),
  })
  .refine((p) => (p.status === 'DRAFT') === (p.publishedAt === null))
const candidate = z.strictObject({
  version,
  publishedAt: z.iso.datetime(),
  addedCategoryCount: count,
  removedCategoryCount: count,
})
const preview = z
  .strictObject({
    pinned: pin.nullable(),
    candidates: z.array(candidate).max(10),
    hasMore: z.boolean(),
  })
  .refine(({ pinned, candidates, hasMore }) => {
    if (!pinned) return !candidates.length && !hasMore
    const versions = new Set(candidates.map((c) => c.version))
    return (!hasMore || candidates.length === 10) && versions.size === candidates.length && !versions.has(pinned.version)
  })

type Data = z.infer<typeof preview>
type Result = Data | 'loading' | 'login' | 'forbidden' | 'failure'
type Props = { locale: string; copy: typeof zhCN }

async function loadPreview(signal: AbortSignal): Promise<Result> {
  const response = await fetch('/api/merchant/industry-pack/upgrade-preview', {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status !== 200) return 'failure'
  const result = preview.safeParse(await response.json())
  return result.success ? result.data : 'failure'
}

function Differences({ data, copy, locale }: Props & { data: Data }) {
  const { pinned, candidates, hasMore } = data
  if (!pinned)
    return (
      <p role="status" className="mt-4 text-sm">
        {copy.unassigned}
      </p>
    )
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
  const published = (iso: string) => (
    <time className="inline-block" dateTime={iso}>
      {dates.format(new Date(iso))}
    </time>
  )
  return (
    <>
      <dl className="mt-4 grid gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm shadow-[var(--shadow-card)] sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.pack}</dt>
          <dd className="font-medium [overflow-wrap:anywhere]">{pinned.packCode}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.pinned}</dt>
          <dd className="font-medium [overflow-wrap:anywhere]">{pinned.version}</dd>
        </div>
        <div>
          <dt className="text-ink-muted">{copy.status}</dt>
          <dd className="font-medium">{copy.states[pinned.status]}</dd>
        </div>
        <div>
          <dt className="text-ink-muted">{copy.published}</dt>
          <dd>{pinned.publishedAt ? published(pinned.publishedAt) : copy.unpublished}</dd>
        </div>
      </dl>
      <h3 className="mt-6 text-base font-medium">{copy.candidates}</h3>
      {hasMore && (
        <p role="status" className="mt-1 text-sm text-ink-muted">
          {copy.more}
        </p>
      )}
      {!candidates.length ? (
        <p role="status" className="mt-2 text-sm text-ink-muted">
          {copy.empty}
        </p>
      ) : (
        <ol
          aria-label={copy.candidates}
          className="mt-3 list-decimal pl-9 marker:text-ink-muted divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface text-sm shadow-[var(--shadow-card)]"
        >
          {candidates.map((c) => (
            <li key={c.version}>
              <div className="grid gap-3 pr-4 py-3 [overflow-wrap:anywhere] sm:grid-cols-2 sm:items-center">
                <div>
                  <p className="font-medium">{c.version}</p>
                  <p className="text-ink-muted">
                    <span className="sr-only">{copy.published}: </span>
                    {published(c.publishedAt)}
                  </p>
                </div>
                <dl className="grid grid-cols-2 gap-3">
                  <div>
                    <dt className="text-ink-muted">{copy.added}</dt>
                    <dd className="font-medium tabular-nums">{c.addedCategoryCount}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.removed}</dt>
                    <dd className="font-medium tabular-nums">{c.removedCategoryCount}</dd>
                  </div>
                </dl>
              </div>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

export function PackPreview({ locale, copy }: Props) {
  const t = useTranslations()
  const [result, setResult] = useState<Result>('loading')
  useEffect(() => {
    if (result !== 'loading') return
    const controller = new AbortController()
    const { signal } = controller
    void loadPreview(signal).then(
      (data) => {
        if (!signal.aborted) setResult(data)
      },
      () => {
        if (!signal.aborted) setResult('failure')
      },
    )
    return () => controller.abort()
  }, [result])

  return (
    <section aria-labelledby="pack-preview" className="max-w-3xl md:mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="pack-preview" className="text-xl font-bold">
          {copy.title}
        </h2>
        {result !== 'login' && result !== 'forbidden' && (
          <Button type="button" variant="outline" aria-disabled={result === 'loading'} onClick={() => setResult('loading')}>
            {result === 'failure' ? t('common.retry') : copy.refresh}
          </Button>
        )}
      </div>
      <p className="mt-1 text-sm text-ink-muted">{copy.scope}</p>
      {typeof result !== 'string' ? (
        <Differences data={result} locale={locale} copy={copy} />
      ) : result === 'loading' ? (
        <p role="status" className="mt-4 text-sm text-ink-muted">
          {t('common.loading')}
        </p>
      ) : (
        <div className="mt-4 space-y-3 text-sm">
          <p role="alert">{copy[result]}</p>
          {result === 'login' && (
            <Button asChild variant="outline">
              <a href="/login">{t('auth.signIn')}</a>
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
