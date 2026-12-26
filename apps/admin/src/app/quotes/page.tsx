import { randomUUID } from 'node:crypto'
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

/** 报价与收款主页面：直接承载完整交互桌面工作台，并在下方原样挂载既有 DisputeEvidence 只读争议举证队列 */
export default async function QuotesPage({ searchParams }: { searchParams?: Promise<{ q?: string | string[]; page?: string }> } = {}) {
  const session = await requireSession()
  const params = await searchParams
  const rawQuery = params?.q
  const page = pageNumber(params?.page)
  const query = typeof rawQuery === 'string' ? rawQuery.trim() : ''
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const title = t('nav.quotes')

  let initialSnapshot: MerchantQuotesSnapshotView | null = null
  let workspaceIncoterms: string[] = []
  if (hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listMerchantQuotesAndPaymentsWithCustomers(await getDb(), session, ...listArgs(query, page))
    } catch {
      initialSnapshot = null
    }
    try {
      workspaceIncoterms = (await readIncoterms(await getDb(), session)).incoterms
    } catch {
      // No company profile or no right to read it: the form keeps the full list.
    }
  }

  // 争议举证队列只给能看退款的成员（所有者、财务）
  const showDisputes = await memberMay(session, 'refund.create', 'read')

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
            />
          </div>
        ) : null}
        <SalesQuotesDesktop
          key={`${page}:${query}`}
          locale={locale}
          title={title}
          showBreadcrumb={false}
          liveEnabled={true}
          initialSnapshot={initialSnapshot}
          canCreate={await memberMay(session, 'quote.create')}
          canManagePayments={await memberMay(session, 'psp.manage')}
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
