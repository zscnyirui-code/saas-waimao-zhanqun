import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import inventoryEn from '../dnt/en.json'
import inventoryZh from '../dnt/zh-CN.json'
import en from './en.json'
import { Unlock } from './unlock'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function UnlockPage() {
  await requireSession()
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const t = locale === 'en' ? { ...inventoryEn, ...en } : { ...inventoryZh, ...zhCN }
  return (
    <AppShell current="/facts/dnt-unlock" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/facts">{t.back}</Link>
        </Button>
        <h1 className="text-xl font-bold text-ink">{t.title}</h1>
        <Unlock key={randomUUID()} locale={locale} t={t} />
      </div>
    </AppShell>
  )
}
