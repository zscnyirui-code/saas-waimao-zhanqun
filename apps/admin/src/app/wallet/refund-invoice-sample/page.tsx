import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { buildScopeHashKey, resolveWorkbenchCopy } from './wallet-refund-invoice-model'
import { WalletRefundInvoiceWorkbench } from './wallet-refund-invoice-workbench'

export const dynamic = 'force-dynamic'

export default async function WalletRefundInvoiceSamplePage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = resolveWorkbenchCopy(locale)
  const scopeKey = session ? buildScopeHashKey(session.tenantId, session.userId, locale) : locale

  const body = (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/wallet" className="min-h-11">
              {copy.nav.backToWallet}
            </Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/wallet/billing" className="min-h-11">
              {copy.nav.openBilling}
            </Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/wallet/refund-dispute" className="min-h-11">
              {copy.nav.openRefundDispute}
            </Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/wallet/budget-invoice" className="min-h-11">
              {copy.nav.openBudgetInvoice}
            </Link>
          </Button>
        </div>
      </header>

      {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <WalletRefundInvoiceWorkbench key={scopeKey} locale={locale} scopeKey={scopeKey} />}
    </div>
  )

  return await AppShell({
    current: '/wallet/refund-invoice-sample',
    title: copy.pageTitle,
    children: body,
  })
}
