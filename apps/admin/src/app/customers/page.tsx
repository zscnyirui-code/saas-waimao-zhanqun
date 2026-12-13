import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** 手机后台 M10「客户」页面（Figma 2:3 · 2292:9945） */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.customers')

  return (
    <AppShell current="/customers" title={title}>
      <MobileCollectionView kind="customers" locale={locale} initialState={parseMobileViewState(params.state)} />
    </AppShell>
  )
}
