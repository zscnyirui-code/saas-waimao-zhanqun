import Link from 'next/link'

export interface OpenQuote {
  readonly id: string
  readonly number: string
}

/** Marking an inquiry lost withdraws nothing: each sent quote the buyer can still open is named, with a link to it. */
export function SentQuoteStillOpen({ quotes, locale }: { readonly quotes: readonly OpenQuote[]; readonly locale: string }) {
  return quotes.map((q) => (
    <p
      key={q.id}
      data-open-quote={q.id}
      className="flex flex-wrap items-center gap-x-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 text-sm text-ink"
    >
      <span className="py-2">{locale === 'en' ? `Sent quote ${q.number} is still open to the buyer.` : `已发出的报价 ${q.number} 买家仍可打开。`}</span>
      <Link href={`/quotes/editor/${q.id}`} className="inline-flex min-h-11 items-center text-brand underline">
        {locale === 'en' ? 'Open the quote' : '打开报价单'}
      </Link>
    </p>
  ))
}
