import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'
import { parseDesktopViewState } from '@/components/desktop/sales-view-state'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { requireSession } from '@/server/session'
import followEn from './follow-ups/en.json'
import followZhCN from './follow-ups/zh-CN.json'
import en from './import/en.json'
import zhCN from './import/zh-CN.json'
import dealsEn from './open-deals/en.json'
import dealsZhCN from './open-deals/zh-CN.json'
import rescheduleEn from './reschedule/en.json'
import rescheduleZhCN from './reschedule/zh-CN.json'

export const dynamic = 'force-dynamic'

/** 客户页面：移动端保留 M10（Figma 2:3 · 2292:9945），桌面端呈现 D03/D25 客户表与详情抽屉（Figma 2:2 · 6:329 / 26:2004） */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.customers')
  const importLabel = (locale === 'en' ? en : zhCN).title
  const followUpsLabel = (locale === 'en' ? followEn : followZhCN).title

  return (
    <AppShell current="/customers" title={title}>
      <div className="md:hidden">
        <MobileCollectionView kind="customers" locale={locale} initialState={parseMobileViewState(params.state)} />
      </div>

      <SalesCustomersDesktop
        locale={locale}
        initialState={parseDesktopViewState(params.state)}
        importHref="/customers/import"
        importLabel={importLabel}
        followUpsHref="/customers/follow-ups"
        followUpsLabel={followUpsLabel}
        openDealsLabel={(locale === 'en' ? dealsEn : dealsZhCN).title}
        rescheduleDealsLabel={(locale === 'en' ? rescheduleEn : rescheduleZhCN).title}
      />
    </AppShell>
  )
}
