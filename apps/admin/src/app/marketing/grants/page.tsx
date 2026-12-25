import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { OpsMarketingWorkbench } from '@/components/desktop/ops-marketing-workbench'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function MarketingGrantsPage() {
  await requireSession()
  const title = (await getTranslations('nav'))('marketingGrants')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  return (
    <AppShell current="/marketing/grants" title={title}>
      <OpsMarketingWorkbench locale={locale} defaultTab="grants" live />
    </AppShell>
  )
}
