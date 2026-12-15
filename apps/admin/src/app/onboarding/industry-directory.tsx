'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

const code = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/)
const name = z.string().regex(/[^ ]/)
const page = z.object({
  packs: z.array(z.object({ code, names: z.object({ en: name, 'zh-CN': name }) })).max(20),
  nextCursor: code.nullable(),
})
type View =
  | { phase: 'closed' | 'loading' | 'login' | 'forbidden' | 'invalid' }
  | { phase: 'failed'; after: string | null }
  | { phase: 'ready'; data: z.infer<typeof page> }

// The endpoint uses ascending ASCII codes, excludes the anchor and returns a
// continuation only when another eligible pack exists beyond this page.
function parsePage(raw: unknown, after: string | null) {
  const result = page.parse(raw)
  const { packs, nextCursor } = result
  let last = after ?? ''
  for (const pack of packs) {
    if (pack.code <= last) throw new Error('Invalid directory order')
    last = pack.code
  }
  if (nextCursor !== null && (packs.length !== 20 || nextCursor !== last)) throw new Error('Invalid directory position')
  return result
}

export function IndustryDirectory({ locale }: { locale: 'en' | 'zh-CN' }) {
  const t = (locale === 'en' ? en : zhCN).l09.directory
  const panelId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [view, setView] = useState<View>({ phase: 'closed' })
  const expanded = view.phase !== 'closed'

  useEffect(() => () => pending.current?.abort(), [])

  function close() {
    pending.current?.abort()
    pending.current = null
    setView({ phase: 'closed' })
  }

  async function read(after: string | null) {
    if (pending.current) return
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    // Continuation and retry buttons disappear as soon as the old rows are cleared.
    if (expanded) toggle.current?.focus()
    setView({ phase: 'loading' })
    const query = new URLSearchParams({ limit: '20' })
    if (after !== null) query.set('after', after)
    const timer = setTimeout(() => {
      controller.abort()
      pending.current = null
      setView({ phase: 'failed', after })
    }, 15000)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    try {
      const response = await fetch(`/api/merchant/industry-packs?${query}`, {
        method: 'GET',
        cache: 'no-store',
        mode: 'same-origin',
        redirect: 'error',
        signal,
      })
      if (signal.aborted) return
      if (response.status === 401) setView({ phase: 'login' })
      else if (response.status === 403) setView({ phase: 'forbidden' })
      else if (response.status === 400) setView({ phase: 'invalid' })
      else if (response.status === 200) {
        const data = parsePage(await response.json(), after)
        if (!signal.aborted) setView({ phase: 'ready', data })
      } else setView({ phase: 'failed', after })
    } catch {
      if (!signal.aborted) setView({ phase: 'failed', after })
    } finally {
      clearTimeout(timer)
      if (pending.current === controller) pending.current = null
    }
  }

  return (
    <div className="space-y-2 text-sm text-ink">
      <Button
        ref={toggle}
        type="button"
        variant="outline"
        className="min-h-11 max-w-full scroll-my-24 whitespace-normal"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => (expanded ? close() : void read(null))}
      >
        {t.label}
      </Button>
      <div id={panelId} hidden={!expanded} className="space-y-2 rounded-[var(--radius-control)] bg-canvas p-3">
        {expanded && <p className="text-ink-muted">{t.help}</p>}
        {view.phase === 'loading' && <p role="status">{t.loading}</p>}
        {view.phase === 'ready' && (
          <>
            <p role="status">{view.data.packs.length === 0 ? t.empty : `${t.count} ${view.data.packs.length}`}</p>
            {view.data.packs.length > 0 && (
              <ul className="list-disc space-y-1 ps-5">
                {view.data.packs.map((pack) => (
                  <li key={pack.code} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                    <bdi lang={locale} dir="auto" translate="no">
                      {pack.names[locale]}
                    </bdi>
                  </li>
                ))}
              </ul>
            )}
            {view.data.nextCursor !== null && (
              <Button type="button" variant="outline" className="min-h-11 scroll-my-24" onClick={() => void read(view.data.nextCursor)}>
                {t.next}
              </Button>
            )}
          </>
        )}
        {view.phase === 'login' && (
          <p role="alert">
            <a className="inline-flex min-h-11 items-center text-brand underline" href="/login">
              {t.login}
            </a>
          </p>
        )}
        {view.phase === 'forbidden' && <p role="alert">{t.forbidden}</p>}
        {(view.phase === 'failed' || view.phase === 'invalid') && (
          <>
            <p role="alert">{t[view.phase]}</p>
            <Button type="button" variant="outline" className="min-h-11 scroll-my-24" onClick={() => void read(view.phase === 'failed' ? view.after : null)}>
              {view.phase === 'failed' ? t.retry : t.restart}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
