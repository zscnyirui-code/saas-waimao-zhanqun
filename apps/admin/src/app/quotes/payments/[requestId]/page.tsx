import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { BuyerPaymentMail } from '@/components/sales/buyer-payment-mail'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { listBankReturns } from '@/server/bank-return-api'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberMay } from '@/server/member-may'
import { readMerchantPaymentRequestDetail } from '@/server/payment-request-detail-api'
import { type BuyerMail, readPaymentRequestMail } from '@/server/payment-request-mail'
import { requireSession } from '@/server/session'
import { BankReturnPanel, type BankReturnSnapshot } from './bank-return-panel'
import { BankSlipPanel } from './bank-slip-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildScopeHashKey, type PaymentRequestDetailSnapshotInput } from './payment-request-detail-model'
import { PaymentRequestDetailWorkbench } from './payment-request-detail-workbench'

export const dynamic = 'force-dynamic'

export default async function PaymentRequestDetailPage({ params }: { params: Promise<{ requestId: string }> }) {
  const session = await requireSession()
  const [{ requestId }, rawLocale, unprovisionedDemo] = await Promise.all([params, getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = buildScopeHashKey(session.tenantId, session.userId, requestId, locale)

  let initialSnapshot: PaymentRequestDetailSnapshotInput | undefined
  let bankReturns: BankReturnSnapshot | undefined
  let buyerMail: BuyerMail | undefined
  if (!unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId) && isValidUuid(requestId)) {
    try {
      const db = await getDb()
      initialSnapshot = await readMerchantPaymentRequestDetail(db, session, requestId)
      bankReturns = await listBankReturns(db, session, requestId)
      // a role that may not read payment requests gets no mail panel either
      buyerMail = await readPaymentRequestMail(db, session, requestId).catch(() => undefined)
    } catch {
      initialSnapshot = undefined
    }
  }

  return (
    <AppShell current="/quotes" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.backToQuotes}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/payments" className="min-h-11">
                {copy.nav.openPayments}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings/payments" className="min-h-11">
                {copy.nav.openPaymentSettings}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <>
            <PaymentRequestDetailWorkbench key={scopeKey} requestId={requestId} locale={locale} initialSnapshot={initialSnapshot} />
            {buyerMail ? <BuyerPaymentMail key={`mail-${scopeKey}`} locale={locale} requestId={requestId} initial={buyerMail} /> : null}
            {/* Same permission as the slip list: a role it refuses sees only the access message above */}
            {(await memberMay(session, 'payment_request.create', 'read')) ? (
              <BankSlipPanel key={`slips-${scopeKey}`} requestId={requestId} locale={locale} canReview={await memberMay(session, 'payment.reconcile')} />
            ) : null}
            {bankReturns?.method === 'BANK_TRANSFER' && BigInt(bankReturns.receivedMinor) > 0n ? (
              <BankReturnPanel key={`bank-${scopeKey}`} requestId={requestId} locale={locale} initial={bankReturns} />
            ) : null}
          </>
        )}
      </div>
    </AppShell>
  )
}
