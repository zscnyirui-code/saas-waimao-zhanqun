'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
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
}

interface Snapshot {
  readonly paymentRequest: { readonly currency: string; readonly amountMinor: string }
  readonly bankSlips: readonly Claim[]
}

/** What the buyer sent and what was recorded for this request, including money above the requested amount */
export function BankSlipPanel({ requestId, locale }: { requestId: string; locale: EnabledAdminLocale }) {
  const copy = (locale === 'en' ? enMessages : zhMessages).bankSlips
  const id = useId()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [failed, setFailed] = useState(false)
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
    return () => window.removeEventListener(BANK_SLIPS_CHANGED, reload)
  }, [load])

  if (!failed && !snapshot?.bankSlips?.length) return null
  const slips = snapshot?.bankSlips ?? []
  const received = slips.reduce((sum, slip) => (slip.status === 'ACCEPTED' ? sum + BigInt(slip.amountMinor) : sum), 0n)
  const over = snapshot ? received - BigInt(snapshot.paymentRequest.amountMinor) : 0n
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
                <a href={`${base}/${slip.id}/file`} download>
                  {copy.download}
                </a>
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {slips.some((slip) => slip.status === 'SUBMITTED') ? <p className="type-caption text-ink-muted [text-wrap:pretty]">{copy.reviewHint}</p> : null}
    </section>
  )
}
