'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Textarea } from '@/components/ui/textarea'
import { BANK_RETURN_RECORDED } from './bank-return-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { formatLocalizedMinorAmount } from './payment-request-detail-model'

export const BANK_SLIPS_CHANGED = 'bank-slips-changed'

interface Claim {
  readonly id: string
  readonly source: 'BUYER' | 'MERCHANT'
  readonly status: 'SUBMITTED' | 'ACCEPTED' | 'REJECTED'
  readonly currency: string
  readonly amountMinor: string
  readonly payerReference: string | null
  readonly slipStorageKey: string
  readonly createdAtIso: string
  readonly reviewNote: string | null
}

interface Snapshot {
  readonly paymentRequest: { readonly currency: string; readonly amountMinor: string; readonly status: string }
  readonly bankSlips: readonly Claim[]
}

/** What the buyer sent and what was recorded for this request, including money above the requested amount */
export function BankSlipPanel({ requestId, locale, canReview = true }: { requestId: string; locale: EnabledAdminLocale; canReview?: boolean }) {
  // canReview only hides the decision controls; the server refuses the same roles
  const copy = (locale === 'en' ? enMessages : zhMessages).bankSlips
  const id = useId()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [failed, setFailed] = useState(false)
  const [confirming, setConfirming] = useState<Claim | null>(null)
  /** The slip the server says looks like money already counted */
  const [duplicateId, setDuplicateId] = useState<string | null>(null)
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [downloadError, setDownloadError] = useState<{ readonly slipId: string; readonly text: string } | null>(null)
  const base = `/api/payment-requests/${encodeURIComponent(requestId)}/bank-slips`

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const res = await fetch(base, { headers: { Accept: 'application/json' } })
      if (!res.ok) throw new Error(String(res.status))
      setSnapshot((await res.json()) as Snapshot)
    } catch {
      setFailed(true)
    }
  }, [base])

  useEffect(() => {
    void load()
    const reload = () => void load()
    window.addEventListener(BANK_SLIPS_CHANGED, reload)
    // the last return closes the request, which changes what may be done with a waiting slip
    window.addEventListener(BANK_RETURN_RECORDED, reload)
    return () => {
      window.removeEventListener(BANK_SLIPS_CHANGED, reload)
      window.removeEventListener(BANK_RETURN_RECORDED, reload)
    }
  }, [load])

  /** Returns what to tell the member, or nothing after a saved decision (the page then reloads with the new state). */
  const review = async (slipId: string, body: Record<string, unknown>): Promise<string | null> => {
    try {
      const res = await fetch(`${base}/${slipId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (res.ok) {
        window.location.reload()
        return null
      }
      if (res.status === 403) return copy.forbidden
      const refusal = (await res.json().catch(() => null)) as { readonly reason?: string } | null
      if (refusal?.reason === 'over_due') {
        void load()
        return copy.overDue
      }
      if (refusal?.reason === 'request_refunded') {
        void load()
        return copy.refunded
      }
      if (refusal?.reason === 'possible_duplicate') {
        setDuplicateId(slipId)
        return copy.possibleDuplicate
      }
      return copy.reviewFailed
    } catch {
      return copy.reviewFailed
    }
  }

  /** Fetched rather than followed, so a refused file says why instead of failing silently in the browser. */
  const download = async (slipId: string) => {
    setDownloadError(null)
    try {
      const res = await fetch(`${base}/${slipId}/file`)
      if (!res.ok) {
        const refusal = (await res.json().catch(() => null)) as { readonly reason?: string } | null
        setDownloadError({ slipId, text: refusal?.reason === 'virus_found' ? copy.downloadInfected : copy.downloadFailed })
        return
      }
      const url = URL.createObjectURL(await res.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'bank-slip'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch {
      setDownloadError({ slipId, text: copy.downloadFailed })
    }
  }

  const reject = async (slipId: string) => {
    if (!reason.trim()) {
      setReasonError(copy.reasonRequired)
      return
    }
    setSending(true)
    setReasonError(await review(slipId, { status: 'REJECTED', reviewNote: reason.trim() }))
    setSending(false)
  }

  if (!failed && !snapshot?.bankSlips?.length) return null
  const slips = snapshot?.bankSlips ?? []
  const received = slips.reduce((sum, slip) => (slip.status === 'ACCEPTED' ? sum + BigInt(slip.amountMinor) : sum), 0n)
  const over = snapshot ? received - BigInt(snapshot.paymentRequest.amountMinor) : 0n
  const notPending = snapshot !== null && snapshot.paymentRequest.status !== 'PENDING'
  const refunded = snapshot?.paymentRequest.status === 'REFUNDED'
  const stillDue = snapshot ? BigInt(snapshot.paymentRequest.amountMinor) - received : 0n
  const looksBooked = confirming !== null && confirming.id === duplicateId
  const overDue = confirming !== null && BigInt(confirming.amountMinor) > stillDue
  const needsOver = notPending || overDue
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <section
      data-section="bank-slips"
      aria-labelledby={`${id}-heading`}
      className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6"
    >
      <h2 id={`${id}-heading`} className="type-h2 text-ink [text-wrap:balance]">
        {copy.title}
      </h2>
      {failed ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="type-body text-ink">
            {copy.loadFailed}
          </p>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void load()}>
            {copy.retry}
          </Button>
        </div>
      ) : null}
      {over > 0n && snapshot ? (
        <p data-overpaid="" className="type-body-strong text-ink [overflow-wrap:anywhere]">
          {copy.overpaid.replace('{amount}', formatLocalizedMinorAmount(over, snapshot.paymentRequest.currency, locale))}
        </p>
      ) : null}
      <ul className="divide-y divide-line">
        {slips.map((slip) => (
          <li key={slip.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3">
            <div className="min-w-0">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">
                {formatLocalizedMinorAmount(slip.amountMinor, slip.currency, locale)} · {copy.status[slip.status]}
              </p>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {[copy.source[slip.source], date.format(new Date(slip.createdAtIso)), slip.payerReference].filter(Boolean).join(' · ')}
              </p>
            </div>
            {slip.slipStorageKey === `db/${slip.id}` ? (
              <Button asChild variant="outline" className="min-h-11">
                <a
                  href={`${base}/${slip.id}/file`}
                  download
                  onClick={(event) => {
                    event.preventDefault()
                    void download(slip.id)
                  }}
                >
                  {copy.download}
                </a>
              </Button>
            ) : null}
            {downloadError?.slipId === slip.id ? (
              <p role="alert" className="type-body w-full text-ink [overflow-wrap:anywhere]">
                {downloadError.text}
              </p>
            ) : null}
            {slip.status === 'REJECTED' && slip.reviewNote ? (
              <p className="type-caption w-full text-ink-muted [overflow-wrap:anywhere]">{copy.rejectedReason.replace('{reason}', slip.reviewNote)}</p>
            ) : null}
            {canReview && slip.status === 'SUBMITTED' && rejectingId !== slip.id ? (
              <div className="flex w-full flex-wrap gap-2">
                {refunded ? null : (
                  <Button type="button" className="min-h-11" data-slip-confirm="" onClick={() => setConfirming(slip)}>
                    {copy.confirm}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  data-slip-reject=""
                  onClick={() => {
                    setRejectingId(slip.id)
                    setReason('')
                    setReasonError(null)
                  }}
                >
                  {copy.reject}
                </Button>
              </div>
            ) : null}
            {slip.status === 'SUBMITTED' && rejectingId === slip.id ? (
              <form
                className="w-full space-y-2"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault()
                  void reject(slip.id)
                }}
              >
                <Textarea
                  label={copy.reasonLabel}
                  value={reason}
                  maxLength={1000}
                  required
                  autoFocus
                  error={reasonError ?? undefined}
                  onChange={(event) => {
                    setReason(event.target.value)
                    setReasonError(null)
                  }}
                />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" variant="danger" className="min-h-11" disabled={sending}>
                    {sending ? copy.rejecting : copy.rejectSubmit}
                  </Button>
                  <Button type="button" variant="outline" className="min-h-11" disabled={sending} onClick={() => setRejectingId(null)}>
                    {copy.close}
                  </Button>
                </div>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      {!canReview && slips.some((slip) => slip.status === 'SUBMITTED') ? (
        <p data-slip-review-only="" className="type-caption text-ink-muted">
          {copy.reviewOnly}
        </p>
      ) : null}
      {canReview && slips.some((slip) => slip.status === 'SUBMITTED') ? (
        <p data-slip-refunded={refunded ? '' : undefined} className="type-caption text-ink-muted [text-wrap:pretty]">
          {refunded ? copy.refunded : copy.reviewHint}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null)
        }}
        locale={locale}
        title={copy.confirmTitle}
        description={copy.confirmBody}
        summaryItems={confirming ? [{ label: copy.amountLabel, value: formatLocalizedMinorAmount(confirming.amountMinor, confirming.currency, locale) }] : []}
        consequences={
          notPending
            ? [copy.extraWarning]
            : [
                ...(looksBooked ? [copy.duplicateWarning] : []),
                ...(overDue && confirming && snapshot
                  ? [copy.overWarning.replace('{amount}', formatLocalizedMinorAmount(BigInt(confirming.amountMinor) - stillDue, confirming.currency, locale))]
                  : []),
                ...(confirming && BigInt(confirming.amountMinor) < stillDue ? [copy.partHint] : []),
              ]
        }
        confirmLabel={looksBooked ? copy.confirmSecond : overDue && !notPending ? copy.confirmOver : copy.confirm}
        onConfirm={async () => {
          if (!confirming) return
          const problem = await review(confirming.id, {
            status: 'ACCEPTED',
            ...(needsOver ? { confirmOverpayment: true } : {}),
            ...(looksBooked ? { confirmDuplicate: true } : {}),
          })
          if (problem) throw new Error(problem)
        }}
      />
    </section>
  )
}
