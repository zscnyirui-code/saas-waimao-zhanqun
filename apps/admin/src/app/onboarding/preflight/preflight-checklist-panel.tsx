'use client'

import Link from 'next/link'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import type enMessages from './messages.en.json'
import {
  type PillarCheckStatus,
  PREFLIGHT_PILLAR_KEYS,
  type PreflightChecklistEvaluation,
  type PreflightPillarKey,
  type RemediationHref,
} from './preflight-done-model'

type PreflightCopy = typeof enMessages

export type PublishErrorKind = 'validation_failed' | 'server_failed' | 'forbidden'

export interface PreflightChecklistPanelProps {
  readonly copy: PreflightCopy
  readonly evaluation: PreflightChecklistEvaluation
  readonly isRechecking: boolean
  readonly isPublishing: boolean
  readonly publishError: PublishErrorKind | null
  readonly onRecheck: () => void
  readonly onPublish: () => void
}

function statusPillClasses(status: PillarCheckStatus): string {
  switch (status) {
    case 'pass':
      return 'bg-ok-soft text-ok'
    case 'warning':
      return 'bg-warn-soft text-warn'
    case 'blocked':
    case 'error':
      return 'bg-danger-soft text-danger'
    default:
      return 'bg-surface-muted text-ink-muted'
  }
}

function resolvePillarDetail(copy: PreflightCopy, key: PreflightPillarKey, status: PillarCheckStatus, activeCustomDomainHostname: string | null): string {
  if (key === 'domain') {
    const d = copy.checklist.pillars.domain
    if (status === 'pass') {
      return activeCustomDomainHostname ? `${d.passCustomDetail} (${activeCustomDomainHostname})` : d.passSubdomainDetail
    }
    if (status === 'warning') return d.warningDetail
    if (status === 'blocked') return d.blockedDetail
    if (status === 'error') return d.errorDetail
    return d.loadingDetail
  }

  const p = copy.checklist.pillars[key]
  if (status === 'pass') return p.passDetail
  if (status === 'warning') return p.warningDetail
  if (status === 'blocked') return p.blockedDetail
  if (status === 'error') return p.errorDetail
  return p.loadingDetail
}

// Where the blocker is actually cleared, shown ahead of the related settings page.
const CLEARING_PAGES: Readonly<Record<string, RemediationHref>> = {
  LEGAL_AGREEMENT_PENDING: '/legal-hold?next=/onboarding/preflight',
  CONTACT_INQUIRY_UNCONFIGURED: '/editor/form-designer',
}

// The form designer offers the way back only when it was opened from here
const withReturn = (href: RemediationHref): string => (href === '/editor/form-designer' ? `${href}?next=/onboarding/preflight` : href)

// said in words by the message: the code would mean nothing to a merchant
const WORDED_CODES: ReadonlySet<string> = new Set(['unchecked_certification_claim', 'certification_mention'])

function resolveFixLabel(copy: PreflightCopy, href: RemediationHref): string {
  if (href.startsWith('/editor?')) return copy.checklist.qahold.fixEditor
  if (href === '/products/catalog') return copy.checklist.qahold.fixProducts
  if (href.startsWith('/facts?')) return copy.checklist.qahold.fixFacts
  if (href.startsWith('/products/new-sku?')) return copy.checklist.qahold.fixProductTexts
  switch (href) {
    case '/legal-hold?next=/onboarding/preflight':
      return copy.checklist.signAgreements
    case '/editor/form-designer':
      return copy.checklist.setUpForm
    case '/facts':
      return copy.checklist.qahold.fixFacts
    case '/editor':
      return copy.checklist.qahold.fixEditor
    case '/site/domains':
      return copy.checklist.qahold.fixDomains
    case '/site/languages':
      return copy.checklist.qahold.fixLanguages
    case '/settings/ai/consent':
      return copy.checklist.qahold.fixConsent
    case '/settings':
      return copy.checklist.qahold.fixSettings
    case '/seo':
      return copy.checklist.qahold.fixSeo
    default:
      return copy.checklist.qahold.fixEditor
  }
}

