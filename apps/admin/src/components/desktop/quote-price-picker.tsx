'use client'

import { useState } from 'react'
import { formatMinorToInputDecimal } from '@/app/products/variants/variant-price-validity-model'
import { Button } from '@/components/ui/button'
import type { StoredQuotePrice } from '@/server/quote-price-link'

const copy = {
  'zh-CN': {
    label: '从产品公开价填入',
    none: '手填',
    from: (q: string) => `起订 ${q}`,
    hint: '改了单价就按手填记录。',
    empty: '还没有可用的产品公开价，请直接手填。',
    failed: '读取失败，请重试。',
  },
  en: {
    label: 'Fill from a public product price',
    none: 'Type by hand',
    from: (q: string) => `from ${q}`,
    hint: 'A price you change is recorded as typed by hand.',
    empty: 'No public product price is available yet; type it by hand.',
    failed: 'Couldn’t load the prices. Try again.',
  },
}

/** 报价行从已存的公开阶梯价取值；点开时才读价格 */
export function QuotePricePicker({ locale, value, onPick }: { locale: 'en' | 'zh-CN'; value: string; onPick: (price: StoredQuotePrice | null) => void }) {
  const t = copy[locale]
  const [prices, setPrices] = useState<readonly StoredQuotePrice[] | 'failed' | 'loading' | null>(null)

  async function load() {
    setPrices('loading')
    try {
      const res = await fetch('/api/merchant/quotes/price-options', { cache: 'no-store' })
      if (!res.ok) throw new Error('failed')
      setPrices(((await res.json()) as { prices: StoredQuotePrice[] }).prices)
    } catch {
      setPrices('failed')
    }
  }

  if (!Array.isArray(prices) || prices.length === 0) {
    return (
      <div className="space-y-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11"
          data-action="quote-stored-price"
          disabled={prices === 'loading'}
          onClick={() => void load()}
        >
          {t.label}
        </Button>
        <p role="status" className="text-xs text-ink-muted">
          {prices === 'failed' ? t.failed : Array.isArray(prices) ? t.empty : ''}
        </p>
      </div>
    )
  }
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink">
      <span>{t.label}</span>
      <select
        data-quote-line-field="storedPrice"
        value={value}
        onChange={(e) => onPick(prices.find((p) => p.priceTierId === e.target.value) ?? null)}
        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
      >
        <option value="">{t.none}</option>
        {prices.map((p) => (
          <option key={p.priceTierId} value={p.priceTierId}>
            {p.productName} · {t.from(p.minQty)} · {p.currency} {formatMinorToInputDecimal(Number(p.unitPriceMinor))}
          </option>
        ))}
      </select>
      <span className="font-normal text-ink-muted">{t.hint}</span>
    </label>
  )
}
