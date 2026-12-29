'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { BuyerLinkActions } from '@/components/sales/buyer-link-receipt'

const COPY = {
  en: {
    waiting: '{name} is waiting for your approval. Approving issues the quote.',
    approve: 'Approve and issue',
    sendBack: 'Send back',
    reason: 'What should change (required)',
    reasonNeeded: 'Write what should change, then send it back.',
    approved: 'Approved and issued. The buyer link is below.',
    sentBack: 'Sent back to the author.',
    failed: 'Not done. Reload the page and check that the quote is still waiting.',
    expired: 'Not issued: the validity date has passed. Send the quote back, or set a later date yourself and send it.',
    unsaved:
      'Save or discard your changes first (reload the page to discard them). Saving withdraws the request, so you then send the quote yourself as usual. Sending back does not include unsaved changes.',
    notSent: 'Your unsaved changes were not sent with it. They are still in the form.',
  },
  'zh-CN': {
    waiting: '{name} 提交的这份报价正在等待你审批。批准后报价即签发。',
    approve: '批准并签发',
    sendBack: '退回',
    reason: '需要修改什么（必填）',
    reasonNeeded: '请写明需要修改什么，再退回。',
    approved: '已批准并签发。买家链接见下方。',
    sentBack: '已退回给提交人。',
    failed: '操作没有完成。请刷新页面，确认这份报价仍在等待审批。',
    expired: '未签发：报价有效期已过。请退回给提交人，或自行改为以后的日期后发送。',
    unsaved: '请先保存或放弃你的修改（刷新页面即放弃）。保存会撤回这次审批请求，之后由你照常发送报价。退回时不会带上未保存的修改。',
    notSent: '你未保存的修改没有一起发出，仍保留在表单里。',
  },
} as const

export interface QuoteDecisionProps {
  readonly locale: string
  readonly quoteId: string
  readonly approvalId: string
  readonly requestedBy: string
  /** The form holds changes that are not saved: approving would issue the saved version instead */
  readonly dirty: boolean
  readonly onApproved: () => void
}

/** Approve or send back a submitted quote from its own editor, through the approvals endpoint. */
export function QuoteDecision({ locale, quoteId, approvalId, requestedBy, dirty, onApproved }: QuoteDecisionProps) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const [missing, setMissing] = useState(false)
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  useEffect(() => {
    if (asking) reasonRef.current?.focus()
  }, [asking])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<false | 'failed' | 'expired'>(false)
  const [done, setDone] = useState<{ approved: boolean; url?: string | undefined } | null>(null)

  const decide = async (body: { decision: 'APPROVE' } | { decision: 'REJECT'; reason: string }) => {
    setBusy(true)
    setFailed(false)
    try {
      const response = await fetch(`/api/merchant/workflows/approvals/${encodeURIComponent(approvalId)}`, {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        const refused = (await response.json().catch(() => null)) as { reason?: string } | null
        return setFailed(refused?.reason === 'expired_validity' ? 'expired' : 'failed')
      }
      const payload = (await response.json().catch(() => null)) as { buyerViewUrl?: string } | null
      const approved = body.decision === 'APPROVE'
      setDone({ approved, url: payload?.buyerViewUrl })
      if (approved) onApproved()
    } catch {
      setFailed('failed')
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <section data-quote-decided="" role="status" className="space-y-2 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4 text-ink">
        <p className="type-body">{done.approved ? t.approved : t.sentBack}</p>
        {!done.approved && dirty ? <p className="type-body">{t.notSent}</p> : null}
        {done.url ? (
          <>
            <a href={done.url} target="_blank" rel="noreferrer" className="type-caption block font-mono underline [overflow-wrap:anywhere]">
              {done.url}
            </a>
            <BuyerLinkActions locale={locale} url={done.url} quoteId={quoteId} />
          </>
        ) : null}
      </section>
    )
  }

  const sendBack = () => {
    if (!asking) return setAsking(true)
    if (reason.trim()) return void decide({ decision: 'REJECT', reason: reason.trim() })
    setMissing(true)
    reasonRef.current?.focus()
  }

  const button = 'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-4 text-sm font-medium disabled:opacity-50'
  return (
    <section data-quote-decision="" className="space-y-3 rounded-[var(--radius-card)] border border-brand bg-brand-soft/40 p-4">
      <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{t.waiting.replace('{name}', requestedBy)}</p>
      {asking ? (
        <div className="text-sm text-ink">
          <label htmlFor={`${id}-reason`}>{t.reason}</label>
          <textarea
            id={`${id}-reason`}
            ref={reasonRef}
            required
            maxLength={500}
            aria-invalid={missing || undefined}
            aria-describedby={`${id}-hint`}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value)
              setMissing(false)
            }}
            className="mt-1 block min-h-20 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2 aria-invalid:border-danger"
          />
          <p id={`${id}-hint`} role={missing ? 'alert' : undefined} className={`mt-1 text-xs ${missing ? 'text-danger' : 'text-ink-muted'}`}>
            {t.reasonNeeded}
          </p>
        </div>
      ) : null}
      {dirty ? (
        <p id={`${id}-unsaved`} className="text-sm text-ink [text-wrap:pretty]">
          {t.unsaved}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-quote-decide="approve"
          disabled={busy || dirty}
          aria-describedby={dirty ? `${id}-unsaved` : undefined}
          onClick={() => void decide({ decision: 'APPROVE' })}
          className={`${button} bg-brand text-on-brand hover:bg-brand-strong`}
        >
          {t.approve}
        </button>
        <button
          type="button"
          data-quote-decide="send-back"
          disabled={busy}
          onClick={sendBack}
          className={`${button} border border-line-strong bg-surface text-ink hover:bg-surface-hover`}
        >
          {t.sendBack}
        </button>
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-danger">
          {t[failed]}
        </p>
      ) : null}
    </section>
  )
}
