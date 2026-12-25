'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useState } from 'react'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover'

export function AppealDecision({ locale, actionId }: { locale: string; actionId: string }) {
  const c = locale === 'en' ? en : zhCN
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const outcome = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value
    const note = new FormData(event.currentTarget).get('note')
    setBusy(true)
    setResult(null)
    try {
      const res = await fetch('/api/ops/appeals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId, outcome, note }),
      })
      const failures: Record<number, string> = { 400: c.invalid, 403: c.forbidden, 409: c.conflict }
      setResult(res.ok ? { ok: true, text: c.saved } : { ok: false, text: failures[res.status] ?? c.failed })
      if (res.ok) router.refresh()
    } catch {
      setResult({ ok: false, text: c.failed })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
        <span>{c.note}</span>
        <textarea
          name="note"
          rows={2}
          required
          maxLength={2000}
          className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" value="UPHELD" disabled={busy} className={BUTTON}>
          {c.uphold}
        </button>
        <button type="submit" value="OVERTURNED" disabled={busy} className={BUTTON}>
          {c.overturn}
        </button>
      </div>
      {result ? (
        <p role={result.ok ? 'status' : 'alert'} className={`text-sm ${result.ok ? 'text-ok' : 'text-danger'}`}>
          {result.text}
        </p>
      ) : null}
    </form>
  )
}
