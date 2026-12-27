import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { parseDesktopViewState } from '@/components/desktop/sales-view-state'
import { ListCap, listArgs, pageNumber } from '@/components/list-cap'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { readIncoterms } from '@/server/company-incoterms'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { canCreateQuote, type QuoteBuyer, readQuoteBuyer } from '@/server/quote-buyer'
import { listMerchantQuotesAndPaymentsWithCustomers } from '@/server/quote-list'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** 报价与收款完整交互工作台（Figma 2:2 · D04 6:578 + D23 11:1849） */
export default async function QuotesEditorPage({
  searchParams,
}: {
  searchParams?: Promise<{ state?: string | string[]; contact?: string | string[]; q?: string; page?: string }>
}) {
  const session = await requireSession()
  const [locale, t, params] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ?? Promise.resolve<{ state?: string | string[]; contact?: string | string[]; q?: string; page?: string }>({}),
  ])
  const title = t('nav.quotes')
  const asked = listArgs(params.q, params.page)

  let initialSnapshot: MerchantQuotesSnapshotView | null = null
  let workspaceIncoterms: string[] = []
  if (hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listMerchantQuotesAndPaymentsWithCustomers(await getDb(), session, ...asked)
    } catch {
      initialSnapshot = null
    }
    try {
      workspaceIncoterms = (await readIncoterms(await getDb(), session)).incoterms
    } catch {
      // No company profile or no right to read it: the form keeps the full list.
    }
  }

  // Started from a customer: the buyer comes from the contact record, never from the address bar.
  let buyer: QuoteBuyer | null = null
  if (params.contact !== undefined) {
    if (hasConfiguredDatabaseUrl() && typeof params.contact === 'string' && isValidUuid(params.contact)) {
      const db = await getDb()
      // A member who may not create quotes gets no filled form, whatever contact the link names.
      if (await canCreateQuote(db, session)) buyer = await readQuoteBuyer(db, session, params.contact)
    }
    if (!buyer) notFound()
  }

  const workbench = (
    <SalesQuotesDesktop
      key={asked.join(':')}
      locale={locale}
      initialState={parseDesktopViewState(params.state)}
      liveEnabled={true}
      initialSnapshot={initialSnapshot}
      canCreate={await memberMay(session, 'quote.create')}
      canManagePayments={await memberMay(session, 'psp.manage')}
      workspaceIncoterms={workspaceIncoterms}
      buyer={buyer}
    />
  )
  // More quotes than one page, or a search: the pager sits above the workbench
  const total = initialSnapshot?.quoteTotal ?? 0
  const shown = initialSnapshot?.quotes.length ?? 0

  return (
    <AppShell current="/quotes" title={title}>
      {asked.length || total > shown ? (
        <>
          <div className="mx-auto max-w-[1128px]">
            <ListCap
              locale={locale}
              shown={shown}
              total={total}
              page={pageNumber(params.page)}
              query={asked[0] ?? ''}
              action="/quotes/editor"
              keep={buyer ? { contact: buyer.id } : {}}
            />
          </div>
          {workbench}
        </>
      ) : (
        workbench
      )}
    </AppShell>
  )
}
