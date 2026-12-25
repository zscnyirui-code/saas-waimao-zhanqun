import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { PlanSettings } from './plan-settings'

export const dynamic = 'force-dynamic'

export default async function MarketingPlansPage() {
  await requireSession()
  const title = (await getTranslations('nav'))('marketingPlans')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  return (
    <AppShell current="/marketing/plans" title={title}>
      <PlanSettings locale={locale} />
    </AppShell>
  )
}
