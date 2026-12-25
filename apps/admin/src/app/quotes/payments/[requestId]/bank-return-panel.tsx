'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { listBankReturns } from '@/server/bank-return-api'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { formatLocalizedMinorAmount, parseMajorToMinorBigInt } from './payment-request-detail-model'

export type BankReturnSnapshot = Awaited<ReturnType<typeof listBankReturns>>

type Failure = 'AMOUNT' | 'OVER' | 'CODE' | 'LOCKED' | 'NOT_ENROLLED' | 'DUPLICATE' | 'FORBIDDEN' | 'GENERIC'

export function BankReturnPanel({ requestId, locale, initial }: { requestId: string; locale: EnabledAdminLocale; initial: BankReturnSnapshot }) {
  const copy = (locale === 'en' ? enMessages : zhMessages).bankReturn
  const id = useId()
  const [snapshot, setSnapshot] = useState(initial)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const money = (minor: string) => formatLocalizedMinorAmount(minor, snapshot.currency, locale)
  const today = new Date().toISOString().slice(0, 10)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const text = (name: string) => String(data.get(name) ?? '').trim()
    setSaved(false)
    const amount = parseMajorToMinorBigInt(text('amount'), snapshot.currency)
    if (!amount.ok) return setFailure('AMOUNT')
    if (amount.minor > BigInt(snapshot.remainingMinor)) return setFailure('OVER')
    setFailure(null)
    setBusy(true)
    try {
      const res = await fetch(`/api/payment-requests/${encodeURIComponent(requestId)}/bank-returns`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-step-up-code': text('code') },
        body: JSON.stringify({
          amountMinor: amount.minor.toString(),
          currency: snapshot.currency,
          returnedOn: text('returnedOn'),
          bankReference: text('bankReference'),
          reason: text('reason'),
          confirmedSentByUs: data.get('confirmed') === 'on',
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (res.status === 201) {
        setSnapshot(body as BankReturnSnapshot)
        setSaved(true)
        form.reset()
      } else if (res.status === 428 || res.status === 429) {
        const reason = (body as { reason?: string }).reason
        setFailure(reason === 'not_enrolled' ? 'NOT_ENROLLED' : reason === 'locked' ? 'LOCKED' : 'CODE')
      } else {
        setFailure(res.status === 409 ? 'DUPLICATE' : res.status === 403 ? 'FORBIDDEN' : 'GENERIC')
      }
    } catch {
      setFailure('GENERIC')
    } finally {
      setBusy(false)
    }
  }

  const field = (name: string, label: string, control: React.ReactNode, hint?: string) => (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={`${id}-${name}`} className="block type-body-strong text-ink">
        {label}
      </label>
      {control}
      {hint ? <p className="type-caption text-ink-muted">{hint}</p> : null}
    </div>
  )

  return (
    <section
      aria-labelledby={`${id}-heading`}
      data-section="bank-returns"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6"
    >
      <div className="space-y-1">
        <h2 id={`${id}-heading`} className="type-h2 text-ink [text-wrap:balance]">
          {copy.title}
        </h2>
        <p className="type-caption text-ink-muted [text-wrap:pretty]">{copy.notice}</p>
      </div>

      <div className="divide-y divide-line">
        <DataRow label={copy.received} value={money(snapshot.receivedMinor)} />
        <DataRow label={copy.returned} value={money(snapshot.returnedMinor)} />
        <DataRow label={copy.remaining} value={money(snapshot.remainingMinor)} />
      </div>

      {snapshot.returns.length === 0 ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-caption text-ink-muted">{copy.empty}</p>
      ) : (
        <ul className="space-y-3">
          {snapshot.returns.map((entry) => (
            <li key={entry.id} data-bank-return="" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <p className="type-body-strong text-ink">
                {money(entry.amountMinor)} · {entry.returnedOn}
              </p>
              <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">
                {copy.referenceLabel}: <span className="font-mono">{entry.bankReference}</span>
              </p>
              <p className="mt-1 type-body text-ink [overflow-wrap:anywhere]">{entry.reason}</p>
            </li>
          ))}
        </ul>
      )}

      {saved ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 type-body text-ink">
          {copy.saved}
        </p>
      ) : null}

      {snapshot.canRecord ? (
        <form onSubmit={(event) => void submit(event)} className="space-y-4 border-t border-line pt-4">
          <h3 className="type-body-strong text-ink">{copy.formTitle}</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {field(
              'amount',
              `${copy.amount} (${snapshot.currency})`,
              <Input id={`${id}-amount`} name="amount" inputMode="decimal" autoComplete="off" required className="min-h-11" />,
            )}
            {field(
              'returnedOn',
              copy.returnedOn,
              <Input id={`${id}-returnedOn`} name="returnedOn" type="date" max={today} defaultValue={today} required className="min-h-11" />,
            )}
            {field(
              'bankReference',
              copy.referenceLabel,
              <Input
                id={`${id}-bankReference`}
                name="bankReference"
                autoComplete="off"
                minLength={4}
                maxLength={64}
                pattern="[A-Za-z0-9][A-Za-z0-9_\/\-]*"
                required
                className="min-h-11"
              />,
              copy.referenceHint,
            )}
            {field(
              'code',
              copy.code,
              <Input
                id={`${id}-code`}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                className="min-h-11"
              />,
            )}
          </div>
          {field('reason', copy.reason, <Textarea id={`${id}-reason`} name="reason" maxLength={500} required />)}
          <label className="flex min-h-11 items-start gap-3 type-body text-ink">
            <input type="checkbox" name="confirmed" required className="mt-1 size-5 shrink-0" />
            <span>{copy.confirm}</span>
          </label>
          {failure ? (
            <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 type-body text-danger">
              {copy.errors[failure]}
              {failure === 'NOT_ENROLLED' ? (
                <Link href="/settings/two-factor" className="ml-2 inline-flex min-h-11 items-center underline">
                  {copy.openTwoFactor}
                </Link>
              ) : null}
            </div>
          ) : null}
          <Button type="submit" disabled={busy} className="min-h-11">
            {busy ? copy.saving : copy.submit}
          </Button>
        </form>
      ) : BigInt(snapshot.remainingMinor) > 0n ? (
        <p className="type-caption text-ink-muted">{copy.roleOnly}</p>
      ) : null}
    </section>
  )
}
