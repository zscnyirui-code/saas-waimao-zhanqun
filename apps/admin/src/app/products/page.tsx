import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { ProductsReadonlyShell } from '@/components/desktop/catalog-products-shell'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { PackPreview } from './pack-preview'

export const dynamic = 'force-dynamic'

export default async function ProductsPage() {
  await requireSession()
  const [locale, t] = await Promise.all([getLocale(), getTranslations('nav')])
  const title = t('products')
  return (
    <AppShell current="/products" title={title}>
      <div className="space-y-6">
        <ProductsReadonlyShell locale={locale} showStepper={false} />
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <PackPreview key={randomUUID()} locale={locale} copy={locale === 'en' ? en : zhCN} />
        </div>
      </div>
    </AppShell>
  )
}
