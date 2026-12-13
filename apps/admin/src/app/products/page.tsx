import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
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
      <h1 className="sr-only md:not-sr-only md:text-[28px] md:font-bold">{title}</h1>
      <PackPreview key={randomUUID()} locale={locale} copy={locale === 'en' ? en : zhCN} />
    </AppShell>
  )
}
