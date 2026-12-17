'use client'

import { useId } from 'react'
import { VERIFICATION_CAPABILITY_KEYS, VERIFICATION_TRUST_TIERS, type VerificationMessages, type VerificationTrustTier } from './verification-model'

export interface VerificationTiersTableProps {
  readonly copy: VerificationMessages['tiers']
  readonly currentTier: VerificationTrustTier
}

export function VerificationTiersTable({ copy, currentTier }: VerificationTiersTableProps) {
  const rawId = useId()
  const headingId = `tiers-heading-${rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'sec'}`

  return (
    <section aria-labelledby={headingId} className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <div className="min-w-0 space-y-1">
        <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.sectionTitle}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.sectionSubtitle}</p>
      </div>

      {/* 桌面端语义化对照表格（MWG responsive-table / accessibility：caption + scope="col"/"row"） */}
      <div className="hidden overflow-x-auto rounded-[var(--radius-control)] border border-line md:block">
        <table data-slot="tiers-comparison-table" className="w-full border-collapse text-left">
          <caption className="sr-only">{copy.caption}</caption>
          <thead>
            <tr className="border-b border-line bg-surface-muted">
              <th scope="col" className="px-4 py-3 type-caption font-semibold text-ink-muted">
                {copy.colCapability}
              </th>
              {VERIFICATION_TRUST_TIERS.map((tier) => {
                const isActive = currentTier === tier
                return (
                  <th key={tier} scope="col" className={`px-4 py-3 align-top type-caption font-semibold ${isActive ? 'bg-brand-soft text-brand' : 'text-ink'}`}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{copy.tierHeaders[tier]}</span>
                      {isActive ? (
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-brand px-2 py-0.5 text-xs font-medium text-on-brand">
                          {copy.currentTag}
                        </span>
                      ) : null}
                    </div>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {VERIFICATION_CAPABILITY_KEYS.map((capKey) => {
              const row = copy.rows[capKey]
              return (
                <tr key={capKey}>
                  <th scope="row" className="bg-surface px-4 py-3.5 align-top type-body-strong text-ink [overflow-wrap:anywhere]">
                    {row.label}
                  </th>
                  {VERIFICATION_TRUST_TIERS.map((tier) => {
                    const isActive = currentTier === tier
                    return (
                      <td
                        key={`${capKey}-${tier}`}
                        className={`px-4 py-3.5 align-top type-body [overflow-wrap:anywhere] ${
                          isActive ? 'bg-brand-soft/40 text-ink font-medium' : 'text-ink-muted'
                        }`}
                      >
                        {row[tier]}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* 390px 移动端堆叠卡片视图（零横向滚动、零溢出） */}
      <div data-slot="tiers-mobile-cards" className="grid grid-cols-1 gap-3 md:hidden">
        {VERIFICATION_TRUST_TIERS.map((tier) => {
          const isActive = currentTier === tier
          return (
            <article
              key={tier}
              data-slot="tier-mobile-card"
              data-tier={tier}
              data-tier-active={isActive ? 'true' : 'false'}
              className={`min-w-0 space-y-3 rounded-[var(--radius-control)] border p-4 ${
                isActive ? 'border-brand bg-brand-soft/30' : 'border-line bg-surface-muted/40'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.tierHeaders[tier]}</h3>
                {isActive ? (
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-brand px-2.5 py-0.5 text-xs font-medium text-on-brand">{copy.currentTag}</span>
                ) : null}
              </div>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.tierSummaries[tier]}</p>
              <dl className="divide-y divide-line border-t border-line pt-2">
                {VERIFICATION_CAPABILITY_KEYS.map((capKey) => {
                  const row = copy.rows[capKey]
                  return (
                    <div key={`${tier}-${capKey}`} className="min-w-0 space-y-1 py-2">
                      <dt className="type-caption font-semibold text-ink">{row.label}</dt>
                      <dd className="type-body text-ink-muted [overflow-wrap:anywhere]">{row[tier]}</dd>
                    </div>
                  )
                })}
              </dl>
            </article>
          )
        })}
      </div>
    </section>
  )
}
