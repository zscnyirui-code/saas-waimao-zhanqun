'use client'

import Link from 'next/link'
import { useLocale } from 'next-intl'
import { Button } from '@/components/ui/button'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const SAFE_DIGEST_RE = /^[A-Za-z0-9_-]{4,40}$/

function sanitizeDigest(digest: string | undefined): string | null {
  if (!digest) return null
  const trimmed = digest.trim()
  return SAFE_DIGEST_RE.test(trimmed) ? trimmed : null
}

export default function ProductContentStatesError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale()
  const copy = locale === 'en' ? en : zhCN
  const safeDigest = sanitizeDigest(error?.digest)

  return (
    <section data-route-state="error" className="mx-auto w-full min-w-0 max-w-2xl px-4 py-10 md:px-6">
      <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
        <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
          <p className="type-caption font-medium text-danger">{copy.routeState.errorBadge}</p>
          <h1 className="type-h2 text-ink">{copy.routeState.errorTitle}</h1>
          <p className="type-body text-ink-muted">{copy.routeState.errorBody}</p>
          {safeDigest ? (
            <p className="type-caption font-mono text-ink-subtle">
              {copy.routeState.referenceCode}: {safeDigest}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button type="button" variant="default" data-route-action="retry" onClick={reset} className="ui-press-primary min-h-11">
            {copy.routeState.retry}
          </Button>
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/products" data-route-action="products">
              {copy.routeState.backProducts}
            </Link>
          </Button>
        </div>
      </div>
    </section>
  )
}
