'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { ReaderTime } from '@/components/local-time'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { Inbox } from './inbox'
import { InquiryPreferences } from './inquiry-preferences'
import { SupportTicketSubmit } from './support-ticket'
import type zhCN from './zh-CN.json'

const release = z.strictObject({
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  title: z.string().regex(/[^ ]/),
  bodyMd: z.string(),
  publishedAt: z.iso.datetime({ precision: 3 }),
})
const response = z.strictObject({
  locale: z.enum(['zh-CN', 'en']),
  items: z
    .array(release)
    .max(50)
    .refine((items) => new Set(items.map((item) => item.slug)).size === items.length),
})
type Result = z.infer<typeof release>[] | 'loading' | 'login' | 'forbidden' | 'unavailable'

async function readUpdates(locale: EnabledAdminLocale, signal: AbortSignal): Promise<Result> {
  const res = await fetch('/api/changelog', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (res.status === 401) return 'login'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'unavailable'
  const parsed = response.safeParse(await res.json())
  return parsed.success && parsed.data.locale === locale ? parsed.data.items : 'unavailable'
}

export function Changelog({ locale, t }: { locale: EnabledAdminLocale; t: typeof zhCN }) {
  const [result, setResult] = useState<Result>('loading')
  const loading = result === 'loading'
  const action = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const preferences = useRef<HTMLElement>(null)
  const inbox = useRef<HTMLElement>(null)
  const supportTicket = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!loading) return
    const controller = new AbortController()
    const { signal } = controller
    const timeout = window.setTimeout(() => {
      controller.abort()
      setResult('unavailable')
    }, 30_000)
    // 严格模式可能同步清理再挂载；只让本轮仍有效的视图启动读取。
    queueMicrotask(() => {
      if (signal.aborted) return
      void readUpdates(locale, signal).then(
        (next) => {
          if (signal.aborted) return
          if (
            (next === 'login' || next === 'forbidden') &&
            (action.current === document.activeElement ||
              preferences.current?.contains(document.activeElement) ||
              inbox.current?.contains(document.activeElement) ||
              supportTicket.current?.contains(document.activeElement))
          )
            feedback.current?.focus()
          setResult(next)
        },
        () => {
          if (!signal.aborted) setResult('unavailable')
        },
      )
    })
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [loading, locale])

  // The announcement link names this heading, but the page grows after the browser has looked for it
  useEffect(() => {
    if (loading) return
    const show = () => {
      if (window.location.hash === '#changelog-heading') document.getElementById('changelog-heading')?.scrollIntoView({ block: 'start' })
    }
    show()
    // The same link pressed on this page: no reload, and a client-side navigation fires no hashchange
    const pressed = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.('a[href$="#changelog-heading"]')) window.setTimeout(show, 100)
    }
    document.addEventListener('click', pressed)
    return () => document.removeEventListener('click', pressed)
  }, [loading])

  const updates = (
    <section
      aria-labelledby="changelog-heading"
      className="space-y-3 text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-ink-muted">{t.support}</p>
          <h2 id="changelog-heading" className="scroll-mt-24 text-xl font-bold text-ink">
            {t.heading}
          </h2>
        </div>
        {result !== 'login' && result !== 'forbidden' && (
          <Button
            ref={action}
            type="button"
            variant="outline"
            className="min-h-11"
            aria-disabled={loading}
            onClick={loading ? undefined : () => setResult('loading')}
          >
            {result === 'unavailable' ? t.retry : t.refresh}
          </Button>
        )}
      </div>
      <div ref={feedback} tabIndex={-1}>
        <div role="status" className="text-ink-muted">
          {loading && t.loading}
          {Array.isArray(result) && !result.length && t.empty}
        </div>
        {typeof result === 'string' && !loading && <p role="alert">{t[result]}</p>}
      </div>
      {result === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {Array.isArray(result) && result.length > 0 && (
        <Accordion type="multiple" className="[overflow-wrap:anywhere]">
          {result.map(({ slug, title, publishedAt, bodyMd }) => (
            <AccordionItem key={slug} value={slug} className="overflow-visible">
              <AccordionTrigger className="rounded-[var(--radius-card)]">
                <bdi className="whitespace-pre-wrap text-base">{title}</bdi>
                <time dateTime={publishedAt} className="mt-1 block text-xs font-normal text-ink-muted tabular-nums">
                  <ReaderTime value={`${publishedAt.slice(0, 19).replace('T', ' ')} UTC`} />
                </time>
              </AccordionTrigger>
              {/* 只展示原文，不将 Markdown、HTML 或资源地址转换为活动内容。 */}
              <AccordionContent className="whitespace-pre-wrap">{bodyMd}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}
    </section>
  )

  return (
    <>
      {/* 复用设置页的会话边界。日志请求确认失权时一起卸载站内消息、个人偏好与工单入口，取消尚未结束的请求。 */}
      {result !== 'login' && result !== 'forbidden' && (
        <>
          <Inbox ref={inbox} locale={locale} />
          <InquiryPreferences ref={preferences} locale={locale} />
          <SupportTicketSubmit ref={supportTicket} locale={locale} />
        </>
      )}
      {updates}
    </>
  )
}
