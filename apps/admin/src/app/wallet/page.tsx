import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function WalletPage() {
  await requireSession()
  const title = (await getTranslations('nav'))('wallet')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  return (
    <AppShell current="/wallet" title={title}>
      <OpsWalletWorkbench locale={locale} defaultTab="overview" />
    </AppShell>
  )
}
