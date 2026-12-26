import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { parseCatalogViewState } from '@/components/desktop/catalog-data'
import { type MerchantProductsSnapshotView, ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { requireSession } from '@/server/session'
import attributeEn from '../custom-attributes/new/en.json'
import attributeZh from '../custom-attributes/new/zh-CN.json'

export const dynamic = 'force-dynamic'

/** 桌面后台 D09/D24 完整交互产品目录工作台（Figma 2:2 · 8:727 / 26:1777） */
export default async function ProductsCatalogPage({ searchParams }: { searchParams?: Promise<{ state?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations('nav'), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const title = t('products')

  let initialSnapshot: MerchantProductsSnapshotView | null = null
  if (hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listMerchantProductsSnapshot(await getDb(), session)
    } catch {
      initialSnapshot = null
    }
  }

  return (
    <AppShell current="/products" title={title}>
      <ProductsCatalogWorkbench
        locale={locale}
        attributeEntry={{ source: 'catalog', label: (locale === 'en' ? attributeEn : attributeZh).add }}
        initialState={parseCatalogViewState(params.state)}
        liveEnabled={true}
        initialSnapshot={initialSnapshot}
        canWrite={await memberMay(session, 'product.manage')}
      />
    </AppShell>
  )
}
