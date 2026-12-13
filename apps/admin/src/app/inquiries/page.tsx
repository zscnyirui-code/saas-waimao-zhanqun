import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** 手机后台 M02「询盘」页面与加载/空/出错三态（Figma 2:3 · 2292:10661 / 10741 / 10816） */
export default async function InquiriesPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.inquiries')

  return (
    <AppShell current="/inquiries" title={title}>
      <MobileCollectionView kind="inquiries" locale={locale} initialState={parseMobileViewState(params.state)} />
    </AppShell>
  )
}
