'use client'

import Link from 'next/link'
import { Fragment, useEffect, useRef, useState } from 'react'
import { formatExactMicros } from '@/app/wallet/exact-amount'
import type { CostConfirmation, MeteredTextStatus, ModelCharge, RemovedClaim } from '@/lib/ai-types'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export type MeteredTextAnswer =
  | {
      readonly status: 'ok'
      readonly charge?: ModelCharge | null
      readonly removed?: readonly RemovedClaim[]
      readonly notes?: readonly string[]
      readonly requested?: readonly string[]
      readonly blank?: readonly string[]
      /** confirmed records that stand in the text */
      readonly confirmed?: readonly string[]
      /** the drafted text, shown with those records marked */
      readonly preview?: string
      readonly spans?: ReadonlyArray<readonly [number, number]>
      readonly translationDoubt?: boolean
      readonly warnings?: readonly string[]
      /** the paid-for text, kept so it can be offered again after a reload */
      readonly payload?: unknown
    }
  /** nothing was asked of the server, or the caller words the outcome itself */
  | { readonly status: 'quiet' }
  | { readonly status: 'refused'; readonly reason: string; readonly confirm?: CostConfirmation; readonly charge?: ModelCharge | null }

// calls running in this page: a box that comes back while one runs must not call it interrupted
const running = new Set<string>()

/** Drop the kept answer: its text was saved. */
/** The text with the places the program filled marked, so that what is not marked reads as unconfirmed */
function marked(text: string, spans: ReadonlyArray<readonly [number, number]>) {
  let at = 0
  const parts = spans.map(([start, end]) => {
    const before = text.slice(at, start)
    at = end
    return (
      <Fragment key={start}>
        {before}
        <mark data-ai-value="">{text.slice(start, end)}</mark>
      </Fragment>
    )
  })
  return [...parts, <Fragment key="rest">{text.slice(at)}</Fragment>]
}

/** Signing out leaves no paid answer in the tab */
export function forgetAllAiAnswers() {
  try {
    for (const key of Object.keys(sessionStorage)) if (/^ai(-reply)?:/.test(key)) sessionStorage.removeItem(key)
  } catch {}
}

export function forgetAiAnswer(key: string) {
  try {
    sessionStorage.removeItem(key)
  } catch {}
}

function keep(key: string | undefined, entry: { pending: true } | { answer: MeteredTextAnswer }) {
  try {
    if (key) sessionStorage.setItem(key, JSON.stringify(entry))
  } catch {}
}

/** Why a request the server turned away with an HTTP status did not run */
export function aiHttpRefusal(status: number): MeteredTextAnswer {
  const reason = status === 401 ? 'signed_out' : status === 403 ? 'no_role' : status === 429 ? 'too_many' : status === 409 ? 'conflict' : 'request_failed'
  return { status: 'refused', reason }
}

