import { AppError } from '@platform/core'
import { redirect } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { listSeoPagesMeta, listSiteRedirects } from '@/app/api/seo/_lib/service'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { type SeoInventory, SeoOverview } from './seo-overview'
import { parseSeoTab } from './seo-tab'

export const dynamic = 'force-dynamic'

/** 商户后台 SEO 概览 /seo：只展示本工作区已入库页面与跳转规则；编辑在 /seo/page-meta 与 /seo/redirects。 */
export default async function SeoPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, params] = await Promise.all([getLocale(), searchParams])
  // Old deep links to the workbench tabs go to the screens that store these settings.
  const tab = parseSeoTab(params.tab)
  if (tab === 'pages') redirect('/seo/page-meta')
  if (tab === 'redirects') redirect('/seo/redirects')

  let inventory: SeoInventory | null = null
  let redirectCount = 0
  let denied = false
  try {
    const db = await getDb()
    inventory = await listSeoPagesMeta(db, session)
    redirectCount = (await listSiteRedirects(db, session)).redirects.length
  } catch (error) {
    if (!(error instanceof AppError) || (error.code !== 'forbidden' && error.code !== 'not_found')) throw error
    denied = error.code === 'forbidden'
  }
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/seo" title={copy.live.title}>
      <SeoOverview locale={locale} inventory={inventory} redirectCount={redirectCount} denied={denied} />
    </AppShell>
  )
}
