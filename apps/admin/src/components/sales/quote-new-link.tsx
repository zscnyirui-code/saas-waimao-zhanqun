'use client'

// A buyer link is stored only as its hash: a lost one is replaced, and the new one is shown this once.
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

const COPY = {
  en: {
    create: 'Create a new link',
    title: 'Create a new buyer link?',
    body: 'The link the buyer has now stops working at once. Send them the new one yourself: the system sends no email.',
    done: 'New buyer link (shown only once). The old one no longer works.',
    copy: 'Copy link',
    copied: 'Copied',
    copyFailed: 'Could not copy. Select the link and copy it.',
    failed: 'No new link was made: the quote may have changed, or you lack permission. Reload and try again.',
  },
  'zh-CN': {
    create: '生成新链接',
    title: '生成新的买家链接？',
    body: '买家手里的链接会立即失效。请自己把新链接发给买家：系统不发邮件。',
    done: '新的买家链接（只显示这一次）。旧链接已失效。',
    copy: '复制链接',
    copied: '已复制',
    copyFailed: '复制没有成功，请选中链接自行复制。',
    failed: '没有生成新链接：报价可能已变化，或你没有权限。请刷新后重试。',
  },
}

export function QuoteNewLink({
  locale,
  quoteId,
  onReplaced,
}: {
  readonly locale: string
  readonly quoteId: string
  /** Any link shown earlier is dead now */
  readonly onReplaced: () => void
}) {
  const text = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const [confirming, setConfirming] = useState(false)
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  async function create() {
    setFailed(false)
    setCopyState('idle')
    try {
      const res = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}/new-link`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      const next = res.ok ? ((await res.json()) as { buyerViewUrl?: string }).buyerViewUrl : undefined
      if (next && /^https?:\/\//i.test(next)) {
        setUrl(next)
        onReplaced()
      } else setFailed(true)
    } catch {
      setFailed(true)
    }
    setConfirming(false)
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  return (
    <div data-quote-new-link="" className="space-y-2">
      <Button type="button" variant="outline" className="min-h-11" data-quote-new-link-action="open" onClick={() => setConfirming(true)}>
        {text.create}
      </Button>
      {url ? (
        <div className="space-y-2 rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-xs text-ink">
          <p role="status">{text.done}</p>
          <p className="font-mono [overflow-wrap:anywhere]">
            <a href={url} target="_blank" rel="noreferrer" data-share-link="" className="underline">
              {url}
            </a>
          </p>
          <Button type="button" variant="outline" size="sm" className="min-h-11" data-quote-new-link-action="copy" onClick={() => void copy()}>
            {text.copy}
          </Button>
          <p role="status">{copyState === 'copied' ? text.copied : copyState === 'failed' ? text.copyFailed : ''}</p>
        </div>
      ) : null}
      {failed ? (
        <p role="alert" className="text-xs text-danger">
          {text.failed}
        </p>
      ) : null}
      {confirming ? (
        <ConfirmDialog
          open
          locale={locale}
          tone="danger"
          title={text.title}
          description={text.body}
          confirmLabel={text.create}
          onOpenChange={setConfirming}
          onConfirm={create}
        />
      ) : null}
    </div>
  )
}
