'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useRef, useState, useTransition } from 'react'
import type { OpsChargebackRow } from '@/server/ops-chargeback'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { formatMinorCurrencyAmount } from './chargeback-case-model'
import en from './live.en.json'
import zhCN from './live.zh-CN.json'

const CARD = 'min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const INPUT = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-base text-ink'
const BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover'

export function ChargebackLive({
  locale,
  cases,
  canWrite,
  nowMs,
}: {
  locale: string
  cases: readonly OpsChargebackRow[] | null
  canWrite: boolean
  nowMs: number
}) {
  const c = locale === 'en' ? en : zhCN
  const router = useRouter()
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [, startTransition] = useTransition()
  const submitKeys = useRef(new Map<string, string>())

  if (!cases) {
    return (
      <p role="alert" data-chargeback-live="error" className={`${CARD} text-sm text-ink`}>
        {c.loadFailed}
      </p>
    )
  }
  if (cases.length === 0) {
    return (
      <p data-chargeback-live="empty" className={`${CARD} text-sm text-ink`}>
        {c.empty}
      </p>
    )
  }

  const send = async (id: string, payload: Record<string, string>) => {
    setBusy(true)
    setNotice({ id, text: c.saving })
    try {
      const res = await fetch('/api/ops/chargeback-cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ disputeId: id, ...payload }),
      })
      setNotice({ id, text: res.ok ? c.saved : res.status === 409 ? c.conflict : c.failed })
      if (res.ok) startTransition(() => router.refresh())
    } catch {
      setNotice({ id, text: c.failed })
    } finally {
      setBusy(false)
    }
  }

  const saveItem = (event: FormEvent<HTMLFormElement>, row: OpsChargebackRow, item: string, status: 'READY' | 'MISSING') => {
    event.preventDefault()
    const ref = String(new FormData(event.currentTarget).get('ref') ?? '')
    void send(row.id, { action: 'evidence', item, status, ...(status === 'READY' ? { ref } : {}) })
  }

  const submit = (event: FormEvent<HTMLFormElement>, row: OpsChargebackRow) => {
    event.preventDefault()
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim()
    if (reason.length < 4) {
      setNotice({ id: row.id, text: c.reasonShort })
      return
    }
    const key = submitKeys.current.get(row.id) ?? `dispute-submit-${crypto.randomUUID()}`
    submitKeys.current.set(row.id, key)
    void send(row.id, { action: 'submit', reason, idempotencyKey: key })
  }

  return (
    <div data-chargeback-live="ready" className="min-w-0 space-y-6">
      <p className="type-body text-ink-muted">{c.intro}</p>
      {!canWrite ? <p className="text-sm text-ink-muted">{c.readOnly}</p> : null}
      {cases.map((row) => {
        const expired = row.evidenceDueAt !== null && nowMs > Date.parse(row.evidenceDueAt)
        const editable = canWrite && row.status === 'OPEN' && !expired
        const complete = row.checklist.length > 0 && row.checklist.every((e) => e.status === 'READY')
        return (
          <section key={row.id} data-chargeback-case={row.id} className={CARD}>
            <h2 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
              {row.merchantName} · {row.provider} {row.providerDisputeId}
            </h2>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {[
                [c.amount, formatMinorCurrencyAmount(BigInt(row.amountMinor), row.currency === 'MYR' ? 'MYR' : 'USD')],
                [c.reason, row.reasonCode ?? '—'],
                [c.opened, formatOpsMalaysiaDateTime(row.openedAt)],
                [c.due, formatOpsMalaysiaDateTime(row.evidenceDueAt)],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-xs font-medium text-ink-muted">{label}</dt>
                  <dd className="text-sm text-ink [overflow-wrap:anywhere]">{value}</dd>
                </div>
              ))}
              <div className="min-w-0">
                <dt className="sr-only">status</dt>
                <dd data-chargeback-status={row.status} className="text-sm font-semibold text-ink">
                  {c.statuses[row.status]}
                </dd>
              </div>
            </dl>
            {row.status === 'OPEN' && expired ? <p className="text-sm text-danger">{c.expired}</p> : null}
            <ul className="space-y-2">
              {row.checklist.map((entry) => {
                const ready = entry.status === 'READY'
                const name = c.items[entry.item as keyof typeof c.items] ?? entry.item
                return (
                  <li
                    key={entry.item}
                    data-evidence-item={`${entry.item}:${entry.status}`}
                    className="rounded-[var(--radius-control)] border border-line bg-canvas p-3"
                  >
                    <p className="text-sm text-ink [overflow-wrap:anywhere]">
                      {name} · {ready ? c.ready : c.missing}
                      {entry.ref ? ` · ${entry.ref}` : ''}
                    </p>
                    {editable ? (
                      <form onSubmit={(e) => saveItem(e, row, entry.item, ready ? 'MISSING' : 'READY')} className="mt-2 flex flex-col gap-2 sm:flex-row">
                        {ready ? null : <input name="ref" aria-label={`${name} · ${c.ref}`} placeholder={c.ref} maxLength={500} className={INPUT} />}
                        <button type="submit" disabled={busy} className={BUTTON}>
                          {ready ? c.markMissing : c.markReady}
                        </button>
                      </form>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {editable && complete ? (
              <form onSubmit={(e) => submit(e, row)} className="flex flex-col gap-2 sm:flex-row" noValidate>
                <input name="reason" aria-label={c.submitReason} placeholder={c.submitReason} maxLength={2000} className={INPUT} />
                <button type="submit" disabled={busy} className={BUTTON}>
                  {c.submit}
                </button>
              </form>
            ) : null}
            <p role="status" aria-live="polite" className="text-sm text-ink">
              {notice?.id === row.id ? notice.text : ''}
            </p>
          </section>
        )
      })}
    </div>
  )
}
