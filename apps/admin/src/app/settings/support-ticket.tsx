'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, type Ref, useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import en from './support-ticket.en.json'
import zhCN from './support-ticket.zh-CN.json'

const CATEGORIES = ['GENERAL', 'SITE'] as const
type TicketCategory = (typeof CATEGORIES)[number]

const TICKET_STATUSES = ['OPEN', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED'] as const
type TicketStatus = (typeof TICKET_STATUSES)[number]

const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

const nullableIsoTimestampSchema = z
  .string()
  .refine((value) => ISO_TIMESTAMP_PATTERN.test(value) && !Number.isNaN(Date.parse(value)), {
    message: 'invalid_iso_timestamp',
  })
  .nullable()

const ticketReceiptSchema = z.strictObject({
  id: z.uuid(),
  status: z.enum(TICKET_STATUSES),
})

const ticketProgressSchema = z.strictObject({
  status: z.enum(TICKET_STATUSES),
  firstResponseDueAt: nullableIsoTimestampSchema,
  firstRespondedAt: nullableIsoTimestampSchema,
})

type SubmitPhase = 'idle' | 'submitting' | 'login' | 'forbidden' | 'conflict' | 'rejected' | 'unavailable'
type RefreshPhase = 'idle' | 'loading' | 'updated' | 'login' | 'forbidden' | 'not_found' | 'unavailable'

interface VerifiedReceipt {
  readonly id: string
  readonly status: TicketStatus
  readonly deduplicated: boolean
}

interface VerifiedProgress {
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
}

function formatUtcTimestamp(iso: string, locale: EnabledAdminLocale): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
    timeZoneName: 'short',
  }).format(new Date(iso))
}

function makeIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `tkt-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

function SupportTicketForm({ locale, t }: { locale: EnabledAdminLocale; t: typeof en }) {
  const baseId = useId()
  const subjectId = `${baseId}-subject`
  const subjectHintId = `${baseId}-subject-hint`
  const subjectErrorId = `${baseId}-subject-error`
  const bodyId = `${baseId}-body`
  const bodyHintId = `${baseId}-body-hint`
  const bodyErrorId = `${baseId}-body-error`

  const [category, setCategory] = useState<TicketCategory>('GENERAL')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [subjectTouched, setSubjectTouched] = useState(false)
  const [bodyTouched, setBodyTouched] = useState(false)
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [phase, setPhase] = useState<SubmitPhase>('idle')
  const [receipt, setReceipt] = useState<VerifiedReceipt | null>(null)
  const [progress, setProgress] = useState<VerifiedProgress | null>(null)
  const [refreshPhase, setRefreshPhase] = useState<RefreshPhase>('idle')

  const subjectRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const pendingRef = useRef<AbortController | null>(null)
  const refreshPendingRef = useRef<AbortController | null>(null)
  const receiptEpochRef = useRef(0)
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(null)

  useEffect(
    () => () => {
      pendingRef.current?.abort()
      pendingRef.current = null
      refreshPendingRef.current?.abort()
      refreshPendingRef.current = null
      receiptEpochRef.current += 1
    },
    [],
  )

  const trimmedSubject = subject.trim()
  const trimmedBody = body.trim()
  const subjectValid = trimmedSubject.length > 0 && trimmedSubject.length <= 200
  const bodyValid = trimmedBody.length > 0 && trimmedBody.length <= 8000

  const subjectInvalid = (subjectTouched || submitAttempted) && !subjectValid
  const bodyInvalid = (bodyTouched || submitAttempted) && !bodyValid

  const subjectDescribedBy = subjectInvalid ? `${subjectHintId} ${subjectErrorId}` : subjectHintId
  const bodyDescribedBy = bodyInvalid ? `${bodyHintId} ${bodyErrorId}` : bodyHintId

  function markInputMutated() {
    operationRef.current = null
    if (phase !== 'idle' && phase !== 'submitting') {
      setPhase('idle')
    }
  }

  function resetForNewTicket() {
    pendingRef.current?.abort()
    pendingRef.current = null
    refreshPendingRef.current?.abort()
    refreshPendingRef.current = null
    receiptEpochRef.current += 1
    operationRef.current = null
    setCategory('GENERAL')
    setSubject('')
    setBody('')
    setSubjectTouched(false)
    setBodyTouched(false)
    setSubmitAttempted(false)
    setPhase('idle')
    setReceipt(null)
    setProgress(null)
    setRefreshPhase('idle')
  }

  async function handleRefreshProgress() {
    if (!receipt || refreshPendingRef.current || refreshPhase === 'loading') return

    const ticketId = receipt.id
    const epoch = receiptEpochRef.current
    const controller = new AbortController()
    refreshPendingRef.current = controller
    const { signal } = controller
    setRefreshPhase('loading')

    // 与提交回执一致：30 秒期限覆盖响应头与正文读取，防止正文挂起后旧响应串写。
    const timeout = window.setTimeout(() => {
      if (refreshPendingRef.current !== controller || receiptEpochRef.current !== epoch) return
      refreshPendingRef.current = null
      controller.abort()
      setRefreshPhase('unavailable')
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })

    try {
      const response = await fetch(`/api/support/tickets/${ticketId}/status`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      })
      if (refreshPendingRef.current !== controller || receiptEpochRef.current !== epoch) return

      if (response.status === 401) {
        setRefreshPhase('login')
        return
      }
      if (response.status === 403) {
        setRefreshPhase('forbidden')
        return
      }
      if (response.status === 404) {
        setRefreshPhase('not_found')
        return
      }
      if (response.status !== 200) {
        setRefreshPhase('unavailable')
        return
      }

      const rawJson: unknown = await response.json()
      if (refreshPendingRef.current !== controller || receiptEpochRef.current !== epoch) return

      const parsed = ticketProgressSchema.safeParse(rawJson)
      if (!parsed.success) {
        setRefreshPhase('unavailable')
        return
      }

      setReceipt((current) => (current && current.id === ticketId ? { ...current, status: parsed.data.status } : current))
      setProgress({
        firstResponseDueAt: parsed.data.firstResponseDueAt,
        firstRespondedAt: parsed.data.firstRespondedAt,
      })
      setRefreshPhase('updated')
    } catch {
      if (refreshPendingRef.current === controller && receiptEpochRef.current === epoch) {
        setRefreshPhase('unavailable')
      }
    } finally {
      if (refreshPendingRef.current === controller) {
        window.clearTimeout(timeout)
        refreshPendingRef.current = null
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pendingRef.current || phase === 'submitting') return

    setSubmitAttempted(true)
    if (!subjectValid) {
      subjectRef.current?.focus()
      return
    }
    if (!bodyValid) {
      bodyRef.current?.focus()
      return
    }

    const fingerprint = JSON.stringify([category, trimmedSubject, trimmedBody])
    const idempotencyKey = operationRef.current && operationRef.current.fingerprint === fingerprint ? operationRef.current.key : makeIdempotencyKey()
    operationRef.current = { fingerprint, key: idempotencyKey }

    const controller = new AbortController()
    pendingRef.current = controller
    const { signal } = controller
    setPhase('submitting')

    // 响应头不等于有效回执。正文读取共用原期限，不能依赖中止后请求一定会自行结束。
    const timeout = window.setTimeout(() => {
      if (pendingRef.current !== controller) return
      pendingRef.current = null
      controller.abort()
      setPhase('unavailable')
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })

    try {
      const response = await fetch('/api/support/tickets', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          priority: 'NORMAL',
          subject: trimmedSubject,
          body: trimmedBody,
          idempotencyKey,
        }),
        signal,
      })
      if (pendingRef.current !== controller) return

      if (response.status === 401) {
        setPhase('login')
        return
      }
      if (response.status === 403) {
        setPhase('forbidden')
        return
      }
      if (response.status === 409) {
        operationRef.current = null
        setPhase('conflict')
        return
      }
      if (response.status === 400 || response.status === 413 || response.status === 415) {
        setPhase('rejected')
        return
      }
      if (response.status !== 201 && response.status !== 200) {
        setPhase('unavailable')
        return
      }

      const rawJson: unknown = await response.json()
      if (pendingRef.current !== controller) return
      const parsed = ticketReceiptSchema.safeParse(rawJson)
      if (!parsed.success) {
        setPhase('unavailable')
        return
      }

      refreshPendingRef.current?.abort()
      refreshPendingRef.current = null
      receiptEpochRef.current += 1
      setProgress(null)
      setRefreshPhase('idle')
      setReceipt({
        id: parsed.data.id,
        status: parsed.data.status,
        deduplicated: response.status === 200,
      })
      setPhase('idle')
    } catch {
      if (pendingRef.current === controller) setPhase('unavailable')
    } finally {
      if (pendingRef.current === controller) {
        window.clearTimeout(timeout)
        pendingRef.current = null
      }
    }
  }

  if (receipt) {
    const refreshLoading = refreshPhase === 'loading'
    const refreshErrorMessage =
      refreshPhase === 'login'
        ? t.progressLogin
        : refreshPhase === 'forbidden'
          ? t.progressForbidden
          : refreshPhase === 'not_found'
            ? t.progressNotFound
            : refreshPhase === 'unavailable'
              ? t.progressUnavailable
              : null

    return (
      <div
        data-ticket-receipt=""
        data-ticket-status={receipt.status}
        className="mt-3 space-y-3 rounded-[var(--radius-control)] border border-line bg-ok-soft px-4 py-3.5 text-ink"
      >
        <div role="status" className="space-y-1">
          <p className="font-semibold text-ok">{t.receiptTitle}</p>
          {receipt.deduplicated ? <p className="text-xs text-ink-muted">{t.receiptDedup}</p> : null}
          {refreshPhase === 'updated' ? <p className="text-xs text-ink-muted">{t.progressUpdated}</p> : null}
        </div>
        <dl className="grid gap-2 sm:grid-cols-2">
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
            <dt className="text-xs text-ink-muted">{t.receiptIdLabel}</dt>
            <dd className="mt-0.5 font-mono text-xs font-medium text-ink [overflow-wrap:anywhere]">{receipt.id}</dd>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
            <dt className="text-xs text-ink-muted">{t.receiptStatusLabel}</dt>
            <dd className="mt-0.5 text-xs font-medium text-ink">{t.statuses[receipt.status]}</dd>
          </div>
          {progress ? (
            <>
              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                <dt className="text-xs text-ink-muted">{t.progressDueLabel}</dt>
                <dd className="mt-0.5 text-xs font-medium text-ink">
                  {progress.firstResponseDueAt ? (
                    <time dateTime={progress.firstResponseDueAt}>{formatUtcTimestamp(progress.firstResponseDueAt, locale)}</time>
                  ) : (
                    <span className="text-ink-muted">{t.progressDueEmpty}</span>
                  )}
                </dd>
              </div>
              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                <dt className="text-xs text-ink-muted">{t.progressRespondedLabel}</dt>
                <dd className="mt-0.5 text-xs font-medium text-ink">
                  {progress.firstRespondedAt ? (
                    <time dateTime={progress.firstRespondedAt}>{formatUtcTimestamp(progress.firstRespondedAt, locale)}</time>
                  ) : (
                    <span className="text-ink-muted">{t.progressRespondedEmpty}</span>
                  )}
                </dd>
              </div>
            </>
          ) : null}
        </dl>
        {refreshErrorMessage ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs font-medium text-danger">
            {refreshErrorMessage}
          </p>
        ) : null}
        {refreshPhase === 'login' ? (
          <Button asChild variant="outline" className="min-h-11">
            <a href="/login">{t.signIn}</a>
          </Button>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={refreshLoading}
            aria-busy={refreshLoading || undefined}
            onClick={handleRefreshProgress}
          >
            {refreshLoading ? t.progressRefreshing : refreshErrorMessage ? t.progressRetry : t.progressRefresh}
          </Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={resetForNewTicket}>
            {t.newTicket}
          </Button>
        </div>
      </div>
    )
  }

  const submitting = phase === 'submitting'
  const errorMessage =
    phase === 'login'
      ? t.login
      : phase === 'forbidden'
        ? t.forbidden
        : phase === 'conflict'
          ? t.conflict
          : phase === 'rejected'
            ? t.rejected
            : phase === 'unavailable'
              ? t.unavailable
              : null

  return (
    <form action="/api/support/tickets" method="POST" aria-labelledby="support-ticket-heading" noValidate onSubmit={handleSubmit} className="space-y-3.5 pt-3">
      <p className="text-ink-muted">{t.hint}</p>

      <fieldset className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-3">
        <legend className="px-1 font-medium text-ink">{t.categoryLegend}</legend>
        <div className="flex flex-wrap gap-4">
          {CATEGORIES.map((cat) => {
            const radioId = `${baseId}-cat-${cat.toLowerCase()}`
            return (
              <div key={cat} className="flex min-h-11 items-center gap-2">
                <input
                  id={radioId}
                  type="radio"
                  name="category"
                  value={cat}
                  checked={category === cat}
                  disabled={submitting}
                  onChange={() => {
                    setCategory(cat)
                    markInputMutated()
                  }}
                  className="h-4 w-4 accent-brand"
                />
                <label htmlFor={radioId} className="cursor-pointer text-sm text-ink">
                  {t.categories[cat]}
                </label>
              </div>
            )
          })}
        </div>
      </fieldset>

      <div className="flex flex-col gap-1">
        <label htmlFor={subjectId} className="font-medium text-ink">
          {t.subjectLabel}{' '}
          <span aria-hidden="true" className="text-danger">
            *
          </span>
        </label>
        <span id={subjectHintId} className="text-xs text-ink-muted">
          {t.subjectHint}
        </span>
        <input
          ref={subjectRef}
          id={subjectId}
          name="subject"
          type="text"
          required
          maxLength={200}
          value={subject}
          disabled={submitting}
          placeholder={t.subjectPlaceholder}
          aria-invalid={subjectInvalid ? 'true' : 'false'}
          aria-describedby={subjectDescribedBy}
          onChange={(event) => {
            setSubject(event.target.value)
            markInputMutated()
          }}
          onBlur={() => {
            if (subject.length > 0) setSubjectTouched(true)
          }}
          className="ui-interactive min-h-12 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink hover:border-line-strong focus-visible:border-brand aria-invalid:border-danger"
        />
        {subjectInvalid ? (
          <p id={subjectErrorId} className="text-xs font-medium text-danger">
            {t.subjectError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={bodyId} className="font-medium text-ink">
          {t.bodyLabel}{' '}
          <span aria-hidden="true" className="text-danger">
            *
          </span>
        </label>
        <span id={bodyHintId} className="text-xs text-ink-muted">
          {t.bodyHint}
        </span>
        <textarea
          ref={bodyRef}
          id={bodyId}
          name="body"
          required
          maxLength={8000}
          rows={4}
          value={body}
          disabled={submitting}
          placeholder={t.bodyPlaceholder}
          aria-invalid={bodyInvalid ? 'true' : 'false'}
          aria-describedby={bodyDescribedBy}
          onChange={(event) => {
            setBody(event.target.value)
            markInputMutated()
          }}
          onBlur={() => {
            if (body.length > 0) setBodyTouched(true)
          }}
          className="ui-interactive min-h-28 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink hover:border-line-strong focus-visible:border-brand aria-invalid:border-danger"
        />
        {bodyInvalid ? (
          <p id={bodyErrorId} className="text-xs font-medium text-danger">
            {t.bodyError}
          </p>
        ) : null}
      </div>

      <div role="status" className="text-ink-muted">
        {submitting ? t.submitting : null}
      </div>

      {errorMessage ? (
        <p role="alert" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs font-medium text-danger">
          {errorMessage}
        </p>
      ) : null}

      {phase === 'login' ? (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      ) : null}

      <Button type="submit" disabled={submitting} className="min-h-11">
        {submitting ? t.submitting : phase === 'unavailable' ? t.retry : t.submit}
      </Button>
    </form>
  )
}

export function SupportTicketSubmit({ locale, ref }: { locale: EnabledAdminLocale; ref: Ref<HTMLElement> }) {
  const [open, setOpen] = useState(false)
  const t = locale === 'en' ? en : zhCN

  return (
    <section
      ref={ref}
      aria-labelledby="support-ticket-heading"
      className="text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <h2 id="support-ticket-heading">
        <Button
          type="button"
          variant="outline"
          className="w-full min-h-11 justify-between whitespace-normal text-left text-ink"
          aria-expanded={open}
          aria-controls="support-ticket-panel"
          onClick={() => setOpen(!open)}
        >
          {t.heading}
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0">
            <path d={open ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
          </svg>
        </Button>
      </h2>
      <div id="support-ticket-panel" hidden={!open}>
        {open && <SupportTicketForm locale={locale} t={t} />}
      </div>
    </section>
  )
}
