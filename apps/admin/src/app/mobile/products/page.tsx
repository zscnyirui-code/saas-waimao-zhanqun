import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import en from '../../products/custom-attributes/new/en.json'
import zhCN from '../../products/custom-attributes/new/zh-CN.json'
import { MobileProductsPublishCard } from './mobile-products-publish'

export const dynamic = 'force-dynamic'

/** 手机后台 M11「产品」与 M08「简易发布」移动视图（Figma 2:3 · 2292:10119 / 57:211），与桌面 /products 并存零冲突 */
export default async function MobileProductsPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.products')

  return (
    <AppShell current="/products" title={title}>
      <MobileCollectionView kind="products" locale={locale} initialState={parseMobileViewState(params.state)} desktopHref="/products" />
      <div className="mx-auto mt-4 max-w-2xl">
        <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
          <Link href="/products/custom-attributes/new">{(locale === 'en' ? en : zhCN).add}</Link>
        </Button>
      </div>
      <MobileProductsPublishCard locale={locale} />
    </AppShell>
  )
}
