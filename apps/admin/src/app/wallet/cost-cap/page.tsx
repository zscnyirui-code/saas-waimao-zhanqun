import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { NoWalletNotice } from '../no-wallet-notice'
import { deserializeCostCapJobInput, readCostCapBalance, readCostCapWorkspace } from './cost-cap-balance-read'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildScopeHashKey } from './wallet-cost-cap-model'
import { WalletCostCapWorkbench } from './wallet-cost-cap-workbench'

export const dynamic = 'force-dynamic'

export default async function WalletCostCapPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const workspace =
    !unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)
      ? await readCostCapWorkspace(session)
      : null
  const scopeKey = session ? buildScopeHashKey(session.tenantId, session.userId, locale) : locale

  return (
    <AppShell current="/wallet/cost-cap" title={copy.pageTitle}>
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
              <Link href="/wallet/transfer" className="min-h-11">
                {copy.nav.openTransfer}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : workspace === 'not_opened' ? (
          <NoWalletNotice locale={locale} />
        ) : (
          <WalletCostCapWorkbench
            key={scopeKey}
            locale={locale}
            {...(workspace
              ? {
                  billingConnected: true,
                  policyConnected: true,
                  canManagePolicy: workspace.canManageWallet,
                  initialBalanceCents: workspace.availableBalanceMinor !== null ? BigInt(workspace.availableBalanceMinor) : null,
                  currency: workspace.currency,
                  balanceMicros: (await readCostCapBalance(session))?.micros ?? null,
                  jobs: workspace.jobs.map(deserializeCostCapJobInput),
                  initialPolicy: {
                    singleTaskConfirmThresholdMinor: workspace.singleTaskConfirmThresholdMinor,
                    dailyInquiryCapMinor: workspace.dailyInquiryCapMinor,
                    dailySiteChatCapMinor: workspace.dailySiteChatCapMinor,
                  },
                }
              : {})}
          />
        )}
      </div>
    </AppShell>
  )
}
