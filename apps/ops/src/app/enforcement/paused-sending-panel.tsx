'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useId, useRef, useState, useTransition } from 'react'
import { OpsModalDialog } from '@/components/workbench/primitives'
import type { OpsPausedSender } from '@/server/ops-mail-sending'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import en from './live.en.json'
import zhCN from './live.zh-CN.json'

const BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-50'

/** D3-10: merchants whose platform e-mail is paused; lifting one asks for a reason and a confirmation in a dialog. */
export function PausedSendingPanel({ locale, senders, canWrite }: { locale: string; senders: readonly OpsPausedSender[]; canWrite: boolean }) {
  const copy = locale === 'en' ? en : zhCN
  const c = copy.sending
  const router = useRouter()
  const [target, setTarget] = useState<OpsPausedSender | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [, startTransition] = useTransition()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const inputId = useId()
  const errorId = useId()

  const open = (sender: OpsPausedSender) => {
    setReason('')
    setError('')
    setNotice('')
    setTarget(sender)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!target || busy) return
    if (reason.trim().length < 4) {
      setError(c.reasonError)
      inputRef.current?.focus()
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/ops/enforcement/mail-sending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId: target.tenantId, reason }),
      })
      if (!res.ok) {
        setError(res.status === 403 ? copy.forbidden : copy.failed)
        return
      }
      const body = (await res.json()) as { alreadyResumed?: boolean }
      setNotice(body.alreadyResumed ? c.alreadyResumed : c.resumed)
      setTarget(null)
      startTransition(() => router.refresh())
    } catch {
      setError(copy.failed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <h2 className="text-base font-semibold text-ink">{c.title}</h2>
      <p role="status" aria-live="polite" className="text-sm font-medium text-ink">
        {notice}
      </p>
      {senders.length === 0 ? <p className="text-sm text-ink-muted">{c.empty}</p> : null}
      {senders.map((s) => (
        <article
          key={s.tenantId}
          data-paused-sender={s.tenantId}
          className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink [overflow-wrap:anywhere]"
        >
          <p className="font-medium">
            {s.tenantName} · {c.reasons[s.pauseReason as keyof typeof c.reasons] ?? s.pauseReason}
          </p>
          <p>
            {c.pausedAt}: {formatOpsMalaysiaDateTime(s.pausedAt)}
          </p>
          <p>
            {c.sent}: {s.sent} · {c.bounced}: {s.bounced} · {c.complained}: {s.complained}
          </p>
          {canWrite ? (
            <button type="button" className={BUTTON} onClick={() => open(s)}>
              {c.resume}
            </button>
          ) : null}
        </article>
      ))}
      <OpsModalDialog
        open={target !== null}
        onClose={() => setTarget(null)}
        modalId="resume-sending"
        title={c.dialogTitle}
        subtitle={target?.tenantName ?? ''}
        closeLabel={c.cancel}
      >
        <form onSubmit={submit} className="space-y-3" noValidate>
          <p className="text-sm text-ink-muted">{c.warning}</p>
          <label htmlFor={inputId} className="block text-xs font-medium text-ink-muted">
            {c.reasonLabel}
          </label>
          <textarea
            ref={inputRef}
            id={inputId}
            name="reason"
            rows={3}
            required
            minLength={4}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-invalid={error === c.reasonError}
            aria-describedby={error ? errorId : undefined}
            className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
          />
          {error ? (
            <p id={errorId} role="alert" className="text-sm font-medium text-danger">
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={busy} className={BUTTON}>
            {c.confirm}
          </button>
        </form>
      </OpsModalDialog>
    </section>
  )
}
