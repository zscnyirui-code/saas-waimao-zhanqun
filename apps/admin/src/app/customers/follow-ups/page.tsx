import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import { loadDealWorkspace } from '../open-deals/workspace'
import { DueFollowUps } from './due-follow-ups'
import en from './en.json'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function DueFollowUpsPage() {
  const workspace = await loadDealWorkspace(await requireSession())
  const t = (await getLocale()) === 'en' ? en : zhCN
  return (
    <AppShell current="/customers/follow-ups" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/customers">{t.back}</Link>
        </Button>
        <h1 className="type-h2 text-ink">{t.title}</h1>
        {/* 服务端重新解析会话时，日期和查询结果都不能沿用。 */}
        <DueFollowUps key={randomUUID()} t={t} labels={workspace?.labels} />
      </div>
    </AppShell>
  )
}
