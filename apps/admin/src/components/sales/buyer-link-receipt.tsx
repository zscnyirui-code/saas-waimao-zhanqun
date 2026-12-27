// The buyer link of a just-sent quote. Only its hash is stored, so this is the one time it can be shown.
// Same wording as the quote editor's share-link receipt.
import en from '@/app/quotes/editor/[quoteId]/messages.en.json'
import zhCN from '@/app/quotes/editor/[quoteId]/messages.zh-CN.json'

export function BuyerLinkReceipt({
  locale,
  url,
  number,
  note,
}: {
  readonly locale: string
  readonly url: string
  readonly number: string | null
  readonly note?: string
}) {
  const copy = (locale === 'en' ? en : zhCN).summary
  return (
    <div role="status" data-send-receipt="share-link-only" className="space-y-1 rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-xs text-ink">
      <p className="font-semibold [overflow-wrap:anywhere]">
        {copy.shareLinkReceiptTitle}
        {number ? ` · ${number}` : ''}
      </p>
      <p className="text-ink-muted [overflow-wrap:anywhere]">{copy.shareLinkReceiptBody}</p>
      <p className="font-mono [overflow-wrap:anywhere]">
        {copy.shareLinkLabel}:{' '}
        <a href={url} target="_blank" rel="noreferrer" data-share-link="" className="underline">
          {url}
        </a>
      </p>
      {note ? <p className="text-ink-muted [overflow-wrap:anywhere]">{note}</p> : null}
    </div>
  )
}
