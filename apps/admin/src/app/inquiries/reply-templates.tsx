'use client'

import { useLocale } from 'next-intl'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { ListItem } from '@/components/ui/data-row'
import en from './templates/en.json'
import zhCN from './templates/zh-CN.json'

// 仅投影 #293 清单元数据；同名模板可用于不同语言，不以名称判重。
const template = z.object({
  id: z.guid(),
  name: z.string().refine((value) => {
    const length = Array.from(value.replace(/^ +| +$/g, '')).length
    return length > 0 && length <= 100
  }),
  purpose: z.enum(['FIRST_REPLY', 'QUOTE_FOLLOW_UP', 'SAMPLE_CONFIRMATION', 'PAYMENT_REMINDER', 'OTHER']),
  language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/),
})
const batch = z.object({ items: z.array(template).max(50), nextCursor: z.guid().nullable() })
type Batch = z.infer<typeof batch>
type State = Batch & { phase: 'closed' | 'loading' | 'retrying' | 'ready' | 'failed' | 'login' | 'forbidden' }
const initial: State = { phase: 'closed', items: [], nextCursor: null }

function validPage({ items, nextCursor }: Batch, after: string | null) {
  if (nextCursor !== null && (items.length !== 50 || nextCursor !== items.at(-1)?.id)) return false
  let previous = after?.toLowerCase() ?? ''
  for (const { id } of items) {
    const current = id.toLowerCase()
    if (current <= previous) return false
    previous = current
  }
  return true
}

export function ReplyTemplates() {
  const t = useLocale() === 'en' ? en : zhCN
  const [state, setState] = useState(initial)
  const { items, nextCursor, phase } = state
  const expanded = phase !== 'closed'
  const busy = phase === 'loading' || phase === 'retrying'
  const retry = phase === 'failed' || phase === 'retrying'
  const pending = useRef<AbortController | null>(null)
  const action = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const focusIndex = useRef<number | null>(null)

  useEffect(() => () => pending.current?.abort(), [])

  useEffect(() => {
    if (busy || focusIndex.current === null) return
    const row = list.current?.children.item(focusIndex.current)
    focusIndex.current = null
    if (row instanceof HTMLElement) row.focus()
    else feedback.current?.focus()
  }, [busy])

  async function read() {
    if (pending.current) return
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setState({ ...state, phase: retry ? 'retrying' : 'loading' })

    function finish(next: State) {
      if (signal.aborted) return
      if (action.current && action.current === document.activeElement) focusIndex.current = items.length
      pending.current = null
      setState(next)
    }

    const timeout = window.setTimeout(() => {
      finish({ ...initial, phase: 'failed' })
      controller.abort()
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    try {
      const url = nextCursor ? `/api/replies/templates?after=${nextCursor}` : '/api/replies/templates'
      const response = await fetch(url, { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
      if (signal.aborted) return
      if (response.status === 401 || response.status === 403) {
        finish({ ...initial, phase: response.status === 401 ? 'login' : 'forbidden' })
        return
      }
      if (response.status !== 200) throw new Error('unavailable')
      const page = batch.parse(await response.json())
      if (!validPage(page, nextCursor)) throw new Error('invalid inventory')
      finish({ phase: 'ready', items: [...items, ...page.items], nextCursor: page.nextCursor })
    } catch {
      finish({ ...initial, phase: 'failed' })
    } finally {
      window.clearTimeout(timeout)
    }
  }

  function toggle(value: string) {
    if (value) {
      void read()
      return
    }
    pending.current?.abort()
    pending.current = null
    focusIndex.current = null
    setState(initial)
  }

  return (
    <section
      aria-label={t.title}
      className="mx-auto mt-4 max-w-2xl max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <h2 className="sr-only">{t.title}</h2>
      <Accordion type="single" collapsible value={expanded ? 'templates' : ''} onValueChange={toggle}>
        <AccordionItem value="templates" className="overflow-visible">
          <AccordionTrigger className="rounded-[var(--radius-card)]">{t.title}</AccordionTrigger>
          <AccordionContent>
            <div ref={feedback} tabIndex={-1}>
              <div role="status">
                {busy && t.loading}
                {phase === 'ready' && (items.length ? `${t.loaded} ${items.length}` : t.empty)}
              </div>
              {(phase === 'login' || phase === 'forbidden' || phase === 'failed') && <p role="alert">{t[phase]}</p>}
            </div>
            {items.length > 0 && (
              <ul ref={list} aria-label={t.title} className="mt-2 divide-y divide-line [overflow-wrap:anywhere]">
                {items.map(({ id, name, language, purpose }) => (
                  <li key={id} tabIndex={-1}>
                    <ListItem
                      className="px-0"
                      title={
                        <bdi dir="auto" translate="no" className="whitespace-pre-wrap">
                          {name}
                        </bdi>
                      }
                      description={
                        <>
                          {t.purposes[purpose]} · <bdi translate="no">{language}</bdi>
                        </>
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
            {phase === 'login' && (
              <Button asChild variant="outline" className="mt-3 min-h-11">
                <a href="/login">{t.signIn}</a>
              </Button>
            )}
            {(nextCursor || retry) && (
              <Button
                ref={action}
                type="button"
                variant="outline"
                className="mt-3 min-h-11"
                aria-disabled={busy || undefined}
                onClick={busy ? undefined : () => void read()}
              >
                {retry ? t.retry : t.more}
              </Button>
            )}
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </section>
  )
}
