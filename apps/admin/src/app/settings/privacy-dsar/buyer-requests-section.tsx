'use client'

import { type FormEvent, type ReactNode, useState } from 'react'
// I5-04 / I5-01: the data requests buyers sent from the merchant's public site: who, what, by when, the recorded step and
// the staff answers. Forms follow modern-web-guidance `forms` (native required, one-time-code, no raw :invalid styling).
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ExportFileDownload } from './export-file-download'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { type DsarLocale, formatDsarTimestamp, redactRawUuids } from './privacy-dsar-model'

export interface BuyerDataRequest {
  readonly id: string
  readonly kind: 'lookup' | 'portability' | 'rectification' | 'erasure'
  readonly status: 'RECEIVED' | 'IN_PROGRESS' | 'FORWARDED' | 'COMPLETED' | 'REJECTED'
  readonly requesterName: string | null
  readonly requesterEmail: string | null
  readonly note: string
  readonly createdAt: string
  readonly dueAt: string
  readonly hasRecord?: boolean
  readonly outcomeNote?: string | null
  readonly step?: {
    readonly ticketId: string
    readonly action: 'export' | 'erase'
    readonly status: 'SUBMITTED' | 'CLOSED'
    readonly replies: readonly string[]
    readonly exportFileUntil: string | null
  } | null
}

export function parseBuyerRequests(payload: unknown): BuyerDataRequest[] {
  const list = (payload as { buyerRequests?: unknown } | null)?.buyerRequests
  return Array.isArray(list)
    ? list.filter((r): r is BuyerDataRequest => typeof r?.id === 'string' && typeof r.kind === 'string' && typeof r.dueAt === 'string')
    : []
}

/** Where the shown page sits among all the merchant's buyer requests */
export function parseBuyerPaging(payload: unknown) {
  const { buyerTotal, buyerPage, buyerPageSize } = (payload ?? {}) as Record<string, unknown>
  return {
    total: typeof buyerTotal === 'number' ? buyerTotal : 0,
    page: typeof buyerPage === 'number' ? buyerPage : 1,
    size: typeof buyerPageSize === 'number' && buyerPageSize > 0 ? buyerPageSize : 50,
  }
}

export function BuyerRequestsSection({
  locale,
  requests,
  nowMs,
  onFiled,
  paging,
  onPage,
}: {
  locale: DsarLocale
  requests: readonly BuyerDataRequest[]
  nowMs: number
  onFiled: () => void
  paging: ReturnType<typeof parseBuyerPaging>
  onPage: (page: number) => void
}) {
  const copy = (locale === 'en' ? enMessages : zhMessages).buyers
  const pages = Math.ceil(paging.total / paging.size)
  if (requests.length === 0 && pages < 2) return null
  return (
    <section
      data-testid="dsar-buyer-requests"
      aria-labelledby="dsar-buyer-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6"
    >
      <div className="space-y-1">
        <h2 id="dsar-buyer-heading" className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.heading}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.intro}</p>
      </div>
      <ul className="space-y-3">
        {requests.map((item, index) => (
          <BuyerCard key={item.id} item={item} fieldKey={`buyer-${index}`} locale={locale} nowMs={nowMs} onFiled={onFiled} />
        ))}
      </ul>
      {pages > 1 ? (
        <nav aria-label={copy.pagination} className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="secondary" className="min-h-11" disabled={paging.page <= 1} onClick={() => onPage(paging.page - 1)}>
            {copy.previous}
          </Button>
          <p className="type-body text-ink-muted">
            {copy.pageStatus.replace('{page}', String(paging.page)).replace('{pages}', String(pages)).replace('{total}', String(paging.total))}
          </p>
          <Button type="button" variant="secondary" className="min-h-11" disabled={paging.page >= pages} onClick={() => onPage(paging.page + 1)}>
            {copy.next}
          </Button>
        </nav>
      ) : null}
    </section>
  )
}

