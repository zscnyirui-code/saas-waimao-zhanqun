'use client'

// I5-04 / I5-01: the data requests buyers sent from the merchant's public site: who, what, by when, the recorded step and
// the staff answers. Forms follow modern-web-guidance `forms` (native required, one-time-code, no raw :invalid styling).
import { type FormEvent, useState } from 'react'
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

export function BuyerRequestsSection({
  locale,
  requests,
  nowMs,
  onFiled,
}: {
  locale: DsarLocale
  requests: readonly BuyerDataRequest[]
  nowMs: number
  onFiled: () => void
}) {
  const copy = (locale === 'en' ? enMessages : zhMessages).buyers
  if (requests.length === 0) return null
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

  const fact = (label: string, value: string) => (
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
        {fact(copy.received, formatDsarTimestamp(item.createdAt, locale) ?? '')}
        {fact(copy.due, `${formatDsarTimestamp(item.dueAt, locale) ?? ''}${overdue ? ` · ${copy.overdue}` : ''}`)}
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
    </li>
  )
}
