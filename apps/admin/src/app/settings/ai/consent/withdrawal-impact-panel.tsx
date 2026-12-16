'use client'

import { Icon } from '@/components/icons'
import type { AiConsentSnapshot } from './ai-consent-model'
import type { AiConsentCopy } from './consent-reader-card'

export interface WithdrawalImpactPanelProps {
  readonly copy: AiConsentCopy
  readonly snapshot: AiConsentSnapshot
}

export function WithdrawalImpactPanel({ copy, snapshot }: WithdrawalImpactPanelProps) {
  const pausedItems = snapshot.impactEntries.filter((entry) => entry.outcome === 'PAUSED_ON_WITHDRAW')
  const unaffectedItems = snapshot.impactEntries.filter((entry) => entry.outcome === 'UNAFFECTED')

  return (
    <section
      data-section="impact-matrix"
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="space-y-1">
        <h2 className="type-h2 text-ink">{copy.impactMatrix.heading}</h2>
        <p className="text-sm text-ink-muted">{copy.impactMatrix.subtitle}</p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-3 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">{copy.impactMatrix.pausedGroupTitle}</h3>
            <span className="rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{copy.impactMatrix.pausedBadge}</span>
          </div>

          <ul data-impact-group="paused" className="space-y-2.5">
            {pausedItems.map((entry) => {
              const itemCopy = copy.impactMatrix.items[entry.id]
              return (
                <li key={entry.id} data-impact-item={entry.id} className="rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                  <div className="flex items-start gap-2.5">
                    <span aria-hidden="true" className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-warn-soft text-warn">
                      <Icon name="clock" size={12} />
                    </span>
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-semibold text-ink">{itemCopy.title}</p>
                      <p className="text-xs leading-relaxed text-ink-muted">{itemCopy.desc}</p>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>

        <div className="space-y-3 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">{copy.impactMatrix.unaffectedGroupTitle}</h3>
            <span className="rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{copy.impactMatrix.unaffectedBadge}</span>
          </div>

          <ul data-impact-group="unaffected" className="space-y-2.5">
            {unaffectedItems.map((entry) => {
              const itemCopy = copy.impactMatrix.items[entry.id]
              return (
                <li key={entry.id} data-impact-item={entry.id} className="rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                  <div className="flex items-start gap-2.5">
                    <span aria-hidden="true" className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok">
                      <Icon name="check" size={12} />
                    </span>
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-semibold text-ink">{itemCopy.title}</p>
                      <p className="text-xs leading-relaxed text-ink-muted">{itemCopy.desc}</p>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </section>
  )
}
