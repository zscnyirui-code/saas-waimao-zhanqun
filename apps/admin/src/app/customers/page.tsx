import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'
import { parseDesktopViewState } from '@/components/desktop/sales-view-state'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { getDb } from '@/server/db'
import { mayImportContacts, memberMay } from '@/server/member-may'
import { canCreateQuote } from '@/server/quote-buyer'
import { requireSession } from '@/server/session'
import cardEn from './card-scan/en.json'
import cardZhCN from './card-scan/zh-CN.json'
import { loadCustomerRows } from './customer-rows'
import followEn from './follow-ups/en.json'
import followZhCN from './follow-ups/zh-CN.json'
import en from './import/en.json'
import zhCN from './import/zh-CN.json'
import dealsEn from './open-deals/en.json'
import dealsZhCN from './open-deals/zh-CN.json'
import rescheduleEn from './reschedule/en.json'
import rescheduleZhCN from './reschedule/zh-CN.json'

export const dynamic = 'force-dynamic'

/** 客户页面：移动端保留 M10，桌面与响应式工作台直连 CRM 随访与商机基线，并提供详情抽屉与隐私导出/删除确认闭环 */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ state?: string | string[]; throughOn?: string | string[] }> }) {
  const session = await requireSession()
  const customers = await loadCustomerRows(session)
  // Saved contacts only come back from a working database, so the permission read is safe then
  const canQuote = customers ? await canCreateQuote(await getDb(), session) : false
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.customers')
  const importLabel = (locale === 'en' ? en : zhCN).title
  const followUpsLabel = (locale === 'en' ? followEn : followZhCN).title
  const throughOn = typeof params.throughOn === 'string' ? params.throughOn : undefined

  const [canAdd, mayAddOne] = await Promise.all([mayImportContacts(session), memberMay(session, 'inquiry.reply')])

  return (
    <AppShell current="/customers" title={title}>
      {/* The mobile block only says there are no customers yet */}
      {!customers?.rows.length && (
        <div className="md:hidden">
          <MobileCollectionView kind="customers" locale={locale} initialState={parseMobileViewState(params.state)} />
        </div>
      )}

      <nav className="mb-3 flex flex-wrap gap-2">
        {[
          ...(mayAddOne ? [{ href: '/customers/card-scan', label: (locale === 'en' ? cardEn : cardZhCN).title }] : []),
          { href: '/customers/directory', label: locale === 'en' ? 'Contacts' : '联系人' },
        ].map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink"
          >
            {link.label}
          </Link>
        ))}
      </nav>
      {customers?.truncated && (
        <p className="mb-3 text-sm text-ink-muted">
          {locale === 'en'
            ? 'Showing the 500 most recently active customers. Search all of them under Contacts.'
            : '仅显示最近有往来的 500 位客户，全部客户请到“联系人”中查找。'}
        </p>
      )}
      <SalesCustomersDesktop
        items={customers?.rows}
        locale={locale}
        initialState={parseDesktopViewState(params.state)}
        importHref="/customers/import"
        importLabel={importLabel}
        followUpsHref="/customers/follow-ups"
        followUpsLabel={followUpsLabel}
        openDealsLabel={(locale === 'en' ? dealsEn : dealsZhCN).title}
        rescheduleDealsLabel={(locale === 'en' ? rescheduleEn : rescheduleZhCN).title}
        liveCrm={true}
        routeEntryGuard={true}
        throughOn={throughOn}
        privacyTenantId={session.tenantId}
        canQuote={canQuote}
        canAdd={canAdd}
        canFollowUp={mayAddOne}
      />
    </AppShell>
  )
}