function BuyerCard({
  item,
  fieldKey,
  locale,
  nowMs,
  onFiled,
}: {
  item: BuyerDataRequest
  fieldKey: string
  locale: DsarLocale
  nowMs: number
  onFiled: () => void
}) {
  const copy = (locale === 'en' ? enMessages : zhMessages).buyers
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const open = item.status !== 'COMPLETED' && item.status !== 'REJECTED'
  const overdue = open && Date.parse(item.dueAt) < nowMs
  const erasure = item.kind === 'erasure'
  const fileable = open && !item.step && item.requesterEmail && item.kind !== 'rectification'

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    setBusy(true)
    setNotice('')
    try {
      const res = await fetch(`/api/privacy/buyer-requests/${encodeURIComponent(item.id)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ verificationCode: String(new FormData(form).get('code') ?? '') }),
      })
      if (res.ok) {
        onFiled()
        return
      }
      const body = (await res.json().catch(() => null)) as { code?: string } | null
      setNotice(
        body?.code === 'two_factor_required'
          ? copy.twoFactor
          : res.status === 401 || res.status === 429
            ? copy.wrongCode
            : res.status === 403
              ? copy.forbidden
              : copy.failed,
      )
    } catch {
      setNotice(copy.failed)
    } finally {
      setBusy(false)
    }
  }

  const fact = (label: string, value: ReactNode) => (
    <div className="min-w-0">
      <dt className="type-caption text-ink-muted">{label}</dt>
      <dd className="whitespace-pre-wrap type-body text-ink">{value}</dd>
    </div>
  )

  return (
    <li className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line p-4 [overflow-wrap:anywhere]">
      <h3 className="type-body font-semibold text-ink">
        {copy.kinds[item.kind]} · {copy.statuses[item.status]}
      </h3>
      <dl className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        {fact(copy.from, [item.requesterName, item.requesterEmail].filter(Boolean).join(' · ') || copy.withheld)}
        {fact(copy.received, <ReaderTime value={formatDsarTimestamp(item.createdAt, locale) ?? ''} />)}
        {fact(copy.due, <ReaderTime value={`${formatDsarTimestamp(item.dueAt, locale) ?? ''}${overdue ? ` · ${copy.overdue}` : ''}`} />)}
        {item.note ? fact(copy.note, redactRawUuids(item.note, 'DSR')) : null}
      </dl>
      {item.requesterEmail ? (
        <a href={`mailto:${item.requesterEmail}`} className="ui-interactive inline-flex min-h-11 items-center type-body font-medium text-brand underline">
          {copy.reply}
        </a>
      ) : null}
      {item.step ? (
        <div className="space-y-2 border-t border-line pt-3">
          <p className="type-body text-ink">
            {item.step.action === 'erase' ? copy.eraseFiled : copy.exportFiled}
            {item.step.status === 'CLOSED' ? ` ${copy.stepClosed}` : ` ${copy.stepWaiting}`}
          </p>
          {item.step.replies.map((reply) => (
            <p key={reply} className="whitespace-pre-wrap type-body text-ink-muted">
              {redactRawUuids(reply, 'DSR')}
            </p>
          ))}
          {item.step.exportFileUntil ? <ExportFileDownload requestId={item.step.ticketId} fieldKey={fieldKey} copy={copy.file} /> : null}
        </div>
      ) : null}
      {!item.step && item.outcomeNote ? (
        <p className="whitespace-pre-wrap border-t border-line pt-3 type-body text-ink">
          {copy.outcome}: {redactRawUuids(item.outcomeNote, 'DSR')}
        </p>
      ) : null}
      {open && !item.step && item.kind === 'rectification' ? <p className="type-body text-ink-muted">{copy.rectify}</p> : null}
      {fileable && item.hasRecord === false ? <p className="type-body text-ink-muted">{copy.noRecord}</p> : null}
      {fileable && item.hasRecord ? (
        <form onSubmit={onSubmit} className="space-y-3 border-t border-line pt-3">
          <p className="type-body text-ink-muted">{erasure ? copy.eraseHint : copy.exportHint}</p>
          <label className="flex min-h-11 items-start gap-2 type-body text-ink">
            <input type="checkbox" name="identity" required className="mt-1 size-5 shrink-0 accent-[var(--color-brand)]" />
            <span>{copy.identity}</span>
          </label>
          <label htmlFor={`buyer-code-${fieldKey}`} className="block space-y-1">
            <span className="block type-caption text-ink-muted">{copy.codeLabel}</span>
            <Input
              id={`buyer-code-${fieldKey}`}
              name="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              className="min-h-11 max-w-40 text-base"
            />
          </label>
          <Button type="submit" variant={erasure ? 'danger' : 'default'} disabled={busy} className="min-h-11">
            {erasure ? copy.fileErase : copy.fileExport}
          </Button>
          <p role="status" aria-live="polite" className="type-caption font-medium text-ink">
            {notice}
          </p>
        </form>
      ) : null}
      {open && !item.step && item.requesterEmail && !(erasure && item.hasRecord !== false) ? (
        <AnswerForm itemId={item.id} fieldKey={fieldKey} locale={locale} onDone={onFiled} />
      ) : null}
    </li>
  )
}

/** For a request that needs no ticket: what was done, confirmed, then it is finished. */
function AnswerForm({ itemId, fieldKey, locale, onDone }: { itemId: string; fieldKey: string; locale: DsarLocale; onDone: () => void }) {
  const copy = (locale === 'en' ? enMessages : zhMessages).buyers
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const note = String(new FormData(event.currentTarget).get('note') ?? '')
    setBusy(true)
    setFailed(false)
    try {
      const res = await fetch(`/api/privacy/buyer-requests/${encodeURIComponent(itemId)}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ note, confirmed: true }),
      })
      if (res.ok) {
        onDone()
        return
      }
      setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3 border-t border-line pt-3">
      <label htmlFor={`buyer-note-${fieldKey}`} className="block space-y-1">
        <span className="block type-caption text-ink-muted">{copy.noteLabel}</span>
        <textarea
          id={`buyer-note-${fieldKey}`}
          name="note"
          required
          minLength={8}
          maxLength={1000}
          rows={3}
          className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
        />
      </label>
      <label className="flex min-h-11 items-start gap-2 type-body text-ink">
        <input type="checkbox" name="answered" required className="mt-1 size-5 shrink-0 accent-[var(--color-brand)]" />
        <span>{copy.answered}</span>
      </label>
      <Button type="submit" variant="outline" disabled={busy} className="min-h-11">
        {copy.markAnswered}
      </Button>
      <p role="status" aria-live="polite" className="type-caption font-medium text-ink">
        {failed ? copy.answerFailed : ''}
      </p>
    </form>
  )
}
