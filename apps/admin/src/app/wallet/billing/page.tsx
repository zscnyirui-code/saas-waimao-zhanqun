import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { walletTaskName } from '../task-name'
import { readBillingLedger, recentBillingPeriods } from './billing-ledger-read'
import { BillingLiveWorkbench } from './billing-live-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildScopeHashKey } from './wallet-billing-model'
import { WalletBillingWorkbench } from './wallet-billing-workbench'

export const dynamic = 'force-dynamic'

export default async function WalletBillingPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const ledger =
    !unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId) ? await readBillingLedger(session) : null
  const scopeKey = session ? buildScopeHashKey(session.tenantId, session.userId, locale) : locale

  return (
    <AppShell current="/wallet/billing" title={copy.pageTitle}>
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
              <Link href="/wallet/transfer" className="min-h-11">
                {copy.nav.openTransferGovernance}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : !ledger ? (
          <WalletBillingWorkbench key={scopeKey} locale={locale} />
        ) : (
          <BillingLiveWorkbench
            key={scopeKey}
            locale={locale}
            ledgerConnected
            availablePeriods={recentBillingPeriods()}
            initialBalanceCents={ledger.balanceCents}
            // No wallet yet means nothing was ever charged: zeros, and a plain note instead of a balance
            currency={ledger.currency ?? 'USD'}
            walletNotOpened={ledger.currency === null}
            sandboxCents={ledger.sandboxCents}
            usageItems={ledger.usageItems.map((u) => ({ ...u, modelOrChannel: walletTaskName(u.modelOrChannel, locale) }))}
            adjustments={ledger.adjustments}
            balanceMovements={ledger.movements}
            initialTaxProfile={ledger.taxProfile}
          />
        )}
      </div>
    </AppShell>
  )
}
