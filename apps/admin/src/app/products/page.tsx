import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { type MerchantProductsSnapshotView, ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { requireSession } from '@/server/session'
import attributeEn from './custom-attributes/new/en.json'
import attributeZh from './custom-attributes/new/zh-CN.json'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { PackPreview } from './pack-preview'

export const dynamic = 'force-dynamic'

export default async function ProductsPage() {
  const session = await requireSession()
  const [locale, t] = await Promise.all([getLocale(), getTranslations('nav')])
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
      <div className="space-y-6">
        <ProductsCatalogWorkbench
          locale={locale}
          attributeEntry={{ source: 'products', label: (locale === 'en' ? attributeEn : attributeZh).add }}
          showBreadcrumb={false}
          liveEnabled={true}
          loadStoredCopy={true}
          initialSnapshot={initialSnapshot}
        />
        <section data-pack-preview-section="" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <PackPreview key={randomUUID()} locale={locale} copy={locale === 'en' ? en : zhCN} />
        </section>
      </div>
    </AppShell>
  )
}
