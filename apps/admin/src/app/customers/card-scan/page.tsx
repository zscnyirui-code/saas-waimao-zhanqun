import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { isGoogleVisionConfigured } from '@/server/card-ocr'
import { requireSession } from '@/server/session'
import { CardScan } from './card-scan'
import en from './en.json'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function CardScanPage() {
  const blocked = await roleGate(await requireSession(), 'cardScan', '/customers')
  if (blocked) return blocked
  const t = (await getLocale()) === 'en' ? en : zhCN
  const ocrConfigured = isGoogleVisionConfigured()
  return (
    <AppShell current="/customers" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/customers">{t.back}</Link>
        </Button>
        <h1 className="text-xl font-bold text-ink">{t.title}</h1>
        {/* 换了服务端上下文（比如切换工作区）就丢掉上一张名片的草稿 */}
        <CardScan key={randomUUID()} t={t} ocrConfigured={ocrConfigured} />
      </div>
    </AppShell>
  )
}
