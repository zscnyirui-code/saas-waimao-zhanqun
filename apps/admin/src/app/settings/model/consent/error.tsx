'use client'

import Link from 'next/link'
import { useLocale } from 'next-intl'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { MODEL_CONSENT_API_ENDPOINTS } from './model-consent-model'

const SAFE_DIGEST_RE = /^[A-Za-z0-9_-]{4,40}$/
const UUID_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function sanitizeDigest(digest: string | undefined): string | null {
  if (!digest) return null
  const trimmed = digest.trim()
  if (UUID_LIKE_RE.test(trimmed)) return null
  return SAFE_DIGEST_RE.test(trimmed) ? trimmed : null
}

export default function SettingsModelConsentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale()
  const copy = locale === 'en' ? enMessages : zhMessages
  const safeDigest = sanitizeDigest(error?.digest)

  return (
    <section data-route-state="error" data-route-section="settings-model-consent" className="mx-auto w-full min-w-0 max-w-2xl py-8">
      <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
            <Icon name="alertTriangle" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
            <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
            <h1 className="type-h2 text-ink">{copy.states.errorTitle}</h1>
            <p className="type-body text-ink-muted">{copy.states.errorDescription}</p>
            {safeDigest ? (
              <p className="type-caption font-mono text-ink-subtle">
                {copy.states.errorReferenceLabel}: {safeDigest}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button type="button" variant="default" data-route-action="retry" onClick={reset} className="ui-press-primary min-h-11">
            {copy.states.retryLoad}
          </Button>
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href={MODEL_CONSENT_API_ENDPOINTS.modelRoutingOverviewHref} data-route-action="home" className="min-h-11">
              {copy.nav.backToModelRouting}
            </Link>
          </Button>
        </div>
      </div>
    </section>
  )
}
