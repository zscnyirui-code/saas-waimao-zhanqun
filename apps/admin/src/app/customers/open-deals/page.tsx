import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { isValidUuid } from '@/server/api-http'
import { requireSession } from '@/server/session'
import en from './en.json'
import { NewDeal } from './new-deal'
import { OpenDeals } from './open-deals'
import { loadDealWorkspace } from './workspace'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function OpenDealsPage({ searchParams }: { searchParams?: Promise<{ contact?: string | string[] }> } = {}) {
  const contact = (await searchParams)?.contact
  // anything that is not an id is simply a customer that is not there
  const wanted = typeof contact === 'string' ? contact : undefined
  const workspace = await loadDealWorkspace(await requireSession(), wanted && isValidUuid(wanted) ? wanted : undefined)
  const t = (await getLocale()) === 'en' ? en : zhCN
  return (
    <AppShell current="/customers/open-deals" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/customers" prefetch={false}>
            {t.back}
          </Link>
        </Button>
        <h1 className="type-h2 text-ink">{t.title}</h1>
        {workspace && <NewDeal t={t.create} contacts={workspace.contacts} contactId={wanted} />}
        {/* 服务端重建视图后，当前批次和游标不能沿用。 */}
        <OpenDeals key={randomUUID()} t={t} labels={workspace?.labels} details={workspace?.details} />
      </div>
    </AppShell>
  )
}
