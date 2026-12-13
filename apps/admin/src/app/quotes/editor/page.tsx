import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { parseDesktopViewState } from '@/components/desktop/sales-view-state'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** 报价与收款完整交互工作台（Figma 2:2 · D04 6:578 + D23 11:1849） */
export default async function QuotesEditorPage({ searchParams }: { searchParams?: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const title = t('nav.quotes')

  return (
    <AppShell current="/quotes" title={title}>
      <SalesQuotesDesktop locale={locale} initialState={parseDesktopViewState(params.state)} />
    </AppShell>
  )
}