export function PreflightChecklistPanel({ copy, evaluation, isRechecking, isPublishing, publishError, onRecheck, onPublish }: PreflightChecklistPanelProps) {
  const headingId = useId()
  const publishHintId = useId()

  return (
    <section
      data-preflight-card="w10"
      data-checklist-state={evaluation.overallState}
      aria-labelledby={headingId}
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="type-caption font-medium text-brand">{copy.checklist.stepBadge}</p>
          <h2 id={headingId} className="type-h2 text-ink">
            {copy.checklist.title}
          </h2>
          <p className="type-body text-ink-muted">{copy.checklist.description}</p>
        </div>

        <Button
          type="button"
          variant="outline"
          data-preflight-action="retry-checklist"
          disabled={isRechecking || isPublishing}
          onClick={onRecheck}
          className="ui-press-outline min-h-11"
        >
          {isRechecking ? copy.checklist.recheckingButton : copy.checklist.recheckButton}
        </Button>
      </div>

      {evaluation.overallState === 'error' ? (
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <p className="text-sm font-semibold text-danger">{copy.checklist.loadErrorTitle}</p>
          <p className="text-xs leading-relaxed text-ink">{copy.checklist.loadErrorBody}</p>
        </div>
      ) : null}

      {/* 四项必检柱卡片网格 */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {PREFLIGHT_PILLAR_KEYS.map((pillarKey) => {
          const pillar = evaluation.pillars[pillarKey]
          const pillarCopy = copy.checklist.pillars[pillarKey]
          const detailText = pillar.note ?? resolvePillarDetail(copy, pillarKey, pillar.status, pillar.activeCustomDomainHostname)

          return (
            <article
              key={pillarKey}
              data-preflight-pillar={pillarKey}
              data-pillar-status={pillar.status}
              className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">{pillarCopy.title}</h3>
                  <span
                    className={`inline-flex items-center rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${statusPillClasses(pillar.status)}`}
                  >
                    {pillar.status === 'pass' ? copy.checklist.statusLabels.passedStatus : copy.checklist.statusLabels[pillar.status]}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{detailText}</p>
              </div>

              <div>
                <Link
                  href={withReturn(pillar.manageHref)}
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {pillarCopy.manageLabel}
                </Link>
              </div>
            </article>
          )
        })}
      </div>

      {/* qahold 阻断项清单与直达修复链接 */}
      {evaluation.overallState === 'qahold' && evaluation.blockers.length > 0 ? (
        <div data-qahold-panel="blockers" className="space-y-4 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <div className="space-y-1">
            <p className="type-caption font-semibold text-danger">{copy.checklist.qahold.badge}</p>
            <h3 className="text-base font-semibold text-ink">{copy.checklist.qahold.title}</h3>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.checklist.qahold.description}</p>
          </div>

          <ul className="space-y-3">
            {evaluation.blockers.map((blocker) => {
              const clearingHref = CLEARING_PAGES[blocker.code]
              return (
                <li
                  key={blocker.slotKey}
                  data-qahold-blocker={blocker.code}
                  className="flex flex-col justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-danger-soft px-2 py-0.5 text-xs font-semibold text-danger">
                        {copy.checklist.qahold.severityBlocker}
                      </span>
                      {WORDED_CODES.has(blocker.code) ? null : <code className="font-mono text-xs text-ink">{blocker.code}</code>}
                      {blocker.location ? (
                        <span className="text-xs text-ink-muted">
                          {copy.checklist.qahold.locationLabel} <code className="font-mono">{blocker.location}</code>
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm text-ink">{blocker.message}</p>
                  </div>

                  <div className="shrink-0">
                    {clearingHref ? (
                      <Link
                        href={withReturn(clearingHref)}
                        className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 text-xs font-semibold text-brand hover:bg-surface-hover"
                      >
                        <span>{resolveFixLabel(copy, clearingHref)}</span>
                      </Link>
                    ) : null}
                    <Link
                      href={withReturn(blocker.fixHref)}
                      data-qahold-fix-link={blocker.fixHref}
                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 text-xs font-semibold text-brand hover:bg-surface-hover"
                    >
                      <span>{resolveFixLabel(copy, blocker.fixHref)}</span>
                      {WORDED_CODES.has(blocker.code) ? null : <span className="sr-only"> ({blocker.code})</span>}
                    </Link>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      {/* 非阻断优化提示 */}
      {evaluation.warnings.length > 0 ? (
        <div className="space-y-2.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <h3 className="text-sm font-semibold text-warn">{copy.checklist.warningsTitle}</h3>
          <ul className="space-y-2">
            {evaluation.warnings.map((warn) => (
              <li key={warn.slotKey} className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink [overflow-wrap:anywhere]">
                <span>
                  {WORDED_CODES.has(warn.code) ? null : <code className="mr-1.5 font-mono font-medium">{warn.code}</code>}
                  {warn.message}
                </span>
                <Link
                  href={withReturn(warn.fixHref)}
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {resolveFixLabel(copy, warn.fixHref)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 发布请求失败告警 */}
      {publishError !== null ? (
        <div
          data-publish-error={publishError}
          role="alert"
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm font-medium text-danger"
        >
          {publishError === 'validation_failed'
            ? copy.checklist.publishValidationFailedAlert
            : publishError === 'forbidden'
              ? copy.checklist.publishForbiddenAlert
              : copy.checklist.publishServerFailedAlert}
        </div>
      ) : null}

      {/* 受控发布执行操作栏 */}
      <div className="flex flex-col justify-between gap-3 border-t border-line pt-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-sm font-semibold text-ink">{copy.checklist.publishBarTitle}</h3>
          <p id={publishHintId} className="text-xs text-ink-muted">
            {evaluation.canPublish ? copy.checklist.publishReadyHint : copy.checklist.publishBlockedHint}
          </p>
        </div>

        <Button
          type="button"
          variant="default"
          data-preflight-action="publish"
          aria-describedby={publishHintId}
          disabled={!evaluation.canPublish || isPublishing}
          onClick={onPublish}
          className="ui-press-primary min-h-11 shrink-0"
        >
          {isPublishing ? copy.checklist.publishingButton : copy.checklist.publishButton}
        </Button>
      </div>
    </section>
  )
}
