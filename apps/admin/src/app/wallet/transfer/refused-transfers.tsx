// Bank transfers staff refused: the merchant reads the outcome and the note written for them, nothing else.
import { formatLocalizedMinorAmount } from '@/app/quotes/payments/[requestId]/payment-request-detail-model'

export interface RefusedTransfer {
  readonly id: string
  readonly currency: string
  readonly amount_minor: string
  readonly refusal_note: string
  /** UTC date */
  readonly refused_on: string
}

export function RefusedTransfers({ locale, rows }: { readonly locale: 'zh-CN' | 'en'; readonly rows: readonly RefusedTransfer[] }) {
  if (rows.length === 0) return null
  const en = locale === 'en'
  return (
    <section data-refused-transfers="" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4">
      <h2 className="type-h3 text-ink">{en ? 'Transfers not accepted' : '未通过的转账'}</h2>
      <p className="type-caption text-ink">
        {en ? 'Nothing was added to your balance for these. You can submit a new transfer below.' : '这些转账没有计入余额。您可以在下面重新提交一笔转账。'}
      </p>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.id} data-refused-transfer="" className="type-caption text-ink [overflow-wrap:anywhere]">
            <span className="font-medium tabular-nums">{formatLocalizedMinorAmount(BigInt(row.amount_minor), row.currency, locale)}</span>
            {` · ${row.refused_on} · ${row.refusal_note}`}
          </li>
        ))}
      </ul>
    </section>
  )
}
