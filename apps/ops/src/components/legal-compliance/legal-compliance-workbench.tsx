'use client'

import Link from 'next/link'
import { ComplianceDataMapRegistryPanel } from './compliance-data-map-panel'
import type { ComplianceRegistryDataset, LegalRequestRecord } from './legal-compliance-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { LegalTakedownEvidencePanel } from './takedown-evidence-panel'

export interface LegalComplianceWorkbenchProps {
  readonly locale: string
  readonly viewState?: 'loading' | 'empty' | 'error' | null
  readonly currentStaffId?: string
  readonly currentStaffRole?: string
  readonly currentStaffDisplayName?: string
  readonly initialCases?: readonly LegalRequestRecord[]
  readonly initialDataset?: ComplianceRegistryDataset
  readonly expectedTotpCode?: string
  readonly nowProvider?: () => number
  readonly onRetryLoad?: () => void
}

export function LegalComplianceWorkbench({
  locale,
  viewState,
  currentStaffId,
  currentStaffRole,
  currentStaffDisplayName,
  initialCases,
  initialDataset,
  expectedTotpCode,
  nowProvider,
  onRetryLoad,
}: LegalComplianceWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy

  if (viewState === 'loading') {
    return (
      <div data-ops-compliance-map-root="" className="space-y-4">
        <section
          data-ops-state="loading"
          aria-busy="true"
          className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs text-ink-muted">
              <progress aria-label={copy.common.loadingLabel} className="h-2 w-28 accent-brand" />
              <span>{copy.common.loadingLabel}</span>
            </div>
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.backToOverview}
            </Link>
          </div>
          <div className="mt-5 space-y-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                data-ops-skeleton=""
                aria-hidden="true"
                className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4"
              >
                <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </section>
      </div>
    )
  }

  if (viewState === 'error') {
    return (
      <div data-ops-compliance-map-root="" className="space-y-4">
        <section data-ops-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-6 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-sm text-danger">
            {copy.common.errorMessage}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-ops-action="retry"
              onClick={() => {
                if (onRetryLoad) {
                  onRetryLoad()
                } else if (typeof window !== 'undefined') {
                  window.location.reload()
                }
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.reload}
            </button>
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.backToOverview}
            </Link>
          </div>
        </section>
      </div>
    )
  }

  if (viewState === 'empty') {
    return (
      <div data-ops-compliance-map-root="" className="space-y-4">
        <section
          data-ops-state="empty"
          className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center shadow-[var(--shadow-card)]"
        >
          <h2 className="text-base font-semibold text-ink">{copy.common.emptyTitle}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{copy.common.emptyBody}</p>
          <div className="mt-5">
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.backToOverview}
            </Link>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div data-ops-compliance-map-root="" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
        <p className="max-w-3xl text-sm text-ink-muted">{copy.page.subtitle}</p>
        <Link
          href="/"
          className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {copy.common.backToOverview}
        </Link>
      </div>

      <LegalTakedownEvidencePanel
        locale={locale}
        currentStaffId={currentStaffId}
        currentStaffRole={currentStaffRole}
        currentStaffDisplayName={currentStaffDisplayName}
        initialCases={initialCases}
        expectedTotpCode={expectedTotpCode}
        nowProvider={nowProvider}
      />

      <ComplianceDataMapRegistryPanel locale={locale} initialDataset={initialDataset} nowProvider={nowProvider} />
    </div>
  )
}
