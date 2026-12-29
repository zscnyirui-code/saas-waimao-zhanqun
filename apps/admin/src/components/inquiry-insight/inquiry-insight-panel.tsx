import type { InquiryInsight } from '@platform/crm-inquiries/inquiry-insight'
import en from './en.json'
import regionNames from './region-names.json'
import zhCN from './zh-CN.json'

const TIER_CLASS = {
  HIGH_INTENT: 'border-brand bg-brand-soft text-brand',
  NORMAL: 'border-line bg-canvas text-ink-muted',
  SUSPICIOUS: 'border-warn bg-warn-soft text-warn',
} as const

// Server and browser carry different ICU data, so a region is named from one list (CLDR long names) on both sides.
function regionName(locale: string, code: string): string {
  const names: Readonly<Record<string, string>> = regionNames[locale === 'en' ? 'en' : 'zh-CN']
  return names[code] ?? code
}

function languageName(locale: string, code: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

/** D1-09 / D1-10: quality level with its reasons, and what was worked out about the buyer. */
export function InquiryInsightPanel({ insight, locale }: { insight: InquiryInsight; locale: string }) {
  const copy = locale === 'en' ? en : zhCN
  const rows: ReadonlyArray<readonly [string, string]> = [
    [copy.website, insight.companyWebsite ?? copy.none],
    [copy.country, insight.country ? regionName(locale, insight.country) : copy.none],
    [copy.language, insight.language ? languageName(locale, insight.language) : copy.none],
    [copy.timeZone, insight.timeZone ?? (insight.severalTimeZones ? copy.severalZones : copy.none)],
  ]
  return (
    <section data-inquiry-insight={insight.tier} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-4 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-ink-muted">{copy.quality}</span>
        <span className={`rounded-[var(--radius-pill)] border px-3 py-1 font-medium ${TIER_CLASS[insight.tier]}`}>{copy.tiers[insight.tier]}</span>
      </p>
      {insight.reasons.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-ink">
          {insight.reasons.map((reason) => (
            <li key={reason.code} className="break-words">
              {copy.reasons[reason.code]}
              {reason.value ? `${copy.separator}${reason.code === 'target_market' ? regionName(locale, reason.value) : reason.value}` : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-ink-muted">{copy.noReasons}</p>
      )}
      <dl className="divide-y divide-line">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="min-w-0 break-all font-medium text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
