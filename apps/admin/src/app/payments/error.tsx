'use client'

import Link from 'next/link'
import { useLocale } from 'next-intl'
import { Icon } from '@/components/icons'
import { getPaymentCopy } from '@/components/sales/payment-messages'
import { Button } from '@/components/ui/button'

export default function PaymentsError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale()
  const copy = getPaymentCopy(locale)

  return (
    <section data-route-state="error" data-route-section="payments" className="mx-auto w-full min-w-0 max-w-2xl py-8">
      <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
            <Icon name="alertTriangle" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
            <h1 className="type-h2 text-ink">{copy.states.errorTitle}</h1>
            <p className="type-body text-ink-muted">{copy.states.errorDescription}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button type="button" variant="default" data-route-action="retry" onClick={reset} className="ui-press-primary min-h-11">
            {copy.actions.retryLoad}
          </Button>
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/" data-route-action="home">
              {copy.actions.backHome}
            </Link>
          </Button>
        </div>
      </div>
    </section>
  )
}
