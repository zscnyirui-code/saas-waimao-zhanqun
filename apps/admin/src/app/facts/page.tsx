import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import { DntInventory } from './dnt-inventory'
import unlockEn from './dnt-unlock/en.json'
import unlockZh from './dnt-unlock/zh-CN.json'
import en from './incoterms/en.json'
import zhCN from './incoterms/zh-CN.json'
import { PendingSyncPages } from './pending-sync-pages'

export const dynamic = 'force-dynamic'

export default async function FactsPage() {
  await requireSession()
  const [locale, t] = await Promise.all([getLocale(), getTranslations('nav')])
  const title = t('facts')

  return (
    <AppShell current="/facts" title={title}>
      <h1 className="sr-only md:not-sr-only md:text-[28px] md:font-bold">{title}</h1>
      <PendingSyncPages key={randomUUID()} />
      {/* 只重置本次服务端会话下的禁译词查询，不将用户或租户编号交给客户端。 */}
      <DntInventory key={randomUUID()} />
      <div className="mt-4 flex flex-wrap gap-3">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/facts/incoterms">{(locale === 'en' ? en : zhCN).title}</Link>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/facts/dnt-unlock" prefetch={false}>
            {(locale === 'en' ? unlockEn : unlockZh).title}
          </Link>
        </Button>
      </div>
    </AppShell>
  )
}
