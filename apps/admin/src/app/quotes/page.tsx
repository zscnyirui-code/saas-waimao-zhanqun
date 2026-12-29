import { randomUUID } from 'node:crypto'
import { isAppError } from '@platform/core'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { ListCap, listArgs, pageNumber } from '@/components/list-cap'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { readIncoterms } from '@/server/company-incoterms'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { listMerchantQuotesAndPaymentsWithCustomers } from '@/server/quote-list'
import { requireSession } from '@/server/session'
import { DisputeEvidence } from './dispute-evidence'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

const STATUS_FILTERS = ['waiting', 'draft', 'sent', 'viewed', 'accepted', 'expired', 'superseded', 'withdrawn'] as const

/** 报价与收款主页面：直接承载完整交互桌面工作台，并在下方原样挂载既有 DisputeEvidence 只读争议举证队列 */
export default async function QuotesPage({ searchParams }: { searchParams?: Promise<{ q?: string | string[]; page?: string; status?: string }> } = {}) {
  const session = await requireSession()
  const params = await searchParams
  const rawQuery = params?.q
  const page = pageNumber(params?.page)
  const query = typeof rawQuery === 'string' ? rawQuery.trim() : ''
  // only "waiting" narrows the read; the other statuses are the list's own filter over the page it holds
  const status = STATUS_FILTERS.find((known) => known === params?.status) ?? ''
  const waiting = status === 'waiting'
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const title = t('nav.quotes')

  let initialSnapshot: MerchantQuotesSnapshotView | null = null
  let workspaceIncoterms: string[] = []
  let refused = false
  let failed = false
  if (hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listMerchantQuotesAndPaymentsWithCustomers(
        await getDb(),
        session,
        ...((waiting ? [query, page, true] : listArgs(query, page)) as [string?, number?, boolean?]),
      )
    } catch (error) {
      // A refused or failed read is never shown as an empty list
      refused = isAppError(error) && error.code === 'forbidden'
      failed = !refused
    }
    try {
      workspaceIncoterms = (await readIncoterms(await getDb(), session)).incoterms
    } catch {
      // No company profile or no right to read it: the form keeps the full list.
    }
  }

  // 争议举证队列只给能看退款的成员（所有者、财务）
  const showDisputes = await memberMay(session, 'refund.create', 'read')

  const access = (locale === 'en' ? en : zhCN).accessRestricted
  if (refused) {
    return (
      <AppShell current="/quotes" title={title}>
        <div data-quotes-access="restricted" className="mx-auto max-w-[1128px] space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-6">
          <p className="type-caption font-medium text-warn">{access.badge}</p>
          <h1 className="type-h2 text-ink">{access.title}</h1>
          <p className="type-body text-ink-muted">{access.description}</p>
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell current="/quotes" title={title}>
      <div className="space-y-6">
        <div className="mx-auto flex max-w-[1128px] justify-end">
          <Link href="/quotes/orders" className="inline-flex min-h-11 items-center font-medium text-brand underline">
            {locale === 'en' ? 'Order tracking' : '订单跟踪'}
          </Link>
        </div>
        {initialSnapshot ? (
          <div className="mx-auto max-w-[1128px]">
            <ListCap
              locale={locale}
              shown={initialSnapshot.quotes.length}
              total={initialSnapshot.quoteTotal ?? initialSnapshot.quotes.length}
              page={page}
              query={query}
              action="/quotes"
              keep={waiting ? { status } : {}}
            />
          </div>
        ) : null}
        <SalesQuotesDesktop
          key={`${page}:${query}:${status}`}
          initialStatus={status}
          locale={locale}
          title={title}
          showBreadcrumb={false}
          liveEnabled={true}
          initialSnapshot={initialSnapshot}
          initialState={failed ? 'error' : 'empty'}
          canCreate={await memberMay(session, 'quote.create')}
          canManagePayments={await memberMay(session, 'psp.manage')}
          canSend={await memberMay(session, 'quote.send')}
          workspaceIncoterms={workspaceIncoterms}
        />
        {showDisputes ? (
          <section
            data-dispute-evidence-section=""
            className="mx-auto max-w-[1128px] rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <DisputeEvidence key={randomUUID()} locale={locale} copy={locale === 'en' ? en : zhCN} />
          </section>
        ) : null}
      </div>
    </AppShell>
  )
}
