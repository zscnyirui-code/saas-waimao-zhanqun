import Link from 'next/link'
import type { ApprovalQuoteDetail } from './automation-approvals-model'
import type zhCN from './messages.zh-CN.json'

/** What approving a quote would issue. `brief` is the confirm dialog: no item lines and no link. */
export function ApprovalQuoteFacts({
  copy,
  quote,
  brief = false,
}: {
  readonly copy: typeof zhCN
  readonly quote: ApprovalQuoteDetail
  readonly brief?: boolean
}) {
  const t = copy.queue.quote
  const rows: readonly (readonly [string, string])[] = [
    [t.buyer, quote.buyer ?? t.notSet],
    [t.number, quote.number ?? t.draftNumber],
    [t.items, t.itemCount.replace('{count}', String(quote.lineCount))],
    [t.total, quote.total],
    [t.term, quote.term ?? t.notSet],
    [t.validity, quote.validUntil ?? t.validityDefault],
    [t.payment, quote.paymentTerms ?? t.notSet],
  ]
  return (
    <div data-approval-quote="" className="rounded-[var(--radius-control)] border border-line bg-surface p-3 type-body text-ink [overflow-wrap:anywhere]">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="type-caption text-ink-muted">{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {brief ? null : (
        <>
          <ul className="mt-2 space-y-1 border-t border-line pt-2">
            {quote.lines.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two items can read the same and the list never reorders
              <li key={index}>{line}</li>
            ))}
          </ul>
          {quote.lineCount > quote.lines.length ? (
            <p className="type-caption text-ink-muted">{t.more.replace('{count}', String(quote.lineCount - quote.lines.length))}</p>
          ) : null}
          <Link href={quote.href} className="inline-flex min-h-11 items-center text-brand underline">
            {t.open}
          </Link>
        </>
      )}
    </div>
  )
}
