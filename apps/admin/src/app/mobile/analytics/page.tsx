import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { MobileAnalyticsView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { requireSession } from '@/server/session'
import { MobileAnalyticsDetailPanel } from './mobile-analytics-detail'

export const dynamic = 'force-dynamic'

/** 手机后台 M13「数据」移动视图（Figma 2:3 · 2292:10461），与桌面 /analytics 并存零冲突 */
export default async function MobileAnalyticsPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.analytics')

  return (
    <AppShell current="/analytics" title={title}>
      <MobileAnalyticsView locale={locale} initialState={parseMobileViewState(params.state)} />
      <MobileAnalyticsDetailPanel locale={locale} />
    </AppShell>
  )
}
