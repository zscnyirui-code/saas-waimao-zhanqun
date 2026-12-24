import Link from 'next/link'
import type { SuggestionKey, WeeklySuggestion } from '@/server/weekly-suggestions'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const HREFS: Record<SuggestionKey, string> = {
  slowReplies: '/inquiries',
  visitsNoInquiry: '/site/pages/live',
  quotesWaiting: '/quotes',
  productsNoImage: '/products',
  productsNoPrice: '/products/variants',
}

// G4-03: 至多三条建议，每条写明依据；不足三条时明说是数据只支持这些。
export function WeeklySuggestionsSection({ locale, suggestions }: { locale: string; suggestions: readonly WeeklySuggestion[] }) {
  const copy = (locale === 'en' ? en : zhCN).suggestions
  const fill = (text: string, s: WeeklySuggestion) => text.replace('{value}', String(s.value)).replace('{total}', String(s.total))
  return (
    <section
      aria-labelledby="weekly-suggestions-heading"
      data-weekly-suggestions
      className="mt-5 max-w-6xl rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <h2 id="weekly-suggestions-heading" className="text-base font-medium">
        {copy.title}
      </h2>
      {suggestions.length > 0 && (
        <ol className="mt-2 divide-y divide-line">
          {suggestions.map((s) => (
            <li key={s.key} data-weekly-suggestion={s.key} className="py-3 text-sm">
              <p className="font-medium">{copy.items[s.key].advice}</p>
              <p className="mt-1 text-ink-muted">{fill(copy.items[s.key].basis, s)}</p>
              <Link href={HREFS[s.key]} className="ui-interactive inline-flex min-h-11 items-center text-brand underline">
                {copy.items[s.key].action}
              </Link>
            </li>
          ))}
        </ol>
      )}
      {suggestions.length < 3 && <p className="mt-2 text-sm text-ink-muted">{suggestions.length === 0 ? copy.none : copy.fewer}</p>}
    </section>
  )
}
