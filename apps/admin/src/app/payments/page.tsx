import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import type { MerchantQuotesSnapshotView } from '@/components/desktop/sales-quotes'
import { ListCap, pageNumber } from '@/components/list-cap'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { getPaymentCopy } from '@/components/sales/payment-messages'
import { EMPTY_PAYMENT_CHANNELS, PAYMENT_STATUS_KEYS, type PaymentWorkbenchSnapshot } from '@/components/sales/payment-model'
import { PaymentRequestsWorkbench } from '@/components/sales/payment-requests-workbench'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function PaymentsPage({ searchParams }: { searchParams?: Promise<{ q?: string; page?: string; status?: string }> } = {}) {
  const params = await searchParams
  const query = typeof params?.q === 'string' ? params.q.trim() : ''
  const page = pageNumber(params?.page)
  const status = PAYMENT_STATUS_KEYS.find((key) => key === params?.status)
  const session = await requireSession()
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const copy = getPaymentCopy(locale)

  const isLocalDemo = await isUnprovisionedLocalDemoSession(session)
  let initialSnapshot: MerchantQuotesSnapshotView | PaymentWorkbenchSnapshot | undefined

  if (isLocalDemo || !hasConfiguredDatabaseUrl()) {
    initialSnapshot = {
      quotes: [],
      paymentRequests: [],
      channels: EMPTY_PAYMENT_CHANNELS,
    }
  } else if (isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      const asked: [string?, number?, string?] = query || status || page > 1 ? [query, page, status] : []
      initialSnapshot = await listMerchantQuotesAndPayments(await getDb(), session, ...asked)
    } catch {
      initialSnapshot = undefined
    }
  }

  // One pager for the requests and for the quotes a new request can be made from: the longer of the two sets its length
  const live = initialSnapshot && 'quoteTotal' in initialSnapshot ? initialSnapshot : null
  const requestTotal = status ? (live?.paymentStatusCounts?.[status] ?? 0) : (live?.paymentRequestTotal ?? 0)

  return (
    <AppShell current="/payments" title={copy.pageTitle}>
      <div className="space-y-6">
        {isLocalDemo ? <LocalDemoNotice locale={locale} /> : null}
        {live ? (
          <ListCap
            locale={locale}
            shown={Math.max(live.paymentRequests.length, live.quotes.length)}
            total={Math.max(requestTotal, live.quoteTotal ?? 0)}
            page={page}
            query={query}
            action="/payments"
            keep={status ? { status } : {}}
          />
        ) : null}
        <PaymentRequestsWorkbench
          key={`${page}:${status ?? ''}:${query}`}
          locale={locale}
          initialSnapshot={initialSnapshot}
          status={status}
          serverFiltered={Boolean(query || status)}
        />
      </div>
    </AppShell>
  )
}
