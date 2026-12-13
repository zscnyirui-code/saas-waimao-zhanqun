import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** 手机后台 M11「产品」移动视图（Figma 2:3 · 2292:10119），与桌面 /products 并存零冲突 */
export default async function MobileProductsPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.products')

  return (
    <AppShell current="/products" title={title}>
      <MobileCollectionView kind="products" locale={locale} initialState={parseMobileViewState(params.state)} desktopHref="/products" />
    </AppShell>
  )
}
