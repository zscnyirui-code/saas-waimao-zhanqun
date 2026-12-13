import { getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { PendingSyncPages } from './pending-sync-pages'

export const dynamic = 'force-dynamic'

export default async function FactsPage() {
  await requireSession()
  const t = await getTranslations('nav')
  const title = t('facts')

  return (
    <AppShell current="/facts" title={title}>
      <h1 className="sr-only md:not-sr-only md:text-[28px] md:font-bold">{title}</h1>
      <PendingSyncPages />
    </AppShell>
  )
}
