import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import en from './en.json'
import { Incoterms } from './incoterms'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function IncotermsPage() {
  const session = await requireSession()
  const [locale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const t = locale === 'en' ? en : zhCN
  return (
    <AppShell current="/facts/incoterms" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/facts">{t.back}</Link>
        </Button>
        <h1 className="text-xl font-bold text-ink">{t.title}</h1>
        {/* 服务端重建视图时丢弃旧会话的版本、勾选及在途响应；不发送身份标识。 */}
        {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <Incoterms key={randomUUID()} t={t} canWrite={await memberMay(session, 'fact.manage')} />}
      </div>
    </AppShell>
  )
}
