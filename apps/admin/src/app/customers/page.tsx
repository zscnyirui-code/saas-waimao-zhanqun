import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import followEn from './follow-ups/en.json'
import followZhCN from './follow-ups/zh-CN.json'
import en from './import/en.json'
import zhCN from './import/zh-CN.json'

export const dynamic = 'force-dynamic'

/** 手机后台 M10「客户」页面（Figma 2:3 · 2292:9945） */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.customers')

  return (
    <AppShell current="/customers" title={title}>
      <MobileCollectionView kind="customers" locale={locale} initialState={parseMobileViewState(params.state)} />
      <div className="mx-auto mt-4 flex max-w-2xl flex-wrap gap-3">
        <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
          <Link href="/customers/import">{(locale === 'en' ? en : zhCN).title}</Link>
        </Button>
        <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
          <Link href="/customers/follow-ups">{(locale === 'en' ? followEn : followZhCN).title}</Link>
        </Button>
      </div>
    </AppShell>
  )
}
