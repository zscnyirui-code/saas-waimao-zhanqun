'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import en from './logo-preflight.en.json'
import zhCN from './logo-preflight.zh-CN.json'

// #176 的宽高是可空的原始存量值。像素判定与三种派生记录都以响应为准。
const logo = z
  .strictObject({
    assetId: z.guid(),
    width: z.int32().nullable(),
    height: z.int32().nullable(),
    resolution: z.enum(['MEETS_MINIMUM', 'BELOW_MINIMUM', 'UNKNOWN', 'NOT_APPLICABLE']),
    recordedVariants: z.strictObject({ light: z.boolean(), dark: z.boolean(), favicon: z.boolean() }),
  })
  .transform(({ width, height, resolution, recordedVariants }) => ({ width, height, resolution, recordedVariants }))
const response = z.strictObject({ logo: logo.nullable() })
type Result = z.infer<typeof logo> | 'empty' | 'login' | 'forbidden' | 'unavailable'

async function read(signal: AbortSignal): Promise<Result> {
  const res = await fetch('/api/company/logo-preflight', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (res.status === 401) return 'login'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'unavailable'
  const parsed = response.safeParse(await res.json())
  return parsed.success ? (parsed.data.logo ?? 'empty') : 'unavailable'
}

function Details({ value, t }: { value: z.infer<typeof logo>; t: typeof en }) {
  const pixels = (n: number | null) => (n === null ? t.missing : n + ' px')
  const record = (present: boolean) => (present ? t.recorded : t.absent)
  const rows = [
    [t.width, pixels(value.width)],
    [t.height, pixels(value.height)],
    [t.resolution, t[value.resolution]],
    [t.light, record(value.recordedVariants.light)],
    [t.dark, record(value.recordedVariants.dark)],
    [t.favicon, record(value.recordedVariants.favicon)],
  ]
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {rows.map(([label, detail]) => (
        <div key={label} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">{label}</dt>
          <dd className="mt-1 font-medium text-ink tabular-nums [overflow-wrap:anywhere]">{detail}</dd>
        </div>
      ))}
    </dl>
  )
}

export function LogoPreflight({ locale }: { locale: EnabledAdminLocale }) {
  const t = locale === 'en' ? en : zhCN
  const [result, setResult] = useState<Result | 'closed' | 'loading'>('closed')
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
    const next = await read(signal).catch(() => 'unavailable' as const)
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
      aria-labelledby="logo-preflight-heading"
      className="text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <h2 id="logo-preflight-heading">
        <Button
          ref={toggle}
          type="button"
          variant="outline"
          className="w-full min-h-11 justify-between whitespace-normal text-left text-ink"
          aria-expanded={open}
          aria-controls="logo-preflight"
          onClick={togglePanel}
        >
          {t.heading}
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0">
            <path d={open ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
          </svg>
        </Button>
      </h2>
      <div id="logo-preflight" hidden={!open} className="space-y-3 pt-3">
        {open && (
          <>
            <p role="status" className="text-ink-muted">
              {(result === 'loading' || result === 'empty') && t[result]}
              {typeof result === 'object' && t.hint}
            </p>
            {typeof result === 'object' && <Details value={result} t={t} />}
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
