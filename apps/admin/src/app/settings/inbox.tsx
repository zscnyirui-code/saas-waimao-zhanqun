import type { EnabledAdminLocale } from '@platform/i18n'
import { type Ref, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { ListItem } from '@/components/ui/data-row'
import { pickNoticeText } from '@/components/ui/notification-drawer-model'
import en from './inbox.en.json'
import zhCN from './inbox.zh-CN.json'

const instant = z.iso.datetime({ precision: 3 })
const message = z.object({
  id: z.guid(),
  eventType: z.string().nullable(),
  createdAt: instant,
  readAt: instant.nullable(),
  topup: z.object({ sandbox: z.boolean().optional() }).optional(),
  // what happened, in words the server wrote for this event
  notice: z.object({ title: z.record(z.string(), z.string()), body: z.record(z.string(), z.string()) }).optional(),
})
const response = z.object({
  items: z
    .array(message)
    .max(50)
    .refine((items) => new Set(items.map(({ id }) => id.toLowerCase())).size === items.length),
})

type Row = { position: number; title: string; body: string | undefined; createdAt: string; read: boolean }
type Result = Row[] | 'closed' | 'loading' | 'login' | 'forbidden' | 'unavailable'

export async function readInbox(t: typeof en, signal: AbortSignal, locale = 'zh-CN'): Promise<Result> {
  const res = await fetch('/api/notifications', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (res.status === 401) return 'login'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'unavailable'
  const parsed = response.safeParse(await res.json())
  if (!parsed.success) return 'unavailable'
  // #120 返回一个有序快照，不拼页。只有 迁移 0154 所指的可通知事件使用本地标题；不保留原始类型、编号或载荷。
  const titles = new Map(Object.entries(t.events))
  return parsed.data.items.map(({ eventType, createdAt, readAt, topup, notice }, position) => ({
    position,
    // A sandbox credit is play money, so it never takes the "top-up received" title
    title: topup?.sandbox ? t.sandboxTopup : (pickNoticeText(notice?.title, locale) ?? (eventType !== null ? titles.get(eventType) : undefined) ?? t.other),
    body: pickNoticeText(notice?.body, locale),
    createdAt,
    read: readAt !== null,
  }))
}

export function Inbox({ locale, ref }: { locale: EnabledAdminLocale; ref: Ref<HTMLElement> }) {
  const t = locale === 'en' ? en : zhCN
  const [result, setResult] = useState<Result>('closed')
  const open = result !== 'closed'
  const pending = useRef<AbortController | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => () => pending.current?.abort(), [])

  async function load() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setResult('loading')
    const timeout = window.setTimeout(() => {
      controller.abort()
      pending.current = null
      setResult('unavailable')
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    const next = await readInbox(t, signal, locale).catch(() => 'unavailable' as const)
    if (signal.aborted) return
    window.clearTimeout(timeout)
    pending.current = null
    setResult(next)
  }

  function togglePanel() {
    if (!open) return void load()
    pending.current?.abort()
    pending.current = null
    setResult('closed')
  }

  return (
    <section
      ref={ref}
      aria-labelledby="inbox-heading"
      className="text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <h2 id="inbox-heading">
        <Button
          ref={toggle}
          type="button"
          variant="outline"
          className="w-full min-h-11 justify-between whitespace-normal text-left text-ink"
          aria-expanded={open}
          aria-controls="settings-inbox"
          onClick={togglePanel}
        >
          {t.heading}
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0">
            <path d={open ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
          </svg>
        </Button>
      </h2>
      <div id="settings-inbox" hidden={!open} className="space-y-3 pt-3">
        {open && (
          <>
            <p role="status" className="text-ink-muted">
              {result === 'loading' && t.loading}
              {Array.isArray(result) && (result.length ? t.hint : t.empty)}
            </p>
            {Array.isArray(result) && result.length > 0 && (
              <ul aria-label={t.heading} className="divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface [overflow-wrap:anywhere]">
                {result.map(({ position, title, body, createdAt, read }) => (
                  <li key={position}>
                    <ListItem
                      title={title}
                      description={
                        <>
                          {body && <span className="block">{body}</span>}
                          <time dateTime={createdAt} className="tabular-nums">
                            <ReaderTime value={`${createdAt.slice(0, 19).replace('T', ' ')} UTC`} />
                          </time>
                        </>
                      }
                      trailing={<span className={read ? 'text-ink-muted' : 'font-semibold text-brand'}>{read ? t.read : t.unread}</span>}
                    />
                  </li>
                ))}
              </ul>
            )}
            {(result === 'login' || result === 'forbidden' || result === 'unavailable') && <p role="alert">{t[result]}</p>}
            {result === 'login' && (
              <Button asChild variant="outline" className="min-h-11">
                <a href="/login">{t.signIn}</a>
              </Button>
            )}
            {result === 'unavailable' && (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  toggle.current?.focus()
                  void load()
                }}
              >
                {t.retry}
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  )
}
