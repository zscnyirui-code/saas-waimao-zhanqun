'use client'

import { isSiteLocale, SITE_LOCALES } from '@platform/core/locale'
import { useLocale } from 'next-intl'
import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { ListItem } from '@/components/ui/data-row'
import en from './dnt/en.json'
import zhCN from './dnt/zh-CN.json'

const batchSchema = z.object({
  items: z.array(z.object({ id: z.guid(), sourceTerm: z.string().refine((term) => term.trim().length > 0) })).max(50),
  nextCursor: z.guid().nullable(),
})

type Batch = z.infer<typeof batchSchema>
type State = Batch & { phase: 'idle' | 'loading' | 'ready' | 'failure' | 'login' | 'forbidden' }
const initial: State = { phase: 'idle', items: [], nextCursor: null }

// #275 按 UUID 升序查询，只有还存在下一条时才会返回本批末项的游标。
function validBatch({ items, nextCursor }: Batch, after: string | null) {
  if (nextCursor !== null && (items.length !== 50 || nextCursor !== items.at(-1)?.id)) return false
  let previous = after?.toLowerCase() ?? ''
  for (const { id } of items) {
    if (id.toLowerCase() <= previous) return false
    previous = id.toLowerCase()
  }
  return true
}

function TermList({ lang, t }: { lang: string; t: typeof en }) {
  const [source, setSource] = useState('')
  const [target, setTarget] = useState('')
  const [state, setState] = useState(initial)
  const { phase, items, nextCursor } = state
  const pending = useRef<AbortController | null>(null)
  const search = useRef<HTMLButtonElement>(null)
  const continuation = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const prefix = useId()
  const names = new Intl.DisplayNames(lang, { type: 'language' })
  const same = source !== '' && source === target
  const canRead = isSiteLocale(source) && isSiteLocale(target) && !same
  const busy = phase === 'loading'

  useEffect(() => () => pending.current?.abort(), [])

  function change(setLanguage: (value: string) => void, value: string) {
    pending.current?.abort()
    pending.current = null
    setState(initial)
    setLanguage(value)
  }

  async function read(append: boolean) {
    if (!canRead || pending.current) return
    const previous = append ? state : initial
    if (append && !previous.nextCursor && continuation.current === document.activeElement) search.current?.focus()
    const query = new URLSearchParams({ sourceLocale: source, targetLocale: target })
    if (previous.nextCursor) query.set('after', previous.nextCursor)
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setState({ ...previous, phase: 'loading' })

    function finish(next: State) {
      if (signal.aborted) return
      if (next.phase !== 'failure' && !next.nextCursor && continuation.current === document.activeElement) {
        const focus = next.phase === 'ready' ? feedback : search
        focus.current?.focus()
      }
      setState(next)
    }

    try {
      const response = await fetch(`/api/glossary/do-not-translate?${query}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      })
      if (signal.aborted) return
      if (response.status === 401 || response.status === 403) {
        finish({ ...initial, phase: response.status === 401 ? 'login' : 'forbidden' })
        return
      }
      if (response.status !== 200) throw new Error('unavailable')
      const batch = batchSchema.parse(await response.json())
      if (!validBatch(batch, previous.nextCursor)) throw new Error('invalid inventory')
      finish({ phase: 'ready', items: [...previous.items, ...batch.items], nextCursor: batch.nextCursor })
    } catch {
      finish({ ...previous, phase: 'failure' })
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }

  function picker(key: 'source' | 'target', value: string, set: (next: string) => void) {
    const id = `${prefix}-${key}`
    return (
      <div className="min-w-0">
        <label htmlFor={id} className="block font-medium text-ink">
          {t[key]}
        </label>
        <select
          id={id}
          value={value}
          onChange={(event) => change(set, event.currentTarget.value)}
          className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 py-2 text-sm text-ink"
        >
          <option value="">{t.choose}</option>
          {SITE_LOCALES.map((code) => (
            <option key={code} value={code}>
              {names.of(code === 'zh-CN' ? 'zh-Hans' : code === 'zh-TW' ? 'zh-Hant' : code)} ({code})
            </option>
          ))}
        </select>
      </div>
    )
  }

  return (
    <>
      <fieldset className="grid min-w-0 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <legend className="mb-3">{t.hint}</legend>
        {picker('source', source, setSource)}
        {picker('target', target, setTarget)}
        <Button type="button" ref={search} className="min-h-11" disabled={!canRead} aria-disabled={busy || undefined} onClick={() => void read(false)}>
          {t.search}
        </Button>
      </fieldset>
      <div ref={feedback} role="status" tabIndex={-1} className="mt-3 empty:hidden">
        {same && t.same}
        {busy && t.loading}
        {phase === 'ready' && (items.length ? `${t.count} ${items.length}` : t.empty)}
      </div>
      {items.length > 0 && (
        <ul aria-label={t.title} className="mt-3 divide-y divide-line">
          {items.map(({ id, sourceTerm }) => (
            <li key={id}>
              <ListItem
                className="px-0"
                title={
                  <bdi lang={source} dir="auto" translate="no" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {sourceTerm}
                  </bdi>
                }
              />
            </li>
          ))}
        </ul>
      )}
      <div>
        {(phase === 'login' || phase === 'forbidden' || phase === 'failure') && (
          <p role="alert" className="mt-3 rounded-[var(--radius-control)] bg-danger-soft p-3 text-ink">
            {t[phase]}
          </p>
        )}
        {phase === 'login' && (
          <Button asChild className="mt-3 min-h-11">
            <a href="/login">{t.signIn}</a>
          </Button>
        )}
        {(nextCursor || phase === 'failure') && (
          <Button
            type="button"
            ref={continuation}
            variant="outline"
            className="mt-3 min-h-11"
            aria-disabled={busy || undefined}
            onClick={() => void read(true)}
          >
            {phase === 'failure' ? t.retry : t.more}
          </Button>
        )}
      </div>
    </>
  )
}

export function DntInventory() {
  const lang = useLocale() === 'en' ? 'en' : 'zh-CN'
  const t = lang === 'en' ? en : zhCN
  const [expanded, setExpanded] = useState('')
  return (
    <section aria-label={t.title} className="mt-6">
      <h2 className="sr-only">{t.title}</h2>
      <Accordion type="single" collapsible value={expanded} onValueChange={setExpanded}>
        <AccordionItem value="inventory">
          <AccordionTrigger className="focus-visible:-outline-offset-4">{expanded ? t.close : t.open}</AccordionTrigger>
          <AccordionContent>{expanded && <TermList key={lang} lang={lang} t={t} />}</AccordionContent>
        </AccordionItem>
      </Accordion>
    </section>
  )
}
