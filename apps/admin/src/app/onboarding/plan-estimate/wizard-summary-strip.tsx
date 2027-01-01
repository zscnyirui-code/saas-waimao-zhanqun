'use client'

import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import type enMessages from './messages.en.json'
import { type OnboardingThemeKey, type PanelPhase, THEME_KEYS, type WizardSummaryViewModel } from './plan-estimate-model'

type Messages = typeof enMessages

export interface WizardSummaryStripProps {
  readonly copy: Messages
  readonly phase: PanelPhase
  readonly summary: WizardSummaryViewModel | null
  readonly selectedTheme: OnboardingThemeKey | null
  readonly onSelectTheme: (theme: OnboardingThemeKey) => void
  readonly onRetry: () => void
}

export function WizardSummaryStrip({ copy, phase, summary, selectedTheme, onSelectTheme, onRetry }: WizardSummaryStripProps) {
  const s = copy.summary

  return (
    <section
      data-plan-estimate-card="summary"
      data-summary-state={phase}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      {/* 顶部步骤条 */}
      <div className="border-b border-line pb-4">
        <Stepper aria-label={copy.stepper.ariaLabel}>
          <StepperItem step={1} label={copy.stepper.step1} state="done" />
          <StepperItem step={2} label={copy.stepper.step2} state="done" />
          <StepperItem step={3} label={copy.stepper.step3} state="current" />
          <StepperItem step={4} label={copy.stepper.step4} state="upcoming" />
        </Stepper>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{s.badge}</span>
          <h2 className="type-h2 text-ink">{s.title}</h2>
          <p className="text-sm text-ink-muted">{s.description}</p>
        </div>
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/onboarding">{s.editInWizard}</Link>
        </Button>
      </div>

      {phase === 'loading' ? (
        <p role="status" className="rounded-[var(--radius-control)] bg-canvas px-4 py-3 text-sm text-ink-muted">
          {s.loading}
        </p>
      ) : null}

      {phase === 'error' ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-semibold text-ink">{s.errorTitle}</p>
            <p className="text-xs text-ink-muted">{s.errorDescription}</p>
          </div>
          <Button type="button" variant="outline" data-summary-action="retry" className="min-h-11" onClick={onRetry}>
            {s.retry}
          </Button>
        </div>
      ) : null}

      {phase === 'ready' && summary ? (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <dt className="text-xs font-medium text-ink-muted">{s.industryLabel}</dt>
            <dd className="space-y-1">
              <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{summary.industryLabel ?? s.industryUnset}</p>
              <span className="inline-flex rounded-full bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">{s.businessModels[summary.businessModel]}</span>
            </dd>
          </div>

          <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <dt className="text-xs font-medium text-ink-muted">{s.marketsLabel}</dt>
            <dd className="flex flex-wrap gap-1.5">
              {summary.targetMarkets.length > 0 ? (
                summary.targetMarkets.map((code) => (
                  <span key={code} className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                    {code}
                  </span>
                ))
              ) : (
                <span className="text-xs text-ink-muted">{s.marketsUnset}</span>
              )}
            </dd>
          </div>

          <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <dt className="text-xs font-medium text-ink-muted">{s.localesLabel}</dt>
            <dd className="flex flex-wrap gap-1.5">
              {summary.siteLocales.length > 0 ? (
                summary.siteLocales.map((loc) => {
                  const isPrimary = loc === summary.defaultLocale
                  return (
                    <span
                      key={loc}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        isPrimary ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink'
                      }`}
                    >
                      <span>{loc}</span>
                      {isPrimary ? <span className="text-xs">({s.primaryLocaleTag})</span> : null}
                    </span>
                  )
                })
              ) : (
                <span className="text-xs text-ink-muted">{s.localesUnset}</span>
              )}
            </dd>
          </div>

          <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <dt className="text-xs font-medium text-ink-muted">{s.checkpointLabel}</dt>
            <dd className="space-y-1">
              <p className="text-sm font-semibold text-ink">{s.checkpoints[summary.checkpoint]}</p>
              {selectedTheme ? <p className="text-xs text-ink-muted">{s.themes[selectedTheme].name}</p> : null}
            </dd>
          </div>
        </dl>
      ) : null}

      {/* 主题风格选型汇总切换 */}
      <div className="space-y-2 border-t border-line pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-medium text-ink">{s.themeLabel}</h3>
          <p className="text-xs text-ink-muted">{s.themeHint}</p>
        </div>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
          {THEME_KEYS.map((themeKey) => {
            const active = selectedTheme === themeKey
            const themeCopy = s.themes[themeKey]
            return (
              <button
                key={themeKey}
                type="button"
                data-theme-choice={themeKey}
                aria-pressed={active}
                onClick={() => onSelectTheme(themeKey)}
                className="ui-interactive flex min-h-11 flex-col items-start gap-1 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-left hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft"
              >
                <span className="text-sm font-semibold text-ink">{themeCopy.name}</span>
                <span className="text-xs text-ink-muted">{themeCopy.desc}</span>
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}
