'use client'

import { useEffect, useRef, useState } from 'react'
import type { AiReplyResult } from '@/server/ai-reply-draft'
import type { MeteredTextStatus } from '@/server/metered-text'
import { MeteredTextBox } from '../ai/metered-text-box'
import en from '../mobile/mobile-inquiries-messages.en.json'
import zhCN from '../mobile/mobile-inquiries-messages.zh-CN.json'

export type AiReplyText = Extract<AiReplyResult, { status: 'ok' }>['draft']

/**
 * The AI reply draft of every reply box: price, request, and a question before anything already in the box is replaced.
 * It never saves or sends. Give it `key={inquiryId}` where one box serves several inquiries.
 */
export function AiReplyBox({
  locale,
  inquiryId,
  status,
  language,
  tone,
  disabled = false,
  hasText,
  onApply,
}: {
  locale: string
  inquiryId: string
  /** left out: read here */
  status?: MeteredTextStatus
  language: string
  tone: 'SHORT' | 'DETAILED' | 'FOLLOW_UP'
  disabled?: boolean
  /** read when the answer arrives: the member may have typed while the model wrote */
  hasText: () => boolean
  onApply: (draft: AiReplyText) => void
}) {
  const copy = (locale === 'en' ? en : zhCN).detail
  const [read, setRead] = useState<MeteredTextStatus | null>(null)
  const [offer, setOffer] = useState<AiReplyText | null>(null)
  const shown = useRef(true)
  const typed = useRef(hasText)
  typed.current = hasText

  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])

  useEffect(() => {
    if (status) return
    let current = true
    fetch(`/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/ai-status?uiLocale=${locale === 'en' ? 'en' : 'zh-CN'}`, {
      mode: 'same-origin',
      cache: 'no-store',
    })
      .then((res) => (res.ok ? (res.json() as Promise<MeteredTextStatus>) : null))
      // unreadable: no price is shown and the server still decides on the request
      .then((value) => {
        if (current && value?.state) setRead(value)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [status, inquiryId, locale])

  function apply(draft: AiReplyText) {
    setOffer(null)
    onApply(draft)
  }

  async function request(requestKey: string, confirmedMicros?: string) {
    setOffer(null)
    const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/ai-draft`, {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestKey, language, tone, uiLocale: locale === 'en' ? 'en' : 'zh-CN', ...(confirmedMicros ? { confirmedMicros } : {}) }),
    })
    if (!res.ok) return null
    const result = (await res.json()) as AiReplyResult
    if (result.status !== 'ok') return result
    // another inquiry is on screen by now: its box is not this draft's
    if (!shown.current) return { status: 'quiet' as const }
    if (typed.current()) setOffer(result.draft)
    else apply(result.draft)
    return { status: 'ok' as const, charge: result.charge, removed: result.draft.removed }
  }

  return (
    <>
      <MeteredTextBox locale={locale} status={status ?? read} label={copy.aiDraftAction} run={request} disabled={disabled} />
      {offer ? (
        <div data-ai-offer="" className="space-y-2 rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft p-3 text-sm text-ink">
          <p className="font-medium">{copy.aiOfferTitle}</p>
          <p className="[overflow-wrap:anywhere]">{offer.subject}</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{offer.body}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-action="ai-use"
              onClick={() => apply(offer)}
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand"
            >
              {copy.aiUseDraft}
            </button>
            <button
              type="button"
              data-action="ai-keep"
              onClick={() => setOffer(null)}
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink"
            >
              {copy.aiKeepMine}
            </button>
          </div>
        </div>
      ) : null}
    </>
  )
}
