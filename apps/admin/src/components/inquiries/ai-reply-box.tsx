'use client'

import { useEffect, useRef, useState } from 'react'
import type { AiReplyResult, MeteredTextStatus } from '@/lib/ai-types'
import { aiHttpRefusal, forgetAiAnswer, MeteredTextBox } from '../ai/metered-text-box'
import en from '../mobile/mobile-inquiries-messages.en.json'
import zhCN from '../mobile/mobile-inquiries-messages.zh-CN.json'

export type AiReplyText = Extract<AiReplyResult, { status: 'ok' }>['draft']

/** where this tab keeps the last paid draft of an inquiry until it is saved */
export const aiReplyKey = (inquiryId: string) => `ai-reply:${inquiryId}`

/**
 * The AI reply draft of every reply box: price, request, and a question before anything already in the box is replaced.
 * It never saves or sends. Give it `key={inquiryId}` where one box serves several inquiries.
 */
export function AiReplyBox({
  locale,
  inquiryId,
  status,
  readAtOnce = false,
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
  /** the screen shows a box that reads its price on sight, and could not read it before */
  readonly readAtOnce?: boolean
  language: string
  tone: 'SHORT' | 'DETAILED' | 'FOLLOW_UP'
  disabled?: boolean
  /** read when the answer arrives: the member may have typed while the model wrote */
  hasText: () => boolean
  onApply: (draft: AiReplyText) => void
}) {
  const copy = (locale === 'en' ? en : zhCN).detail
  const [read, setRead] = useState<MeteredTextStatus | { state: 'no_role' } | 'unread' | null>(null)
  const [reading, setReading] = useState(false)
  const [offer, setOffer] = useState<AiReplyText | null>(null)
  const [products, setProducts] = useState<readonly { id: string; label: string }[] | null>(null)
  const [productId, setProductId] = useState('')
  const [linked, setLinked] = useState(false)
  const current = read ?? status
  const noProduct = typeof current === 'object' && current !== null && 'noProduct' in current && current.noProduct === true
  const shown = useRef(true)
  const applied = useRef(false)
  const typed = useRef(hasText)
  typed.current = hasText

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once when the box appears; every caller keys it by inquiry
  useEffect(() => {
    shown.current = true
    // an answer already paid for, or a call that was cut off, is told without being asked for
    try {
      if (!status && (readAtOnce || sessionStorage.getItem(aiReplyKey(inquiryId)))) void readStatus()
    } catch {}
    return () => {
      shown.current = false
    }
  }, [])

  // asked for, not on sight: a box that stands beside a list reads nothing until the member wants a draft
  async function readStatus() {
    setReading(true)
    const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/ai-status?uiLocale=${locale === 'en' ? 'en' : 'zh-CN'}`, {
      mode: 'same-origin',
      cache: 'no-store',
    }).catch(() => null)
    const value = res?.ok ? ((await res.json().catch(() => null)) as MeteredTextStatus | null) : null
    setReading(false)
    if (res?.status === 403) return setRead({ state: 'no_role' })
    // unreadable: no price is shown and the server still decides on the request
    setRead(value?.state ? value : 'unread')
  }

  const path = `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}`

  // nothing of the offered text is used: it asks for no tick, and it is not offered again
  function keepMine() {
    setOffer(null)
    forgetAiAnswer(aiReplyKey(inquiryId))
    // the box already holds model text: what is kept is that text, and it still takes the tick
    if (applied.current) return
    void fetch(`${path}/ai-draft`, { method: 'DELETE', mode: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => null)
  }

  useEffect(() => {
    if (!noProduct) return
    void fetch('/api/merchant/products', { mode: 'same-origin', cache: 'no-store' })
      .then(async (res) => {
        const list = res.ok
          ? (
              (await res.json()) as {
                products?: {
                  id: string
                  name_zh?: string
                  nameZh?: string
                  sku?: string | null
                  model_no?: string | null
                  modelNo?: string | null
                  status?: string
                }[]
              }
            ).products
          : null
        if (list && shown.current)
          setProducts(
            list
              .filter((p) => !p.status || p.status === 'ACTIVE')
              .map((p) => {
                const code = p.modelNo ?? p.model_no ?? p.sku
                const name = p.nameZh ?? p.name_zh
                // the name on file is Chinese: an English screen names the product by its model number or SKU
                return { id: p.id, label: (locale === 'en' ? (code ?? name) : [code, name].filter(Boolean).join(' · ')) ?? p.id }
              }),
          )
      })
      .catch(() => null)
  }, [noProduct, locale])

  async function link() {
    const res = await fetch(`${path}/products`, {
      method: 'POST',
      mode: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId }),
    }).catch(() => null)
    if (!res?.ok) return
    setLinked(true)
    await readStatus()
  }

  function apply(draft: AiReplyText) {
    setOffer(null)
    applied.current = true
    onApply(draft)
  }

  // into an empty box; over typed text it waits to be taken
  function take(draft: AiReplyText) {
    if (typed.current()) setOffer(draft)
    else apply(draft)
  }

  async function request(requestKey: string, confirmedMicros?: string, statedMicros?: string) {
    setOffer(null)
    const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/ai-draft`, {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestKey,
        language,
        tone,
        uiLocale: locale === 'en' ? 'en' : 'zh-CN',
        ...(confirmedMicros ? { confirmedMicros } : {}),
        ...(statedMicros ? { statedMicros } : {}),
      }),
    })
    if (!res.ok) return aiHttpRefusal(res.status)
    const result = (await res.json()) as AiReplyResult
    if (result.status !== 'ok') return result
    // another inquiry is on screen by now: its box is not this draft's
    if (!shown.current) return { status: 'quiet' as const }
    take(result.draft)
    const { removed, requested, blank, confirmed, translationDoubt, body, confirmedSpans } = result.draft
    const told = { removed, requested, blank, confirmed, translationDoubt, preview: body, spans: confirmedSpans }
    return { status: 'ok' as const, charge: result.charge, ...told, payload: result.draft }
  }

  return (
    <>
      <p data-ai-privacy="" className="text-xs text-ink-muted">
        {copy.aiPrivacyNote}
      </p>
      {noProduct ? (
        <div data-ai-no-product="" className="space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 text-sm text-ink">
          <p>{copy.aiNoProduct}</p>
          {products?.length ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1 space-y-1">
                <span className="block text-xs font-medium">{copy.aiLinkProductLabel}</span>
                <select
                  name="aiLinkProduct"
                  value={productId}
                  onChange={(e) => setProductId(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-2 text-sm"
                >
                  <option value="">-</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                data-action="ai-link-product"
                disabled={!productId}
                onClick={() => void link()}
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium disabled:opacity-50"
              >
                {copy.aiLinkProduct}
              </button>
            </div>
          ) : null}
        </div>
      ) : linked ? (
        <p data-ai-product-linked="" role="status" className="text-xs text-ink-muted">
          {copy.aiProductLinked}
        </p>
      ) : null}
      {status || read ? (
        <MeteredTextBox
          locale={locale}
          status={current === 'unread' ? null : (current ?? null)}
          label={copy.aiDraftAction}
          run={request}
          disabled={disabled}
          storageKey={aiReplyKey(inquiryId)}
          onRestore={(kept) => take(kept as AiReplyText)}
        />
      ) : (
        <button
          type="button"
          data-action="ai-price"
          disabled={disabled || reading}
          onClick={() => void readStatus()}
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
        >
          {copy.aiPriceAction}
        </button>
      )}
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
              onClick={keepMine}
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
