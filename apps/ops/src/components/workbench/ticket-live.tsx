'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type FormEvent, useId, useRef, useState, useTransition } from 'react'
import type { OpsTicketView } from '@/server/ops-ticket'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import en from './ticket-live.en.json'
import zhCN from './ticket-live.zh-CN.json'

const CARD = 'rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'

export function TicketLive({
  locale,
  ticket,
  error,
  canWrite,
}: {
  locale: string
  ticket?: OpsTicketView
  error?: 'not_found' | 'load_failed'
  canWrite: boolean
}) {
  const c = locale === 'en' ? en : zhCN
  const router = useRouter()
  const fieldId = useId()
  const [reply, setReply] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [, startTransition] = useTransition()
  const [why, setWhy] = useState('')
  const [minutes, setMinutes] = useState('60')
  // 失败后原样重发沿用同一幂等键；内容改了或发成功了换新键
  const replyKey = useRef('')

  const back = (
    <a href="/" className="ui-interactive inline-flex min-h-11 items-center text-sm font-medium text-brand underline-offset-2 hover:underline">
      ← {c.back}
    </a>
  )

  if (!ticket) {
    return (
      <div className="min-w-0 space-y-4">
        {back}
        <p role="alert" data-ticket-error={error} className={`${CARD} text-sm text-ink`}>
          {error === 'not_found' ? c.notFound : c.loadFailed}
        </p>
      </div>
    )
  }

  const send = async (payload: Record<string, string>): Promise<boolean> => {
    setBusy(true)
    setNotice(c.saving)
    try {
      const res = await fetch(`/api/ops/tickets/${ticket.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      setNotice(res.ok ? c.saved : res.status === 409 ? c.conflict : c.failed)
      if (res.ok) startTransition(() => router.refresh())
      return res.ok
    } catch {
      setNotice(c.failed)
      return false
    } finally {
      setBusy(false)
    }
  }

  const submitReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!reply.trim()) {
      setNotice(c.replyEmpty)
      return
    }
    replyKey.current ||= crypto.randomUUID()
    if (await send({ action: 'reply', body: reply, idempotencyKey: replyKey.current })) {
      replyKey.current = ''
      setReply('')
    }
  }

  const submitAccess = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (why.trim().length < 4) {
      setNotice(c.access.reasonShort)
      return
    }
    if (await send({ action: 'request-access', reason: why, minutes })) setWhy('')
  }
  const openRequest = ticket.supportAccess.some((a) => a.status === 'REQUESTED' || a.status === 'APPROVED')

  const facts: readonly (readonly [string, string])[] = [
    [c.status, c.statuses[ticket.status]],
    [c.category, `${ticket.category} / ${ticket.priority}`],
    [c.assignee, ticket.assigneeName ?? (ticket.assigneeId ? ticket.assigneeId.slice(0, 8) : c.unassigned)],
    [c.created, formatOpsMalaysiaDateTime(ticket.createdAt)],
    [c.firstResponseDue, formatOpsMalaysiaDateTime(ticket.firstResponseDueAt)],
    [c.firstResponded, formatOpsMalaysiaDateTime(ticket.firstRespondedAt)],
  ]

  return (
    <div data-ops-ticket-live={ticket.id} className="min-w-0 space-y-6">
      {back}

      <section className={`${CARD} space-y-4`}>
        <h2 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{ticket.subject}</h2>
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 space-y-1">
            <dt className="text-xs font-medium text-ink-muted">{c.tenant}</dt>
            <dd>
              <a
                href={`/tenants/${ticket.tenantId}`}
                className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline-offset-2 hover:underline [overflow-wrap:anywhere]"
              >
                {ticket.tenantName}
              </a>
            </dd>
          </div>
          {facts.map(([label, value]) => (
            <div key={label} className="min-w-0 space-y-1">
              <dt className="text-xs font-medium text-ink-muted">{label}</dt>
              <dd className="text-sm text-ink [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        {canWrite && ticket.status !== 'CLOSED' ? (
          <div className="flex flex-wrap items-center gap-2">
            {!ticket.assigneeId ? (
              <button
                type="button"
                data-ops-action="claim-ticket"
                disabled={busy}
                onClick={() => void send({ action: 'claim' })}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {c.claim}
              </button>
            ) : null}
            {ticket.status !== 'RESOLVED' && !ticket.finishedInDsarWorkflow ? (
              <button
                type="button"
                data-ops-action="resolve-ticket"
                disabled={busy}
                onClick={() => void send({ action: 'resolve' })}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {c.resolve}
              </button>
            ) : null}
            {ticket.finishedInDsarWorkflow ? (
              <Link href="/dsar-workflow" className="ui-interactive inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
                {c.dsarWorkflow}
              </Link>
            ) : (
              <button
                type="button"
                data-ops-action="close-ticket"
                disabled={busy}
                onClick={() => void send({ action: 'close' })}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {c.close}
              </button>
            )}
          </div>
        ) : null}
      </section>

      <section data-ops-support-access="" className={`${CARD} space-y-3`}>
        <h2 className="text-base font-semibold text-ink">{c.access.title}</h2>
        <p className="text-xs text-ink-muted">{c.access.hint}</p>
        <ul className="space-y-2">
          {ticket.supportAccess.map((a) => (
            <li key={a.id} data-access-status={a.status} className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink">
              <p className="font-medium">
                {c.access.statuses[a.status]} · {a.staffName} · {a.minutes} {c.access.minutes}
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                {c.access.requestedAt}: {formatOpsMalaysiaDateTime(a.requestedAt)}
                {a.expiresAt ? ` · ${c.access.endsAt}: ${formatOpsMalaysiaDateTime(a.expiresAt)}` : ''}
                {a.endedAt ? ` · ${c.access.endedAt}: ${formatOpsMalaysiaDateTime(a.endedAt)}` : ''}
              </p>
              <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{a.reason}</p>
            </li>
          ))}
        </ul>
        {canWrite && ticket.status !== 'CLOSED' && !openRequest ? (
          <form onSubmit={submitAccess} className="space-y-3" noValidate>
            <label className="block text-xs font-medium text-ink-muted">
              {c.access.reason}
              <textarea
                name="accessReason"
                rows={2}
                maxLength={2000}
                required
                value={why}
                onChange={(e) => setWhy(e.target.value)}
                className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
              />
            </label>
            <div className="flex flex-wrap items-end justify-between gap-2">
              <label className="block text-xs font-medium text-ink-muted">
                {c.access.length}
                <select
                  name="accessMinutes"
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                  className="ui-interactive mt-1 block min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink"
                >
                  {['30', '60', '120'].map((value) => (
                    <option key={value} value={value}>
                      {value} {c.access.minutes}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                data-ops-action="request-access"
                disabled={busy}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {c.access.submit}
              </button>
            </div>
          </form>
        ) : null}
      </section>

      <section className={`${CARD} space-y-3`}>
        <h2 className="text-base font-semibold text-ink">{c.messages}</h2>
        {ticket.messages.length === 0 ? <p className="text-sm text-ink-muted">{c.noMessages}</p> : null}
        <ol className="space-y-3">
          {ticket.messages.map((m) => (
            <li key={m.id} data-ticket-message={m.authorType} className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
              <p className="text-xs font-medium text-ink-muted">
                {c.authors[m.authorType]}
                {m.authorName ? ` · ${m.authorName}` : ''} · {formatOpsMalaysiaDateTime(m.createdAt)}
                {m.attachmentCount > 0 ? ` · ${c.attachments}: ${m.attachmentCount}` : ''}
              </p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-ink [overflow-wrap:anywhere]">{m.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {!canWrite ? <p className="text-sm text-ink-muted">{c.readOnly}</p> : null}
      {canWrite && ticket.status === 'CLOSED' ? <p className="text-sm text-ink-muted">{c.closed}</p> : null}
      {canWrite && ticket.status !== 'CLOSED' ? (
        <form onSubmit={submitReply} className={`${CARD} space-y-3`} noValidate>
          <label htmlFor={fieldId} className="block text-xs font-medium text-ink-muted">
            {c.replyLabel}
          </label>
          <textarea
            id={fieldId}
            name="replyBody"
            rows={4}
            maxLength={8000}
            required
            value={reply}
            onChange={(e) => {
              setReply(e.target.value)
              replyKey.current = ''
            }}
            className="ui-interactive w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-ink-muted">{c.replyHint}</p>
            <button
              type="submit"
              data-ops-action="reply-submit"
              disabled={busy}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {c.replySubmit}
            </button>
          </div>
        </form>
      ) : null}
      <p role="status" aria-live="polite" className="text-sm text-ink">
        {notice}
      </p>
    </div>
  )
}
