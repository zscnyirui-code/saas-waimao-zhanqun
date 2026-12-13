import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import en from './en.json'
import { StorageUsage } from './storage-usage'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function StorageUsagePage() {
  const session = await requireSession()
  const [locale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const t = locale === 'en' ? en : zhCN
  return (
    <AppShell current="/assets/usage" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/assets">{t.back}</Link>
        </Button>
        <h1 className="text-xl font-bold text-ink">{t.title}</h1>
        {/* 每次服务端重新解析视图均清空上次用量，不把账号或租户信息交给客户端。 */}
        {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <StorageUsage key={randomUUID()} t={t} />}
      </div>
    </AppShell>
  )
}
