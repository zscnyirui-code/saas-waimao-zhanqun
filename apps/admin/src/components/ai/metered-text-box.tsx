'use client'

import Link from 'next/link'
import { useRef, useState } from 'react'
import type { RemovedClaim } from '@/server/ai-claim-filter'
import type { CostConfirmation, ModelCharge } from '@/server/ai-credits'
import type { MeteredTextStatus } from '@/server/metered-text'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export type MeteredTextAnswer =
  | {
      readonly status: 'ok'
      readonly charge?: ModelCharge | null
      readonly removed?: readonly RemovedClaim[]
      readonly notes?: readonly string[]
      readonly requested?: readonly string[]
    }
  /** nothing was asked of the server, or the caller words the outcome itself */
  | { readonly status: 'quiet' }
  | { readonly status: 'refused'; readonly reason: string; readonly confirm?: CostConfirmation; readonly charge?: ModelCharge | null }

const money = (currency: string, micros: string | number) => `${currency} ${(Number(micros) / 1_000_000).toFixed(4)}`
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '')

/**
 * The button of a metered AI text task with its price (A5-09), its reasons and its confirmation. `run` gets one request key
 * per attempt, so a double click is one call and one charge. It never changes what the member typed: the caller does.
 */
export function MeteredTextBox({
  locale,
  status,
  label,
  run,
  disabled = false,
  action = 'ai-run',
}: {
  locale: string
  /** null: not known yet, the server still decides */
  status: MeteredTextStatus | null
  label: string
  run: (requestKey: string, confirmedMicros?: string) => Promise<MeteredTextAnswer | null>
  disabled?: boolean
  action?: string
}) {
  const t = locale === 'en' ? en : zhCN
  const reasons = t.reasons as Record<string, string>
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<MeteredTextAnswer | 'failed' | null>(null)
  const running = useRef(false)
  const requestKey = useRef<string | null>(null)

  async function start(confirmedMicros?: string) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setAnswer(null)
    requestKey.current ??= crypto.randomUUID()
    try {
      const result = await run(requestKey.current, confirmedMicros)
      // a confirmation resends the same request; anything the server took on gets a new key next time
      if (result && !(result.status === 'refused' && result.confirm)) requestKey.current = null
      setAnswer(result ?? 'failed')
    } catch {
      setAnswer('failed')
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const ready = !status || status.state === 'ready'
  const refused = answer !== 'failed' && answer?.status === 'refused' ? answer : null
  const confirm = refused?.confirm
  const lacking = status?.state === 'no_credits' || status?.state === 'over_budget' || refused?.reason === 'insufficient_balance'
  const removed = answer !== 'failed' && answer?.status === 'ok' ? (answer.removed ?? []) : []
  const notes = answer !== 'failed' && answer?.status === 'ok' ? (answer.notes ?? []) : []
  const charge = answer !== 'failed' && answer && answer.status !== 'quiet' ? answer.charge : null
  const buttonClass =
    'ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-50 sm:w-auto'

  return (
    <div data-ai-box="" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 [overflow-wrap:anywhere]">
      <button type="button" data-action={action} disabled={!ready || busy || disabled} onClick={() => void start()} className={buttonClass}>
        {busy ? t.working : label}
      </button>
      {status?.upTo ? <p className="text-xs text-ink-muted">{fill(t.cost, { amount: money(status.upTo.currency, status.upTo.amountMicros) })}</p> : null}
      {status?.price ? (
        <p className="text-xs text-ink-muted">
          {fill(t.price, {
            input: (Number(status.price.inputUsdMicrosPerMtok) / 1_000_000).toFixed(2),
            output: (Number(status.price.outputUsdMicrosPerMtok) / 1_000_000).toFixed(2),
          })}
        </p>
      ) : null}
      {status && !ready ? (
        <p data-ai-off={status.state} className="text-sm text-ink">
          {reasons[status.state]}
        </p>
      ) : null}
      <div role="status" className="space-y-2 text-sm text-ink">
        {answer === 'failed' ? <p>{t.failed}</p> : null}
        {confirm ? (
          <>
            <p>
              {fill(t.confirmNeeded, {
                amount: money(confirm.currency, confirm.amountMicros),
                threshold: money(confirm.currency, confirm.thresholdMicros),
              })}
            </p>
            <button type="button" data-action="ai-confirm" disabled={busy} onClick={() => void start(confirm.amountMicros)} className={buttonClass}>
              {fill(t.confirm, { amount: money(confirm.currency, confirm.amountMicros) })}
            </button>
          </>
        ) : refused ? (
          <p data-ai-refused={refused.reason}>{reasons[refused.reason === 'no_credentials' ? 'no_model' : refused.reason] ?? refused.reason}</p>
        ) : null}
        {removed.length > 0 ? (
          <div data-ai-removed="">
            <p>{t.removedTitle}</p>
            <ul className="list-disc ps-5 text-xs">
              {removed.map((r) => (
                <li key={r.claim}>{r.claim}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {notes.length > 0 ? (
          <div data-ai-notes="">
            <p>{t.glossaryTitle}</p>
            <ul className="list-disc ps-5 text-xs">
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {answer !== 'failed' && answer?.status === 'ok' && answer.requested?.length ? (
          <p data-ai-requested="">
            {t.requestedTitle} {answer.requested.join(', ')}
          </p>
        ) : null}
        {charge ? <p className="text-xs text-ink-muted">{fill(t.charged, { amount: money(charge.currency, charge.amountMicros) })}</p> : null}
      </div>
      {lacking ? (
        <Link href="/wallet/topup" target="_blank" className="inline-flex min-h-11 items-center text-sm text-brand underline">
          {t.topUp}
        </Link>
      ) : null}
    </div>
  )
}
