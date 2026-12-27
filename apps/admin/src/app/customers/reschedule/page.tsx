import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { loadDealWorkspace } from '@/app/customers/open-deals/workspace'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import { DealReschedule } from './deal-reschedule'
import en from './en.json'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function DealReschedulePage() {
  const workspace = await loadDealWorkspace(await requireSession())
  const t = (await getLocale()) === 'en' ? en : zhCN
  return (
    <AppShell current="/customers/reschedule" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/customers" prefetch={false}>
            {t.back}
          </Link>
        </Button>
        <h1 className="type-h2 text-ink">{t.title}</h1>
        <DealReschedule key={randomUUID()} t={t} details={workspace?.details} />
      </div>
    </AppShell>
  )
}
