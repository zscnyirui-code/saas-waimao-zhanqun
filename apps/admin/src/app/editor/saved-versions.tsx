'use client'

import { useTranslations } from 'next-intl'
import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { EditorLocale } from './demo-page'
import type zhCN from './messages/zh-CN.json'

const number = z.int().min(0).max(2147483647)
const version = number.positive()
const record = z.strictObject({
  version,
  authorType: z.enum(['USER', 'AI', 'SYSTEM']),
  createdAt: z.iso.datetime(),
})
const history = z.strictObject({
  currentDraftVersion: number,
  versions: z.array(record).max(50),
  nextBefore: version.nullable(),
})

type Data = z.infer<typeof history>
type Props = { pageId: string; locale: EditorLocale; copy: typeof zhCN }
type Result = Data | 'loading' | 'login' | 'forbidden' | 'missing' | 'failure'
type Query = { before: number | null; result: Result }

async function readHistory(pageId: string, before: number | null, signal: AbortSignal): Promise<Result> {
  if (!z.guid().safeParse(pageId).success) return 'failure'
  const query = before === null ? '' : `?before=${before}`
  const response = await fetch(`/api/merchant/pages/${pageId}/saved-versions${query}`, {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status === 404) return 'missing'
  if (response.status !== 200) return 'failure'
  const parsed = history.safeParse(await response.json())
  if (!parsed.success) return 'failure'
  // 只认接口返回的版本顺序和游标。草稿号单独展示，既不是历史最大值也不是游标。
  const { versions, nextBefore } = parsed.data
  let upper = before
  for (const entry of versions) {
    if (upper !== null && entry.version >= upper) return 'failure'
    upper = entry.version
  }
  if (nextBefore !== null && (versions.length !== 50 || nextBefore !== upper || nextBefore <= 1)) return 'failure'
  return parsed.data
}

function Entries({ data, locale, copy }: Pick<Props, 'locale' | 'copy'> & { data: Data }) {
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
      <p className="font-medium" role="status">
        {copy.draft}: {data.currentDraftVersion}
      </p>
      <p className="mt-1 text-ink-muted">{copy.scope}</p>
      {data.versions.length ? (
        <ol aria-label={copy.title} className="mt-3 list-disc divide-y divide-line pl-5 marker:text-ink-muted">
          {data.versions.map(({ version, authorType, createdAt }) => (
            <li key={version}>
              <div className="grid gap-1 py-3 sm:grid-cols-4 sm:items-center sm:gap-4">
                <span className="font-medium tabular-nums">
                  {copy.version} {version}
                </span>
                <span>
                  <span className="sr-only">{copy.author}: </span>
                  {copy.authors[authorType]}
                </span>
                <time className="text-ink-muted tabular-nums sm:col-span-2" dateTime={createdAt}>
                  <span className="sr-only">{copy.time}: </span>
                  {dates.format(new Date(createdAt))}
                </time>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </>
  )
}

export function SavedVersions({ pageId, locale, copy }: Props) {
  const t = useTranslations()
  const panelId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const [query, setQuery] = useState<Query | null>(null)
  useEffect(() => {
    if (query?.result !== 'loading') return
    const controller = new AbortController()
    const { signal } = controller
    const { before } = query
    void readHistory(pageId, before, signal).then(
      (result) => {
        if (!signal.aborted) setQuery({ before, result })
      },
      () => {
        if (!signal.aborted) setQuery({ before, result: 'failure' })
      },
    )
    return () => controller.abort()
  }, [pageId, query])

  function load(before: number | null) {
    // 替换整页时，移除的按钮不应把键盘焦点留在文档根节点。
    toggle.current?.focus()
    setQuery({ before, result: 'loading' })
  }
  const result = query?.result
  return (
    <section aria-label={copy.title} className="mt-3 max-w-3xl text-sm">
      <h2>
        <Button
          ref={toggle}
          type="button"
          variant="outline"
          className="min-h-11"
          aria-expanded={query !== null}
          aria-controls={panelId}
          onClick={() => (query ? setQuery(null) : load(null))}
        >
          <Icon name="chevronRight" className={query ? 'rotate-90' : ''} />
          {copy.title}
        </Button>
      </h2>
      <div id={panelId} hidden={!query} className="mt-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        {typeof result === 'object' ? (
          <>
            <Button type="button" variant="outline" className="mb-3 min-h-11" onClick={() => load(null)}>
              {copy.refresh}
            </Button>
            <Entries data={result} locale={locale} copy={copy} />
            {result.nextBefore !== null ? (
              <Button type="button" variant="outline" className="mt-2 min-h-11" onClick={() => load(result.nextBefore)}>
                {copy.older}
              </Button>
            ) : !result.versions.length ? (
              <p role="status" className="mt-3 text-ink-muted">
                {query?.before === null ? copy.empty : copy.end}
              </p>
            ) : null}
          </>
        ) : result === 'loading' ? (
          <p role="status">{t('common.loading')}</p>
        ) : result ? (
          <>
            <p role="alert">{copy[result]}</p>
            {result === 'login' ? (
              <Button variant="outline" className="mt-3 min-h-11" asChild>
                <a href="/login">{t('auth.signIn')}</a>
              </Button>
            ) : result === 'failure' ? (
              <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={() => load(query?.before ?? null)}>
                {t('common.retry')}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  )
}
