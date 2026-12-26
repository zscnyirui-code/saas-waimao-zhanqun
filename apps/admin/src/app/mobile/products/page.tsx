import { isAppError } from '@platform/core'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { type AdminSession, requireSession } from '@/server/session'
import en from '../../products/custom-attributes/new/en.json'
import zhCN from '../../products/custom-attributes/new/zh-CN.json'
import { type MobileProductItem, MobileProductsList } from './mobile-products-list'

export const dynamic = 'force-dynamic'

/** 本工作区已落库的产品；没有读取权限时返回 'forbidden'，不能当成“还没有产品”。 */
async function loadProducts(session: AdminSession): Promise<MobileProductItem[] | 'forbidden'> {
  if (!process.env.DATABASE_URL?.trim()) return []
  try {
    const { products } = await listMerchantProductsSnapshot(await getDb(), session)
    return products.map(({ id, nameZh, modelNo, sku, status }) => ({ id, nameZh, modelNo, sku, status }))
  } catch (error) {
    if (isAppError(error) && error.code === 'forbidden') return 'forbidden'
    throw error
  }
}

/** 手机后台 M11「产品」与 M08「简易发布」移动视图（Figma 2:3 · 2292:10119 / 57:211），与桌面 /products 并存零冲突 */
export default async function MobileProductsPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.products')
  const state = parseMobileViewState(params.state)
  const products = state === 'empty' ? await loadProducts(session) : []

  return (
    <AppShell current="/products" title={title}>
      {products === 'forbidden' || products.length > 0 ? (
        <MobileProductsList
          locale={locale}
          products={products}
          canWrite={products === 'forbidden' || !process.env.DATABASE_URL?.trim() || (await memberMay(session, 'product.manage'))}
        />
      ) : (
        <MobileCollectionView kind="products" locale={locale} initialState={state} desktopHref="/products" />
      )}
      <div className="mx-auto mt-4 max-w-2xl">
        <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
          <Link href="/products/custom-attributes/new">{(locale === 'en' ? en : zhCN).add}</Link>
        </Button>
      </div>
    </AppShell>
  )
}
