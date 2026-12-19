import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { getPaymentCopy } from '@/components/sales/payment-messages'
import { EMPTY_PAYMENT_CHANNELS, type PaymentWorkbenchSnapshot } from '@/components/sales/payment-model'
import { PaymentRequestsWorkbench } from '@/components/sales/payment-requests-workbench'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function PaymentsPage() {
  const session = await requireSession()
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const copy = getPaymentCopy(locale)

  const isLocalDemo = await isUnprovisionedLocalDemoSession(session)
  let initialSnapshot: PaymentWorkbenchSnapshot | undefined

  if (isLocalDemo || !hasConfiguredDatabaseUrl()) {
    initialSnapshot = {
      quotes: [],
      paymentRequests: [],
      channels: EMPTY_PAYMENT_CHANNELS,
    }
  } else if (isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listMerchantQuotesAndPayments(await getDb(), session)
    } catch {
      initialSnapshot = undefined
    }
  }

  return (
    <AppShell current="/payments" title={copy.pageTitle}>
      <div className="space-y-6">
        {isLocalDemo ? <LocalDemoNotice locale={locale} /> : null}
        <PaymentRequestsWorkbench locale={locale} initialSnapshot={initialSnapshot} />
      </div>
    </AppShell>
  )
}
