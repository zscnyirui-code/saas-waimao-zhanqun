import type { ResponseTimeRow } from '@/server/analytics-measurements'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

// G2-04: 首次回复用时分布与各档成交率；分母为 0 时不给百分比。
export function ResponseTimeSection({ locale, rows }: { locale: string; rows: readonly ResponseTimeRow[] }) {
  const copy = (locale === 'en' ? en : zhCN).responseTime
  const total = rows.reduce((sum, row) => sum + row.inquiries, 0)
  return (
    <section
      aria-labelledby="response-time-heading"
      data-response-time
      className="mt-5 max-w-6xl rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <h2 id="response-time-heading" className="text-base font-medium">
        {copy.title}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{copy.scope}</p>
      {total === 0 ? (
        <p className="mt-3 text-sm text-ink-muted">{copy.empty}</p>
      ) : (
        <table className="mt-3 w-full text-sm">
          <thead>
            <tr className="border-b border-line text-ink-muted">
              <th scope="col" className="py-2 text-left font-medium">
                {copy.bucketColumn}
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                {copy.inquiriesColumn}
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                {copy.wonColumn}
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                {copy.rateColumn}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.bucket} data-bucket={row.bucket} className="border-b border-line last:border-0">
                <th scope="row" className="py-2 text-left font-normal">
                  {copy.buckets[row.bucket]}
                </th>
                <td className="py-2 text-right tabular-nums">{row.inquiries}</td>
                <td className="py-2 text-right tabular-nums">{row.won}</td>
                <td className="py-2 text-right tabular-nums">{row.inquiries > 0 ? `${((row.won / row.inquiries) * 100).toFixed(1)}%` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
