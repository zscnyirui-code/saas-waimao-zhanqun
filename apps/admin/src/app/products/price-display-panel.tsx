'use client'

import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { PriceDisplay } from '@/server/product-category-setting'
import type en from './messages/categories-en.json'

export function PriceDisplayPanel({ copy, initial, canWrite }: { copy: typeof en; initial: PriceDisplay; canWrite: boolean }) {
  const [choice, setChoice] = useState(initial)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [sending, setSending] = useState(false)

  async function save(event: FormEvent) {
    event.preventDefault()
    setSending(true)
    setNotice(null)
    try {
      const res = await fetch('/api/merchant/products/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ priceDisplay: choice }),
      })
      setNotice(res.ok ? { ok: true, text: copy.priceSaved } : { ok: false, text: res.status === 403 ? copy.forbidden : copy.failed })
    } catch {
      setNotice({ ok: false, text: copy.failed })
    } finally {
      setSending(false)
    }
  }

  return (
    <section data-product-panel="price-display" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm shadow-[var(--shadow-card)]">
      <form onSubmit={(event) => void save(event)}>
        <fieldset disabled={!canWrite || sending}>
          <legend className="text-xl font-bold">{copy.priceTitle}</legend>
          <p className="mt-1 text-ink-muted">{copy.priceHelp}</p>
          {(['AUTO', 'INQUIRY'] as const).map((value) => (
            <label key={value} className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                name="priceDisplay"
                value={value}
                checked={choice === value}
                onChange={() => {
                  setChoice(value)
                  setNotice(null)
                }}
              />
              {copy[value]}
            </label>
          ))}
          {canWrite && (
            <Button type="submit" disabled={sending}>
              {copy.savePrice}
            </Button>
          )}
        </fieldset>
      </form>
      <p role="status" className="mt-2">
        {notice?.ok ? notice.text : ''}
      </p>
      {notice && !notice.ok && (
        <p role="alert" className="text-danger">
          {notice.text}
        </p>
      )}
    </section>
  )
}
