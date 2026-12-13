import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import en from './en.json'
import { Escalation } from './escalation'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function EscalationPage() {
  const session = await requireSession()
  const [locale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const t = locale === 'en' ? en : zhCN
  return (
    <AppShell current="/inquiries/escalation" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/inquiries">{t.back}</Link>
        </Button>
        <h1 className="text-xl font-bold text-ink">{t.title}</h1>
        {/* 重新解析服务端视图时丢弃旧基线与在途请求，不透传用户或租户标识。 */}
        {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <Escalation key={randomUUID()} t={t} />}
      </div>
    </AppShell>
  )
}
