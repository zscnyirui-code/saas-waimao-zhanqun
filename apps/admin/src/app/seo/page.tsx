import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { parseSeoTab } from './seo-tab'
import { SeoWorkbench } from './seo-workbench'

export const dynamic = 'force-dynamic'

/** 商户后台 SEO 工作台 /seo（Figma 139:10226 S01–S04 + 141:1499 MS01） */
export default async function SeoPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  await requireSession()
  const [locale, params] = await Promise.all([getLocale(), searchParams])
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/seo" title={copy.title}>
      <SeoWorkbench locale={locale} initialTab={parseSeoTab(params.tab)} />
    </AppShell>
  )
}