// the price as published, to the digits the wallet shows
export const usdPerMtok = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false })
const perMtok = (price: { inputUsdMicrosPerMtok: string; outputUsdMicrosPerMtok: string }) => ({
  input: usdPerMtok.format(Number(price.inputUsdMicrosPerMtok) / 1_000_000),
  output: usdPerMtok.format(Number(price.outputUsdMicrosPerMtok) / 1_000_000),
})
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
  storageKey,
  onRestore,
}: {
  locale: string
  /** null: not known yet, the server still decides */
  status: MeteredTextStatus | { readonly state: 'no_role' | 'unreadable' } | null
  label: string
  run: (requestKey: string, confirmedMicros?: string, statedMicros?: string) => Promise<MeteredTextAnswer | null>
  disabled?: boolean
  action?: string
  /** where this box's last paid answer is kept for this browser tab */
  storageKey?: string
  /** puts a kept answer's text back on offer */
  onRestore?: (payload: unknown) => void
}) {
  const t = locale === 'en' ? en : zhCN
  // the ledger's own rounding: every stored digit
  const money = (currency: string, micros: string | number) =>
    // at least four decimals, the way these amounts have been shown
    formatExactMicros(String(micros), locale === 'en' ? 'en' : 'zh-CN', currency).replace(/(\.\d*)?$/, (fraction) => `.${fraction.slice(1).padEnd(4, '0')}`)
  const reasons = t.reasons as Record<string, string>
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<MeteredTextAnswer | 'failed' | null>(null)
  const active = useRef(false)
  const [restorable, setRestorable] = useState<unknown>(undefined)
  const [interrupted, setInterrupted] = useState(false)
  const requestKey = useRef<string | null>(null)
  // the "up to" on screen: the one read with the page, or the higher one the server answered with since
  const [raised, setRaised] = useState<{ from: string; to: string } | null>(null)
  const read = status && 'upTo' in status ? status.upTo?.amountMicros : undefined
  const stated = read && raised?.from === read ? raised.to : read

  useEffect(() => {
    if (!storageKey) return
    try {
      const kept = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as { pending?: true; answer?: MeteredTextAnswer } | null
      if (kept?.pending) setInterrupted(!running.has(storageKey))
      if (kept?.answer) {
        setAnswer(kept.answer)
        if (kept.answer.status === 'ok') setRestorable(kept.answer.payload)
      }
    } catch {}
  }, [storageKey])

  async function start(confirmedMicros?: string) {
    if (active.current) return
    active.current = true
    setBusy(true)
    setAnswer(null)
    setRestorable(undefined)
    setInterrupted(false)
    requestKey.current ??= crypto.randomUUID()
    if (storageKey) running.add(storageKey)
    // kept until an answer arrives: after a reload this says the call was cut off
    keep(storageKey, { pending: true })
    try {
      const result = await run(requestKey.current, confirmedMicros, stated)
      if (read && result?.status === 'refused' && result.confirm) setRaised({ from: read, to: result.confirm.amountMicros })
      // a confirmation resends the same request; anything the server took on gets a new key next time
      if (result && !(result.status === 'refused' && result.confirm)) requestKey.current = null
      setAnswer(result ?? 'failed')
      if (result?.status === 'ok') keep(storageKey, { answer: result })
      else if (storageKey && result) forgetAiAnswer(storageKey)
    } catch {
      setAnswer('failed')
    } finally {
      active.current = false
      if (storageKey) running.delete(storageKey)
      setBusy(false)
    }
  }

  const ready = !status || status.state === 'ready'
  const refused = answer !== 'failed' && answer?.status === 'refused' ? answer : null
  const confirm = refused?.confirm
  const priced = typeof status === 'object' && status !== null && 'price' in status ? status : null
  const overBudget = status?.state === 'over_budget' || refused?.reason === 'over_budget'
  const lacking = !overBudget && (status?.state === 'no_credits' || refused?.reason === 'insufficient_balance')
  const mayTopUp = priced?.canTopUp !== false
  const needed = lacking || overBudget ? (priced?.needed ?? priced?.upTo) : undefined
  const ok = answer !== 'failed' && answer?.status === 'ok' ? answer : null
  const blank = ok?.blank ?? []
  const parts = t.parts as Record<string, string>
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
      {priced?.upTo ? (
        <p className="text-xs text-ink-muted">
          {fill(priced.backup ? t.costWithBackup : t.cost, { amount: money(priced.upTo.currency, stated ?? priced.upTo.amountMicros) })}
        </p>
      ) : null}
      {priced?.price ? <p className="text-xs text-ink-muted">{fill(t.price, perMtok(priced.price))}</p> : null}
      {priced?.backup ? (
        <p data-ai-backup="" className="text-xs text-ink-muted">
          {fill(t.backupPrice, perMtok(priced.backup))}
        </p>
      ) : null}
      {status && !ready ? (
        <p data-ai-off={status.state} className="text-sm text-ink">
          {reasons[status.state]}
        </p>
      ) : null}
      {needed ? (
        <p data-ai-needed="" className="text-sm text-ink">
          {fill(t.needed, { amount: money(needed.currency, needed.amountMicros) })}
        </p>
      ) : null}
      <div role="status" className="space-y-2 text-sm text-ink">
        {interrupted ? <p data-ai-interrupted="">{t.interrupted}</p> : null}
        {answer === 'failed' ? <p>{t.failed}</p> : null}
        {confirm ? (
          <>
            <p>
              {fill(refused?.reason === 'estimate_raised' ? t.estimateRaised : t.confirmNeeded, {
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
        {ok ? (
          <>
            <p data-ai-warning="" className="font-medium">
              {t.warningTitle}
            </p>
            {ok.confirmed?.length ? (
              <div data-ai-confirmed="" className="space-y-1">
                <p className="text-xs text-ink-muted">{t.confirmedTitle}</p>
                {ok.preview ? (
                  <p className="whitespace-pre-wrap">{marked(ok.preview, ok.spans ?? [])}</p>
                ) : (
                  <ul className="list-disc ps-5 text-xs">
                    {ok.confirmed.map((value) => (
                      <li key={value}>
                        <mark data-ai-value="">{value}</mark>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
            {ok.translationDoubt ? <p data-ai-translation-doubt="">{t.translationDoubt}</p> : null}
            {ok.warnings?.length ? (
              <div data-ai-warnings="">
                <p>{t.warningsTitle}</p>
                <ul className="list-disc ps-5 text-xs">
                  {ok.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}
        {removed.length > 0 ? (
          <div data-ai-removed="">
            <p>{t.removedTitle}</p>
            <ul className="list-disc ps-5 text-xs">
              {removed.map((r) => (
                <li key={r.claim}>
                  {r.claim}{' '}
                  <span className="text-ink-muted">
                    ({r.why === 'changed' ? fill(t.why.changed, { detail: r.detail ?? '' }) : r.why === 'added' ? t.why.added : t.why.noFact})
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {blank.length > 0 ? (
          <p data-ai-blank="">
            {t.blankTitle} {blank.map((part) => parts[part] ?? part).join(', ')}
          </p>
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
      {restorable !== undefined && onRestore ? (
        <button
          type="button"
          data-action="ai-restore"
          className={buttonClass}
          onClick={() => {
            onRestore(restorable)
            setRestorable(undefined)
          }}
        >
          {t.restore}
        </button>
      ) : null}
      {overBudget ? (
        <p data-ai-budget="" className="text-sm text-ink">
          {t.budgetHelp}{' '}
          {mayTopUp ? (
            <Link href="/wallet/transfer" target="_blank" className="text-brand underline">
              {t.budgetLink}
            </Link>
          ) : null}
        </p>
      ) : null}
      {lacking && !mayTopUp ? <p className="text-sm text-ink">{t.askForTopUp}</p> : null}
      {lacking && mayTopUp ? (
        <Link href="/wallet/topup" target="_blank" className="inline-flex min-h-11 items-center text-sm text-brand underline">
          {t.topUp}
        </Link>
      ) : null}
    </div>
  )
}
