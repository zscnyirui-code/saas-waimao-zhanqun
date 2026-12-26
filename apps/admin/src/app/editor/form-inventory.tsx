'use client'

import { INQUIRY_FIELDS } from '@platform/sitespec'
import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { EditorLocale } from './demo-page'
import en from './form-inventory/en.json'
import zhCN from './form-inventory/zh-CN.json'

const form = z.strictObject({
  blockId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  extraFields: z.array(z.enum(INQUIRY_FIELDS)).max(INQUIRY_FIELDS.length),
})
const row = z.strictObject({
  pageId: z.guid(),
  draftVersion: z.int().min(0).max(2147483647),
  scanState: z.enum(['CHECKED', 'NO_DRAFT', 'INVALID_DRAFT', 'OVER_BUDGET']),
  forms: z.array(form).max(250),
})
const batch = z.strictObject({ pages: z.array(row).max(20), nextCursor: z.guid().nullable() })

type Scope = { siteId: string; pageId: string; locale: EditorLocale }
type Snapshot = Pick<z.infer<typeof row>, 'draftVersion' | 'scanState'> & { forms: { number: number; fields: z.infer<typeof form>['extraFields'] }[] }
type Result = 'loading' | 'forbidden' | 'login' | 'invalid' | 'missing' | 'failure' | 'absent' | { next: string } | Snapshot
type Query = { after: string | null; result: Result }

async function read({ siteId, pageId, locale }: Scope, after: string | null, signal: AbortSignal): Promise<Result> {
  if (!z.guid().safeParse(siteId).success || !z.guid().safeParse(pageId).success) return 'failure'
  const query = new URLSearchParams({ locale })
  if (after !== null) query.set('after', after)
  const response = await fetch(`/api/merchant/sites/${siteId}/inquiry-form-fields?${query}`, {
    method: 'GET',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status === 400) return 'invalid'
  if (response.status === 404) return 'missing'
  if (response.status !== 200) return 'failure'

  // #197 paginates the site, not the selected page. Only keep that page's
  // ordered field definitions (never the other rows or the raw block IDs).
  const { pages, nextCursor } = batch.parse(await response.json())
  if (nextCursor !== null && (pages.length !== 20 || nextCursor !== pages.at(-1)?.pageId)) return 'failure'
  let previous = after?.toLowerCase() ?? ''
  for (const item of pages) {
    if (item.pageId.toLowerCase() <= previous || (item.scanState !== 'CHECKED' && item.forms.length !== 0)) return 'failure'
    previous = item.pageId.toLowerCase()
  }
  const match = pages.find((item) => item.pageId.toLowerCase() === pageId.toLowerCase())
  if (!match) return nextCursor === null ? 'absent' : { next: nextCursor }
  return {
    draftVersion: match.draftVersion,
    scanState: match.scanState,
    forms: match.forms.map(({ extraFields }, i) => ({ number: i + 1, fields: extraFields })),
  }
}

export function FormInventory({ pageId, siteId, locale, uiLocale = locale }: Scope & { uiLocale?: EditorLocale }) {
  const t = uiLocale === 'en' ? en : zhCN
  const toggle = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const [query, setQuery] = useState<Query | null>(null)
  useEffect(() => {
    if (query?.result !== 'loading') return
    const { after } = query
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
      setQuery({ after, result: 'failure' })
    }, 15000)
    function finish(result: Result) {
      clearTimeout(timer)
      if (!controller.signal.aborted) setQuery({ after, result })
    }
    void read({ siteId, pageId, locale }, after, controller.signal).then(finish, () => finish('failure'))
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, siteId, pageId, locale])

  function load(after: string | null) {
    toggle.current?.focus()
    setQuery({ after, result: 'loading' })
  }
  const result = query?.result
  return (
    <section aria-label={t.title} className="mt-3 max-w-3xl text-sm">
      <h2>
        <Button
          ref={toggle}
          type="button"
          variant="outline"
          className="min-h-11 max-w-full scroll-my-24 whitespace-normal"
          aria-expanded={query !== null}
          aria-controls={panelId}
          onClick={() => (query ? setQuery(null) : load(null))}
        >
          <Icon name="chevronRight" className={query ? 'rotate-90' : ''} />
          {t.title}
        </Button>
      </h2>
      <div id={panelId} hidden={!query} className="mt-2 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        {query && <p className="text-ink-muted">{t.scope}</p>}
        {typeof result === 'object' ? (
          'next' in result ? (
            <>
              <p role="status">{t.pending}</p>
              <Button type="button" variant="outline" className="min-h-11 scroll-my-24" onClick={() => load(result.next)}>
                {t.continue}
              </Button>
            </>
          ) : (
            <>
              <p role="status" className="font-medium tabular-nums">
                {t.draft} {result.draftVersion}
              </p>
              {result.scanState !== 'CHECKED' ? (
                <p>{t[result.scanState]}</p>
              ) : result.forms.length === 0 ? (
                <p>{t.noForms}</p>
              ) : (
                <dl className="divide-y divide-line">
                  {result.forms.map(({ number, fields }) => (
                    <div key={number} className="grid gap-1 py-2 sm:grid-cols-[auto_1fr] sm:gap-4">
                      <dt className="font-medium">
                        {t.form} {number}
                      </dt>
                      <dd>{fields.length ? fields.map((field) => t.fields[field]).join(uiLocale === 'en' ? ', ' : '、') : t.noExtras}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </>
          )
        ) : result === 'loading' || result === 'absent' ? (
          <p role="status">{t[result]}</p>
        ) : result ? (
          <>
            <p role="alert">{t[result]}</p>
            {result === 'login' ? (
              <Button variant="outline" className="min-h-11" asChild>
                <a href="/login">{t.signIn}</a>
              </Button>
            ) : result === 'failure' ? (
              <Button type="button" variant="outline" className="min-h-11 scroll-my-24" onClick={() => load(query?.after ?? null)}>
                {t.retry}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  )
}
