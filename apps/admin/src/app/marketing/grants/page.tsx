import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { OpsMarketingWorkbench } from '@/components/desktop/ops-marketing-workbench'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function MarketingGrantsPage() {
  const session = await requireSession()
  const title = (await getTranslations('nav'))('marketingGrants')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  return (
    <AppShell current="/marketing/grants" title={title}>
      <OpsMarketingWorkbench locale={locale} defaultTab="grants" live canViewAccounts={await memberMay(session, 'social.connect', 'read')} />
    </AppShell>
  )
}
