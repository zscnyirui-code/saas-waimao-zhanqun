import Link from 'next/link'
import type { ApprovalQuoteDetail } from './automation-approvals-model'
import type zhCN from './messages.zh-CN.json'

/** What approving a quote would issue. `brief` is the confirm dialog: buyer, item count, money, validity and terms of payment. */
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
  const count = [t.items, (quote.lineCount === 1 ? t.itemCountOne : t.itemCount).replace('{count}', String(quote.lineCount))] as const
  const total = [t.total, quote.total] as const
  const validity = [t.validity, quote.validUntil ? `${quote.validUntil}${quote.expired ? ` (${t.expired})` : ''}` : t.validityDefault] as const
  const buyer = [t.buyer, quote.buyer ?? t.notSet] as const
  const freight = quote.freight ? [[t.freight, quote.freight] as const] : []
  const payment = [t.payment, quote.paymentTerms ?? t.notSet] as const
  const rows: readonly (readonly [string, string])[] = brief
    ? [buyer, count, ...freight, total, validity, payment]
    : [
        buyer,
        [t.number, quote.number ?? t.draftNumber],
        count,
        ...freight,
        total,
        [t.term, quote.term ?? t.notSet],
        validity,
        [t.leadTime, quote.leadTime ?? t.notSet],
        payment,
        ...(quote.notes ? [[t.notes, quote.notes] as const] : []),
      ]
  return (
    <div data-approval-quote="" className="rounded-[var(--radius-control)] border border-line bg-surface p-3 type-body text-ink [overflow-wrap:anywhere]">
      {!brief && quote.replaces ? <p className="mb-2 font-medium text-warn">{t.replaces.replace('{version}', String(quote.replaces))}</p> : null}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="type-caption text-ink-muted">{label}</dt>
            <dd className="tabular-nums whitespace-pre-line">{value}</dd>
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
