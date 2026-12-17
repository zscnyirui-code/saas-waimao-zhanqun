'use client'

import Link from 'next/link'
import { useLocale } from 'next-intl'
import { Button } from '@/components/ui/button'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export default function NewSkuBatchGateError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale()
  const copy = (locale === 'en' ? en : zhCN).error

  // 严禁向 DOM 输出原始 error.message、stack 或未脱敏 36 位 UUID digest
  return (
    <section className="mx-auto w-full min-w-0 max-w-2xl px-4 py-8">
      <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
        <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-danger-soft px-3 py-1 text-xs font-medium text-danger">{copy.badge}</span>
        <h1 className="text-xl font-bold text-ink [overflow-wrap:anywhere]">{copy.title}</h1>
        <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{copy.body}</p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button type="button" data-action="new-sku-error-retry" onClick={reset} className="min-h-11">
            {copy.retry}
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/products">{copy.backProducts}</Link>
          </Button>
        </div>
      </div>
    </section>
  )
}
