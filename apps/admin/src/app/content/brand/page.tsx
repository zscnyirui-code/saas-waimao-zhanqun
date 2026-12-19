import type { Metadata } from 'next'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { BrandProfileWorkbench } from './brand-profile-workbench'
import en from './messages/brand.en.json'
import zhCN from './messages/brand.zh-CN.json'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN
  return { title: copy.title }
}

export default async function BrandProfileVisibilityPage() {
  await requireSession()
  const locale = await getLocale()
  const uiLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN

  return (
    <AppShell current="/content" title={copy.title}>
      <BrandProfileWorkbench locale={uiLocale} />
    </AppShell>
  )
}
