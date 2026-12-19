import type { Metadata } from 'next'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { ContentWorkbench } from './content-workbench'
import en from './messages/content.en.json'
import zhCN from './messages/content.zh-CN.json'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN
  return { title: copy.title }
}

export default async function ContentWorkbenchPage() {
  await requireSession()
  const locale = await getLocale()
  const uiLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN

  return (
    <AppShell current="/content" title={copy.title}>
      <ContentWorkbench locale={uiLocale} />
    </AppShell>
  )
}
