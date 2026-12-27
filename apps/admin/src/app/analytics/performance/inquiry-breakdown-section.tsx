import type { Breakdown, BreakdownRow } from '@/server/analytics-measurements'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const ORDER: readonly Breakdown[] = ['channel', 'country', 'landing']

// G2-02: 询盘按渠道、国家、落地页拆分；没有记录的值单列一行，不并入其他值。
export function InquiryBreakdownSection({ locale, breakdowns }: { locale: string; breakdowns: Record<Breakdown, readonly BreakdownRow[]> }) {
  const copy = (locale === 'en' ? en : zhCN).breakdown
  const channels: Record<string, string> = copy.channels
  const regions = new Intl.DisplayNames([locale], { type: 'region' })
  const label = (by: Breakdown, key: string | null) => {
    if (key === null) return copy.notRecorded
    if (by === 'channel') return channels[key] ?? key
    return by === 'country' ? (regions.of(key) ?? key) : key
  }
  return (
    <section
      aria-labelledby="inquiry-breakdown-heading"
      data-inquiry-breakdown
      className="mt-5 max-w-6xl rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <h2 id="inquiry-breakdown-heading" className="text-base font-medium">
        {copy.title}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{copy.scope}</p>
      {breakdowns.channel.length === 0 ? (
        <p className="mt-3 text-sm text-ink-muted">{copy.empty}</p>
      ) : (
        <div className="mt-3 grid gap-5 lg:grid-cols-3">
          {ORDER.map((by) => (
            <table key={by} data-breakdown={by} className="w-full min-w-0 self-start text-sm">
              <thead>
                <tr className="border-b border-line text-ink-muted">
                  <th scope="col" className="py-2 text-left font-medium">
                    {copy.by[by]}
                  </th>
                  <th scope="col" className="py-2 pl-2 text-right font-medium">
                    {copy.inquiriesColumn}
                  </th>
                  <th scope="col" className="py-2 pl-2 text-right font-medium">
                    {copy.wonColumn}
                  </th>
                </tr>
              </thead>
              <tbody>
                {breakdowns[by].map((row) => (
                  <tr key={row.key ?? ''} className="border-b border-line last:border-0">
                    <th scope="row" className="py-2 text-left font-normal [overflow-wrap:anywhere]">
                      {label(by, row.key)}
                    </th>
                    <td className="py-2 pl-2 text-right tabular-nums">{row.inquiries}</td>
                    <td className="py-2 pl-2 text-right tabular-nums">{row.won}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      )}
    </section>
  )
}
