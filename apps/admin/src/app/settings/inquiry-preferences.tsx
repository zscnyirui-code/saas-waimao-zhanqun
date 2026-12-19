import type { EnabledAdminLocale } from '@platform/i18n'
import { type Ref, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import en from './inquiry-preferences.en.json'
import zhCN from './inquiry-preferences.zh-CN.json'
import { NotifyPrefsEditor } from './notify-prefs-editor'

const events = ['received', 'unattended'] as const
type Inquiry = (typeof events)[number]
const minute = z.number().int().min(0).max(1439).nullable()
const response = z.strictObject({
  preference: z.strictObject({
    channels: z.array(z.string()).nullable(),
    digest: z.boolean().nullable(),
    quietStartMinute: minute,
    quietEndMinute: minute,
    timeZone: z
      .string()
      .regex(/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+){0,2}$/)
      .nullable(),
  }),
})

function clock(value: number) {
  return String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0')
}

type Summary = { digest: boolean | null; quiet: string | null; overnight: boolean; zone: string | null }
type Result = Summary | 'loading' | 'login' | 'forbidden' | 'unavailable'

async function read(event: Inquiry, signal: AbortSignal): Promise<Result> {
  const res = await fetch('/api/notifications/preferences/effective?eventType=inquiry.' + event, {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (res.status === 401) return 'login'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'unavailable'
  const parsed = response.safeParse(await res.json())
  if (!parsed.success) return 'unavailable'
  // #270 只返回生效值，不区分个人设置和继承值。只把本视图所需的三项留在状态里。
  const { digest, quietStartMinute: start, quietEndMinute: end, timeZone: zone } = parsed.data.preference
  if (start === null && end === null) return { digest, quiet: null, overnight: false, zone }
  if (start === null || end === null || start === end) return 'unavailable'
  return { digest, quiet: clock(start) + ' – ' + clock(end), overnight: end < start, zone }
}

function Details({ t }: { t: typeof en }) {
  const [view, setView] = useState<{ event: Inquiry; result: Result } | null>(null)
  const pending = useRef<{ event: Inquiry; controller: AbortController } | null>(null)
  const result = view?.result
  const denied = result === 'login' || result === 'forbidden'
  useEffect(() => () => pending.current?.controller.abort(), [])

  async function choose(event: Inquiry) {
    if (denied || pending.current?.event === event) return
    pending.current?.controller.abort()
    const controller = new AbortController()
    pending.current = { event, controller }
    const { signal } = controller
    setView({ event, result: 'loading' })
    const timeout = window.setTimeout(() => {
      pending.current = null
      controller.abort()
      setView({ event, result: 'unavailable' })
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    const next = await read(event, signal).catch(() => 'unavailable' as const)
    if (signal.aborted) return
    window.clearTimeout(timeout)
    pending.current = null
    setView({ event, result: next })
  }

  return (
    <div className="space-y-3 pt-3">
      <p className="text-ink-muted">{t.hint}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {events.map((event) => {
          const current = view?.event === event
          const disabled = denied || (current && result === 'loading')
          return (
            <Button
              key={event}
              type="button"
              variant={current ? 'default' : 'outline'}
              aria-pressed={current}
              className="min-h-11 whitespace-normal"
              aria-disabled={disabled || undefined}
              onClick={disabled ? undefined : () => void choose(event)}
            >
              {t[event]}
            </Button>
          )
        })}
      </div>
      <div role="status" className="text-ink-muted">
        {result === 'loading' && t.loading}
        {view && typeof result === 'object' && t[view.event]}
      </div>
      {typeof result === 'string' && result !== 'loading' && <p role="alert">{t[result]}</p>}
      {result === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {typeof result === 'object' && (
        <dl className="grid gap-2 sm:grid-cols-3">
          {[
            [t.digest, result.digest === null ? t.unset : result.digest ? t.on : t.off],
            [t.quiet, result.quiet === null ? t.unset : result.quiet + (result.overnight ? ' ' + t.overnight : '')],
            [t.zone, result.zone ?? t.unset],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5">
              <dt className="text-xs text-ink-muted">{label}</dt>
              <dd className="mt-1 font-medium text-ink tabular-nums [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

export function InquiryPreferences({ locale, ref }: { locale: EnabledAdminLocale; ref: Ref<HTMLElement> }) {
  const [open, setOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const t = locale === 'en' ? en : zhCN
  const editorToggleLabel = locale === 'en' ? 'Quiet hours & event preferences' : '免打扰与事件偏好管理'
  return (
    <section
      ref={ref}
      aria-labelledby="inquiry-prefs-heading"
      className="text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <h2 id="inquiry-prefs-heading">
        <Button
          type="button"
          variant="outline"
          className="w-full min-h-11 justify-between whitespace-normal text-left text-ink"
          aria-expanded={open}
          aria-controls="inquiry-prefs"
          onClick={() => setOpen(!open)}
        >
          {t.heading}
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0">
            <path d={open ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
          </svg>
        </Button>
      </h2>
      <div id="inquiry-prefs" hidden={!open}>
        {open && <Details t={t} />}
      </div>
      <div className="mt-3">
        <Button
          type="button"
          variant="outline"
          className="w-full min-h-11 justify-between whitespace-normal text-left text-ink"
          aria-expanded={editorOpen}
          aria-controls="notify-prefs-editor"
          onClick={() => setEditorOpen((prev) => !prev)}
        >
          {editorToggleLabel}
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0">
            <path d={editorOpen ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
          </svg>
        </Button>
        <div id="notify-prefs-editor" hidden={!editorOpen}>
          {editorOpen && <NotifyPrefsEditor locale={locale} />}
        </div>
      </div>
    </section>
  )
}
