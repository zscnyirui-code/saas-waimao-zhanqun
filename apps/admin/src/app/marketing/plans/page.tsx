import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { OpsMarketingWorkbench } from '@/components/desktop/ops-marketing-workbench'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function MarketingPlansPage() {
  await requireSession()
  const title = (await getTranslations('nav'))('marketingPlans')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  return (
    <AppShell current="/marketing/plans" title={title}>
      <OpsMarketingWorkbench locale={locale} defaultTab="plans" live />
    </AppShell>
  )
}
