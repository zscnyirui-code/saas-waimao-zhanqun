import { randomUUID } from 'node:crypto'
import { isAppError } from '@platform/core'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { type MerchantProductsSnapshotView, ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { loadProductSettings } from '@/server/product-category-setting'
import { requireSession } from '@/server/session'
import { CategoriesPanel } from './categories-panel'
import attributeEn from './custom-attributes/new/en.json'
import attributeZh from './custom-attributes/new/zh-CN.json'
import categoriesEn from './messages/categories-en.json'
import categoriesZh from './messages/categories-zh-CN.json'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { PackPreview } from './pack-preview'
import { PriceDisplayPanel } from './price-display-panel'

export const dynamic = 'force-dynamic'

export default async function ProductsPage() {
  const session = await requireSession()
  const [locale, t] = await Promise.all([getLocale(), getTranslations('nav')])
  const title = t('products')

  const categoriesCopy = locale === 'en' ? categoriesEn : categoriesZh
  let initialSnapshot: MerchantProductsSnapshotView | null = null
  // null: nothing to show (no database, or a role without product access); 'unavailable': reading failed.
  let settings: Awaited<ReturnType<typeof loadProductSettings>> | 'unavailable' | null = null
  if (hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listMerchantProductsSnapshot(await getDb(), session)
    } catch {
      initialSnapshot = null
    }
    try {
      settings = await loadProductSettings(await getDb(), session)
    } catch (error) {
      settings = isAppError(error) && error.code === 'forbidden' ? null : 'unavailable'
    }
  }

  return (
    <AppShell current="/products" title={title}>
      <div className="space-y-6">
        <ProductsCatalogWorkbench
          locale={locale}
          attributeEntry={{ source: 'products', label: (locale === 'en' ? attributeEn : attributeZh).add }}
          showBreadcrumb={false}
          liveEnabled={true}
          initialSnapshot={initialSnapshot}
          canWrite={await memberMay(session, 'product.manage')}
        />
        {settings === 'unavailable' && <p className="text-sm text-ink-muted">{categoriesCopy.unavailable}</p>}
        {settings && settings !== 'unavailable' && (
          <>
            <CategoriesPanel copy={categoriesCopy} initial={settings.categories} canWrite={settings.canWrite} />
            <PriceDisplayPanel copy={categoriesCopy} initial={settings.priceDisplay} canWrite={settings.canWrite} />
          </>
        )}
        <section data-pack-preview-section="" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <PackPreview key={randomUUID()} locale={locale} copy={locale === 'en' ? en : zhCN} />
        </section>
      </div>
    </AppShell>
  )
}
