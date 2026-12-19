'use client'

import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { type RedirectRuleRecord, type RedirectSimulationOutcome, type RedirectsMessages, simulateRedirectResolution } from './redirects-model'

export interface RedirectsSimulatorPanelProps {
  readonly copy: RedirectsMessages['simulator']
  readonly rules: readonly RedirectRuleRecord[]
  readonly allowedHosts: readonly string[]
}

export function RedirectsSimulatorPanel({ copy, rules, allowedHosts }: RedirectsSimulatorPanelProps) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const headingId = `sim-heading-${rawId}`
  const inputId = `sim-input-${rawId}`
  const hintId = `sim-hint-${rawId}`
  const errorId = `sim-error-${rawId}`

  const inputRef = useRef<HTMLInputElement>(null)
  const [testUrl, setTestUrl] = useState('')
  const [outcome, setOutcome] = useState<RedirectSimulationOutcome | null>(null)

  function handleSimulate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next = simulateRedirectResolution(testUrl, rules, { allowedHosts })
    setOutcome(next)
    if (!next.ok) {
      inputRef.current?.focus()
    }
  }

  const errorMessage =
    outcome && !outcome.ok
      ? outcome.errorCode === 'EMPTY_INPUT'
        ? copy.errorEmpty
        : outcome.errorCode === 'ILLEGAL_PROTOCOL'
          ? copy.errorIllegalProtocol
          : copy.errorInvalidInput
      : null

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.title}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.subtitle}</p>
      </div>

      <form data-redirects-form="simulator" aria-labelledby={headingId} noValidate onSubmit={handleSimulate} className="min-w-0 space-y-3">
        <div className="min-w-0 space-y-1">
          <label htmlFor={inputId} className="block type-caption font-semibold text-ink">
            {copy.inputLabel}
          </label>
          <p id={hintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
            {copy.inputHint}
          </p>
          <input
            ref={inputRef}
            id={inputId}
            name="simulatorUrl"
            data-redirects-field="simulator-input"
            type="text"
            placeholder={copy.inputPlaceholder}
            value={testUrl}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={errorMessage ? 'true' : 'false'}
            aria-describedby={errorMessage ? `${hintId} ${errorId}` : hintId}
            onChange={(e) => {
              setTestUrl(e.target.value)
              if (outcome && !outcome.ok) setOutcome(null)
            }}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink aria-invalid:border-danger"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" data-redirects-action="run-simulation" className="min-h-11">
            {copy.runBtn}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setTestUrl('')
              setOutcome(null)
            }}
            className="min-h-11"
          >
            {copy.resetBtn}
          </Button>
        </div>
      </form>

      {errorMessage ? (
        <p
          id={errorId}
          data-redirects-error="simulator"
          role="alert"
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
        >
          {errorMessage}
        </p>
      ) : null}

      {outcome?.ok ? (
        <div data-redirects-simulation-result="" role="status" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-body-strong text-ink">{copy.resultHeading}</h3>
            <span
              className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                outcome.matched ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'
              }`}
            >
              {outcome.matched ? copy.statusMatched : copy.statusUnmatched}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 sm:grid-cols-3">
            <DataRow label={copy.normalizedInputLabel} value={outcome.inputNormalized} />
            <DataRow label={copy.finalTargetLabel} value={outcome.finalTarget} />
            <DataRow label={copy.hopCountLabel} value={copy.hopUnit.replace('{count}', String(outcome.hopCount))} />
          </div>

          {outcome.hasMultiHopWarning ? (
            <p className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn [overflow-wrap:anywhere]">
              {copy.multiHopAlert}
            </p>
          ) : null}

          {outcome.steps.length > 0 ? (
            <div className="min-w-0 space-y-1.5">
              <p className="type-caption font-semibold text-ink">{copy.stepsHeading}</p>
              <ol className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-surface">
                {outcome.steps.map((step) => (
                  <li key={`hop-${step.step}`} className="flex flex-wrap items-center gap-2 px-3 py-2 font-mono text-xs text-ink [overflow-wrap:anywhere]">
                    <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 font-semibold text-brand">
                      #{step.step} · {step.statusCode}
                    </span>
                    <span className="[overflow-wrap:anywhere]">
                      {step.from} → {step.to}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
