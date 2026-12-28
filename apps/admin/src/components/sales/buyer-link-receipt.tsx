'use client'

// The buyer link of a just-sent quote. Only its hash is stored, so this is the one time it can be shown.
// Same wording as the quote editor's share-link receipt.
import Link from 'next/link'
import { useState } from 'react'
import en from '@/app/quotes/editor/[quoteId]/messages.en.json'
import zhCN from '@/app/quotes/editor/[quoteId]/messages.zh-CN.json'
import { Button } from '@/components/ui/button'
import { stashQuoteLink } from '@/lib/quote-link-handoff'

const COPY = {
  en: { copy: 'Copy link', copied: 'Copied', failed: 'Could not copy. Select the link and copy it.', reply: 'Reply with this link' },
  'zh-CN': { copy: '复制链接', copied: '已复制', failed: '复制没有成功，请选中链接自行复制。', reply: '在询盘回复里发送链接' },
}

/** Copy the link, or take it into the reply of the quote's inquiry (that page builds the text) */
export function BuyerLinkActions({
  locale,
  url,
  quoteId,
  inquiryId,
}: {
  readonly locale: string
  readonly url: string
  readonly quoteId?: string
  readonly inquiryId?: string | null | undefined
}) {
  const text = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setState('copied')
    } catch {
      setState('failed')
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" className="min-h-11" data-share-link-action="copy" onClick={() => void copy()}>
        {text.copy}
      </Button>
      {inquiryId && quoteId ? (
        <Button asChild variant="outline" size="sm" className="min-h-11">
          <Link
            href={`/inquiries/${encodeURIComponent(inquiryId)}?quote=${encodeURIComponent(quoteId)}`}
            data-share-link-action="reply"
            onClick={() => stashQuoteLink(quoteId, url)}
          >
            {text.reply}
          </Link>
        </Button>
      ) : null}
      <span role="status" className="text-xs">
        {state === 'copied' ? text.copied : state === 'failed' ? text.failed : ''}
      </span>
    </div>
  )
}

export function BuyerLinkReceipt({
  locale,
  url,
  number,
  note,
  quoteId,
  inquiryId,
}: {
  readonly locale: string
  readonly url: string
  readonly number: string | null
  readonly note?: string
  readonly quoteId?: string
  readonly inquiryId?: string | null | undefined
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
      <BuyerLinkActions locale={locale} url={url} inquiryId={inquiryId} {...(quoteId ? { quoteId } : {})} />
      {note ? <p className="text-ink-muted [overflow-wrap:anywhere]">{note}</p> : null}
    </div>
  )
}
