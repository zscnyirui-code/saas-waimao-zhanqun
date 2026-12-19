'use client'

import Link from 'next/link'
import { useLocale } from 'next-intl'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

const SAFE_DIGEST_RE = /^[A-Za-z0-9_-]{4,32}$/
const UUID_SHAPE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function sanitizeErrorDigest(digest: string | undefined): string | null {
  if (!digest) return null
  const trimmed = digest.trim()
  if (!SAFE_DIGEST_RE.test(trimmed) || UUID_SHAPE_RE.test(trimmed)) return null
  return trimmed
}

export default function AssetUploadError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale()
  const copy = (locale === 'en' ? enMessages : zhMessages).errorBoundary
  const safeDigest = sanitizeErrorDigest(error?.digest)

  return (
    <section data-route-state="error" className="mx-auto w-full min-w-0 max-w-2xl px-4 py-8 md:px-6">
      <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 text-ink shadow-[var(--shadow-card)]">
        <span className="inline-flex rounded-[var(--radius-pill)] bg-danger-soft px-2.5 py-1 text-xs font-medium text-danger">{copy.badge}</span>

        <div className="space-y-1.5">
          <h1 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.title}</h1>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.body}</p>
        </div>

        {safeDigest ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-xs text-ink-muted">
            {copy.referenceLabel}: {safeDigest}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button type="button" data-route-action="retry" onClick={reset} className="min-h-11">
            {copy.retry}
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/assets">{copy.backAssets}</Link>
          </Button>
        </div>
      </div>
    </section>
  )
}
