'use client'

import Link from 'next/link'
import { Button } from '@/components/ui/button'
import type enMessages from './messages.en.json'
import type { OnboardingResumeSessionView, ResumeErrorReason, ResumePanelPhase } from './resume-import-model'

type ResumeImportCopy = typeof enMessages

export interface ResumeCheckpointCardProps {
  readonly copy: ResumeImportCopy
  readonly phase: ResumePanelPhase
  readonly session: OnboardingResumeSessionView | null
  readonly errorReason: ResumeErrorReason | null
  readonly localJumpAnnouncement: string | null
  readonly onRefresh: () => void
  readonly onJumpToSavedStep: (session: OnboardingResumeSessionView) => void
}

export function ResumeCheckpointCard({ copy, phase, session, errorReason, localJumpAnnouncement, onRefresh, onJumpToSavedStep }: ResumeCheckpointCardProps) {
  const t = copy.resume

  return (
    <section
      data-resume-panel=""
      data-resume-phase={phase}
      aria-labelledby="onboarding-resume-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{t.badge}</span>
          <h2 id="onboarding-resume-heading" className="type-h2 text-ink">
            {t.heading}
          </h2>
          <p className="type-body text-ink-muted">{t.description}</p>
        </div>

        <Button
          type="button"
          variant="outline"
          data-resume-action="refresh"
          disabled={phase === 'loading'}
          onClick={onRefresh}
          className="ui-press-outline min-h-11 shrink-0"
        >
          {t.refreshAction}
        </Button>
      </div>

      {phase === 'loading' ? (
        <div className="flex items-center gap-2.5 rounded-[var(--radius-control)] bg-canvas p-3.5 text-sm text-ink-muted">
          <progress aria-label={t.loading} className="h-2 w-28 accent-brand" />
          <span>{t.loading}</span>
        </div>
      ) : null}

      {phase === 'error' ? (
        <div
          role="alert"
          data-resume-alert=""
          className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          <p className="font-medium [overflow-wrap:anywhere]">
            {errorReason === 'login' ? t.errors.login : errorReason === 'forbidden' ? t.errors.forbidden : t.errors.failed}
          </p>
          {errorReason === 'login' ? (
            <div>
              <Link
                href="/login"
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 text-sm font-medium text-brand underline hover:bg-surface-hover"
              >
                {t.errors.loginLink}
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}

      {phase === 'ready' && session ? (
        <div className="space-y-4">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <dt className="text-xs text-ink-muted">{t.savedStepLabel}</dt>
              <dd data-resume-current-step={session.currentStep} className="mt-1 text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                {t.steps[session.currentStep]}
              </dd>
            </div>

            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <dt className="text-xs text-ink-muted">{t.stepProgressLabel}</dt>
              <dd className="mt-1 flex items-center gap-2 text-sm font-semibold tabular-nums text-ink">
                <span>
                  {session.stepIndexOneBased} / {session.totalSteps}
                </span>
                <span
                  className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                    session.status === 'COMPLETED' ? 'bg-ok-soft text-ok' : 'bg-brand-soft text-brand'
                  }`}
                >
                  {session.status === 'COMPLETED' ? t.statusCompleted : t.statusInProgress}
                </span>
              </dd>
            </div>

            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <dt className="text-xs text-ink-muted">{t.completedCountLabel}</dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">
                {session.completedSteps.length} / {session.totalSteps}
              </dd>
            </div>

            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <dt className="text-xs text-ink-muted">{t.updatedAtLabel}</dt>
              <dd data-resume-updated-at="" className="mt-1 text-sm font-medium tabular-nums text-ink [overflow-wrap:anywhere]">
                {session.updatedAtFormatted ?? t.updatedAtNotReported}
              </dd>
            </div>
          </dl>

          <progress
            aria-label={t.stepProgressLabel}
            value={session.stepIndexOneBased}
            max={session.totalSteps}
            className="h-2 w-full overflow-hidden rounded-full accent-brand"
          />

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
            <p className="min-w-0 text-xs text-ink-muted [overflow-wrap:anywhere]">
              {t.targetRouteLabel}: <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-ink">{session.resumeTargetHref}</code>
            </p>

            <Button
              type="button"
              variant="default"
              data-resume-action="jump"
              data-resume-target={session.resumeTargetHref}
              onClick={() => onJumpToSavedStep(session)}
              className="ui-press-primary min-h-11"
            >
              {session.isCurrentRouteTarget ? t.alreadyHereAction : t.jumpAction}
            </Button>
          </div>

          {localJumpAnnouncement ? (
            <p role="status" className="rounded-[var(--radius-control)] bg-brand-soft px-3.5 py-2.5 text-xs font-medium text-brand">
              {localJumpAnnouncement}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
