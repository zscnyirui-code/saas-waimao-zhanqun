import { BUYER_ACTIONS, type BuyerActions } from '@/server/analytics-measurements'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

// G1-01: 买家动作与下载次数。
export function BuyerActionsSection({ locale, actions }: { locale: string; actions: BuyerActions }) {
  const copy = (locale === 'en' ? en : zhCN).actions
  const tables = [
    {
      key: 'types',
      head: [copy.actionColumn, copy.countColumn],
      rows: BUYER_ACTIONS.map((type) => ({ id: type, label: copy.types[type], n: actions.totals[type] })),
    },
    {
      key: 'files',
      head: [copy.fileColumn, copy.downloadsColumn],
      rows: actions.files.map((file) => ({ id: file.fileId, label: file.name ?? copy.unknownFile, n: file.downloads })),
    },
  ].filter((table) => table.rows.length > 0)
  return (
    <section
      aria-labelledby="buyer-actions-heading"
      data-buyer-actions
      className="mt-5 max-w-6xl rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <h2 id="buyer-actions-heading" className="text-base font-medium">
        {copy.title}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{copy.scope}</p>
      <div className="mt-3 grid gap-5 lg:grid-cols-2">
        {tables.map((table) => (
          <table key={table.key} data-actions={table.key} className="w-full min-w-0 self-start text-sm">
            <thead>
              <tr className="border-b border-line text-ink-muted">
                <th scope="col" className="py-2 text-left font-medium">
                  {table.head[0]}
                </th>
                <th scope="col" className="py-2 pl-2 text-right font-medium">
                  {table.head[1]}
                </th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-0">
                  <th scope="row" className="py-2 text-left font-normal [overflow-wrap:anywhere]">
                    {row.label}
                  </th>
                  <td className="py-2 pl-2 text-right tabular-nums">{row.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
    </section>
  )
}
