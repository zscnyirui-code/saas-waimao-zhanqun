'use client'

import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { evidenceHref } from '@/lib/fact-evidence-rule'
import { shownFactValue } from '@/lib/fact-value-text'
import type enMessages from './messages.en.json'
import type { GroupedCandidateFacts, PanelPhase, SafeCandidateFactItem } from './plan-estimate-model'

type Messages = typeof enMessages

export type ConfirmErrorReason = 'conflict' | 'login' | 'forbidden' | 'failed'

export interface FactConfirmErrorState {
  readonly displayRef: string
  readonly reason: ConfirmErrorReason
}

export interface FactRiskReviewPanelProps {
  readonly copy: Messages
  readonly locale?: string
  readonly phase: PanelPhase
  readonly grouped: GroupedCandidateFacts
  readonly initialHighRiskTotal: number
  readonly confirmingDisplayRef: string | null
  readonly confirmSuccessNotice: string | null
  readonly confirmError: FactConfirmErrorState | null
  readonly onConfirmFact: (fact: SafeCandidateFactItem) => void
  readonly onRetryLoad: () => void
}

export function FactRiskReviewPanel({
  copy,
  locale = 'zh-CN',
  phase,
  grouped,
  initialHighRiskTotal,
  confirmingDisplayRef,
  confirmSuccessNotice,
  confirmError,
  onConfirmFact,
  onRetryLoad,
}: FactRiskReviewPanelProps) {
  const f = copy.facts

  const effectiveTotalHigh = Math.max(initialHighRiskTotal, grouped.pendingHighRiskCount)
  const resolvedHigh = Math.max(0, effectiveTotalHigh - grouped.pendingHighRiskCount)
  const highAllClear = grouped.pendingHighRiskCount === 0
  const progressValue = effectiveTotalHigh === 0 ? 100 : Math.round((resolvedHigh / effectiveTotalHigh) * 100)

  return (
    <section
      data-plan-estimate-card="facts"
      data-facts-state={phase}
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <span className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{f.badge}</span>
          <h2 className="type-h2 text-ink">{f.title}</h2>
          <p className="text-sm text-ink-muted">{f.description}</p>
        </div>
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/facts">{copy.openFactLedger}</Link>
        </Button>
      </div>

      {phase === 'loading' ? (
        <div role="status" className="rounded-[var(--radius-control)] bg-canvas p-4 text-sm text-ink-muted">
          {f.loading}
        </div>
      ) : null}

      {phase === 'error' ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-semibold text-danger">{f.errorTitle}</p>
            <p className="text-xs leading-relaxed text-ink">{f.errorDescription}</p>
          </div>
          <Button type="button" variant="outline" data-facts-action="retry" className="min-h-11" onClick={onRetryLoad}>
            {f.retry}
          </Button>
        </div>
      ) : null}

      {phase === 'ready' ? (
        <>
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <Progress
              state={highAllClear ? 'complete' : 'active'}
              value={progressValue}
              max={100}
              label={f.progressLabel}
              valueText={effectiveTotalHigh === 0 ? '0 / 0' : `${resolvedHigh} / ${effectiveTotalHigh}`}
              hint={highAllClear ? (grouped.pendingEvidence.length > 0 ? f.progressReadyEvidenceHint : f.progressReadyHint) : f.progressPendingHint}
            />
          </div>

          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <dt className="text-xs font-medium text-ink-muted">{f.counts.pendingHigh}</dt>
              <dd className={`mt-1 text-lg font-semibold tabular-nums ${highAllClear ? 'text-ok' : 'text-warn'}`}>{grouped.pendingHighRiskCount}</dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <dt className="text-xs font-medium text-ink-muted">{f.counts.pendingStandard}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-ink">{grouped.pendingStandardRiskCount}</dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <dt className="text-xs font-medium text-ink-muted">{f.counts.confirmedActive}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-ok">{grouped.confirmedCount}</dd>
            </div>
          </dl>

          {confirmSuccessNotice ? (
            <p role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-4 py-2.5 text-xs font-medium text-ok">
              {confirmSuccessNotice}
            </p>
          ) : null}

          {confirmError ? (
            <div
              role="alert"
              data-fact-confirm-error={confirmError.reason}
              className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger"
            >
              <span className="min-w-0 flex-1 leading-relaxed">{f.errors[confirmError.reason]}</span>
              {confirmError.reason === 'login' ? (
                <Link href="/login" className="inline-flex min-h-11 items-center px-2 font-medium text-brand underline">
                  {f.errors.login}
                </Link>
              ) : (
                <Button asChild variant="outline" className="min-h-11">
                  <Link href="/facts">{copy.openFactLedger}</Link>
                </Button>
              )}
            </div>
          ) : null}

          {/* 分组 1：高风险候选事实（必选门禁） */}
          <div data-fact-risk-group="HIGH" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-canvas p-4">
            <div className="space-y-1">
              <h3 className="type-h3 text-ink">{f.highGroupTitle}</h3>
              <p className="text-xs text-ink-muted">{f.highGroupDesc}</p>
            </div>

            {grouped.pendingHighRisk.length === 0 ? (
              <p role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok">
                {grouped.pendingEvidence.length > 0 ? f.highGroupClearEvidence : f.highGroupClear}
              </p>
            ) : (
              <ul className="space-y-2.5">
                {grouped.pendingHighRisk.map((fact) => {
                  const isBusy = confirmingDisplayRef === fact.displayRef
                  return (
                    <li
                      key={fact.id}
                      data-fact-row={fact.displayRef}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-warn-soft px-2 py-0.5 text-xs font-semibold text-warn">{f.riskBadges.HIGH}</span>
                          <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">{f.subjectTypes[fact.subjectCategory]}</span>
                          <span className="font-mono text-xs text-ink-subtle">{fact.displayRef}</span>
                          {fact.subjectLabel ? <span className="text-xs font-medium text-ink">{fact.subjectLabel}</span> : null}
                        </div>
                        <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                          {fact.attributeLabel}: <span className="font-normal text-ink">{shownFactValue(fact.valueDisplay, locale)}</span>
                        </p>
                        {fact.validUntil ? (
                          <p className="text-xs text-ink-muted">
                            {f.validUntilPrefix}
                            {fact.validUntil}
                          </p>
                        ) : null}
                      </div>

                      {fact.lacksEvidence ? (
                        <Link href={evidenceHref(fact.id)} className="inline-flex min-h-11 items-center text-xs font-medium text-brand underline">
                          {f.addEvidence}
                        </Link>
                      ) : null}

                      <Button
                        type="button"
                        data-fact-confirm-btn={fact.displayRef}
                        disabled={confirmingDisplayRef !== null}
                        aria-busy={isBusy}
                        className="min-h-11 shrink-0"
                        onClick={() => onConfirmFact(fact)}
                      >
                        {isBusy ? f.confirmingBtn : f.confirmBtn}
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {grouped.pendingEvidence.length > 0 ? (
            <div data-fact-risk-group="EVIDENCE" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-canvas p-4">
              <div className="space-y-1">
                <h3 className="type-h3 text-ink">{f.evidenceGroupTitle}</h3>
                <p className="text-xs text-ink-muted">{f.evidenceGroupDesc}</p>
              </div>
              <ul className="space-y-2.5">
                {grouped.pendingEvidence.map((fact) => (
                  <li
                    key={fact.id}
                    data-fact-row={fact.displayRef}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">{f.subjectTypes[fact.subjectCategory]}</span>
                        <span className="font-mono text-xs text-ink-subtle">{fact.displayRef}</span>
                        {fact.subjectLabel ? <span className="text-xs font-medium text-ink">{fact.subjectLabel}</span> : null}
                      </div>
                      <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                        {fact.attributeLabel}: <span className="font-normal text-ink">{shownFactValue(fact.valueDisplay, locale)}</span>
                      </p>
                    </div>
                    <Button asChild variant="outline" className="min-h-11 shrink-0">
                      <Link href={evidenceHref(fact.id)}>{f.addEvidence}</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* 分组 2：常规候选事实（非阻塞） */}
          <div data-fact-risk-group="STANDARD" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="space-y-1">
              <h3 className="type-h3 text-ink">{f.standardGroupTitle}</h3>
              <p className="text-xs text-ink-muted">{f.standardGroupDesc}</p>
            </div>

            {grouped.pendingStandardRisk.length === 0 ? (
              <p className="rounded-[var(--radius-control)] bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted">{f.standardGroupClear}</p>
            ) : (
              <ul className="space-y-2.5">
                {grouped.pendingStandardRisk.map((fact) => {
                  const isBusy = confirmingDisplayRef === fact.displayRef
                  return (
                    <li
                      key={fact.id}
                      data-fact-row={fact.displayRef}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted">{f.riskBadges.STANDARD}</span>
                          <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">{f.subjectTypes[fact.subjectCategory]}</span>
                          <span className="font-mono text-xs text-ink-subtle">{fact.displayRef}</span>
                          {fact.subjectLabel ? <span className="text-xs font-medium text-ink">{fact.subjectLabel}</span> : null}
                        </div>
                        <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                          {fact.attributeLabel}: <span className="font-normal text-ink">{shownFactValue(fact.valueDisplay, locale)}</span>
                        </p>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        data-fact-confirm-btn={fact.displayRef}
                        disabled={confirmingDisplayRef !== null}
                        aria-busy={isBusy}
                        className="min-h-11 shrink-0"
                        onClick={() => onConfirmFact(fact)}
                      >
                        {isBusy ? f.confirmingBtn : f.confirmBtn}
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </>
      ) : null}
    </section>
  )
}
