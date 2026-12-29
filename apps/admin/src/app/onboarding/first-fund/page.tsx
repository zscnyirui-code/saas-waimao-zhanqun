import { redirect as serverRedirect } from 'next/dist/client/components/navigation'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AiTermsNote } from '@/components/ai-terms-note'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { readAiTerms } from '@/server/ai-terms'
import { airwallexFor } from '@/server/airwallex'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type AdminSession, requireSession } from '@/server/session'
import { preselectedCurrency, readWalletCurrencyOptions, type WalletCurrencyOption } from '@/server/wallet-currency'
import { normalizeFirstFundCurrency } from './first-fund-model'
import { OnboardingFirstFundWorkbench } from './first-fund-workbench'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

async function enforceFirstFundSession(): Promise<AdminSession> {
  try {
    return await requireSession()
  } catch (err) {
    if (err instanceof Error && err.message.includes('No "redirect" export is defined')) {
      return serverRedirect('/login')
    }
    throw err
  }
}

async function loadCurrencyOptions(session: AdminSession): Promise<readonly WalletCurrencyOption[] | undefined> {
  try {
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) =>
      readWalletCurrencyOptions(tx, { onlineGateway: (await airwallexFor(tx, session.tenantId)) !== null }),
    )
  } catch {
    // the lock itself is still confirmed by the merchant and checked by the server
    return undefined
  }
}

export default async function OnboardingFirstFundPage(props?: { searchParams?: Promise<{ currency?: string; from?: string }> }) {
  const session = await enforceFirstFundSession()
  const [rawLocale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ currency?: string; from?: string }>({}),
  ])
  const uiLocale: 'zh-CN' | 'en' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  const defaultFallback = uiLocale === 'en' ? 'USD' : 'CNY'
  const preferred = normalizeFirstFundCurrency(resolvedSearch?.currency, defaultFallback)
  // A5-05: the choice is permanent, so only a currency that can be paid and used is offered as selected
  const currencyOptions = unprovisionedDemo ? undefined : await loadCurrencyOptions(session)
  const preselected = currencyOptions ? preselectedCurrency(currencyOptions, preferred) : preferred
  const initialCurrency = preselected ?? preferred
  // a merchant sent here by the wallet to choose its currency goes back there, not into the wizard
  const walletBack = resolvedSearch?.from === 'wallet-transfer' ? '/wallet/transfer' : resolvedSearch?.from === 'wallet-topup' ? '/wallet/topup' : null

  return (
    <AppShell current={walletBack ? '/wallet' : '/onboarding'} title={copy.pageTitle}>
      <header className="w-full min-w-0 max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2">
            {walletBack ? (
              <Button asChild className="min-h-11">
                <Link href={walletBack} data-wizard-nav="back-wallet-transfer">
                  {copy.nav.backToWallet}
                </Link>
              </Button>
            ) : (
              <>
                <Button asChild variant="outline" className="ui-press-outline min-h-11">
                  <Link href="/onboarding/fact-review" data-wizard-nav="back-fact-review">
                    {copy.nav.backToFactReview}
                  </Link>
                </Button>
                <Button asChild variant="outline" className="ui-press-outline min-h-11">
                  <Link href="/onboarding" data-wizard-nav="back-wizard">
                    {copy.nav.backToWizard}
                  </Link>
                </Button>
              </>
            )}
          </div>
        </div>
        <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
      </header>

      <div className="mt-4 w-full min-w-0 max-w-6xl">
        <AiTermsNote terms={await readAiTerms(session)} locale={uiLocale} />
      </div>

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={uiLocale} />
        </div>
      ) : (
        <OnboardingFirstFundWorkbench
          key={`${uiLocale}:${initialCurrency}`}
          locale={uiLocale}
          initialCurrency={initialCurrency}
          walletBack={walletBack}
          undecided={preselected === null}
          {...(currencyOptions ? { currencyOptions } : {})}
        />
      )}
    </AppShell>
  )
}
