'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useRef, useState } from 'react'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const INPUT = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink'

export function NoticeForm({ locale, tenants }: { locale: string; tenants: readonly { readonly id: string; readonly name: string }[] }) {
  const c = locale === 'en' ? en : zhCN
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const key = useRef('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    key.current ||= `notice-${crypto.randomUUID()}`
    setBusy(true)
    setResult(null)
    try {
      const res = await fetch('/api/ops/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), idempotencyKey: key.current }),
      })
      if (res.ok) {
        key.current = ''
        form.reset()
        setResult({ ok: true, text: c.sent })
        router.refresh()
      } else setResult({ ok: false, text: res.status === 403 ? c.forbidden : res.status === 400 ? c.invalid : c.failed })
    } catch {
      setResult({ ok: false, text: c.failed })
    } finally {
      setBusy(false)
    }
  }

  const input = (name: 'titleEn' | 'titleZh' | 'reason') => (
    <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
      <span>{c[name]}</span>
      <input name={name} maxLength={name === 'reason' ? 2000 : 200} required={name === 'reason'} className={INPUT} />
    </label>
  )
  const area = (name: 'bodyEn' | 'bodyZh') => (
    <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
      <span>{c[name]}</span>
      <textarea name={name} rows={3} maxLength={5000} className={INPUT} />
    </label>
  )

  return (
    <form onSubmit={submit} className="min-w-0 space-y-3">
      <h2 className="text-base font-semibold text-ink">{c.compose}</h2>
      <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
        <span>{c.audience}</span>
        <select name="tenantId" className={INPUT}>
          <option value="">{c.all}</option>
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs text-ink-muted">{c.languageHint}</p>
      {input('titleEn')}
      {area('bodyEn')}
      {input('titleZh')}
      {area('bodyZh')}
      {input('reason')}
      <button
        type="submit"
        disabled={busy}
        className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
      >
        {busy ? c.sending : c.send}
      </button>
      {result ? (
        <p role={result.ok ? 'status' : 'alert'} className={`text-sm ${result.ok ? 'text-ok' : 'text-danger'}`}>
          {result.text}
        </p>
      ) : null}
    </form>
  )
}
