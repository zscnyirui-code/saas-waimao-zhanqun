'use client'

import Link from 'next/link'
import { useLocale } from 'next-intl'
import { Button } from '@/components/ui/button'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export default function MobileQuotesError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale()
  const copy = locale === 'en' ? en : zhCN

  return (
    <section className="mx-auto w-full min-w-0 max-w-2xl rounded-[var(--radius-card)] border border-danger/25 bg-surface p-5 shadow-[var(--shadow-card)]">
      <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-danger">
        <h2 className="text-sm font-semibold [overflow-wrap:anywhere]">{copy.routeErrorTitle}</h2>
        <p className="text-xs leading-relaxed [overflow-wrap:anywhere]">{copy.routeErrorDescription}</p>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" variant="outline" className="min-h-11" onClick={reset}>
          {copy.reload}
        </Button>
        <Link
          href="/more"
          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {copy.backToMore}
        </Link>
      </div>
    </section>
  )
}
