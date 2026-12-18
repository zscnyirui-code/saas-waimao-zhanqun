'use client'

import type { ModelRoutingMessages } from './domestic-consent-gate-card'
import { type QualificationTier, SUPPLIER_QUALIFICATION_TIERS } from './model-routing-overview-model'

export interface SupplierQualificationCardsProps {
  readonly copy: ModelRoutingMessages
}

function tierBadgeStyle(tier: QualificationTier): string {
  switch (tier) {
    case 'A':
      return 'bg-ok-soft text-ok border-ok/30'
    case 'B':
      return 'bg-info-soft text-info border-info/30'
    case 'C':
      return 'bg-warn-soft text-warn border-warn/30'
    case 'D':
      return 'bg-danger-soft text-danger border-danger/30'
  }
}

export function SupplierQualificationCards({ copy }: SupplierQualificationCardsProps) {
  const q = copy.qualifications

  return (
    <section
      data-testid="supplier-qualification-section"
      aria-labelledby="supplier-qualification-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
        <h2 id="supplier-qualification-heading" className="type-h2 text-ink">
          {q.sectionTitle}
        </h2>
        <p className="type-body text-ink-muted">{q.sectionSubtitle}</p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {SUPPLIER_QUALIFICATION_TIERS.map((tier) => {
          const item = q.tiers[tier]
          return (
            <article
              key={tier}
              data-qualification-card={tier}
              className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 [overflow-wrap:anywhere]"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center rounded-[var(--radius-control)] bg-surface px-2.5 py-1 font-mono text-xs font-semibold text-ink">
                    {item.code}
                  </span>
                  <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${tierBadgeStyle(tier)}`}>{item.badge}</span>
                </div>
                <h3 className="type-h3 text-ink">{item.title}</h3>
              </div>

              <dl className="space-y-2.5 border-t border-line pt-3">
                <div>
                  <dt className="type-caption font-medium text-ink-subtle">{q.retentionLabel}</dt>
                  <dd className="mt-0.5 type-body text-ink">{item.retention}</dd>
                </div>
                <div>
                  <dt className="type-caption font-medium text-ink-subtle">{q.ruleLabel}</dt>
                  <dd className="mt-0.5 type-body text-ink">{item.rule}</dd>
                </div>
              </dl>
            </article>
          )
        })}
      </div>
    </section>
  )
}
