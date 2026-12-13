import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import { CustomAttribute } from './custom-attribute'
import en from './en.json'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function NewCustomAttributePage() {
  await requireSession()
  const t = (await getLocale()) === 'en' ? en : zhCN
  return (
    <AppShell current="/products/custom-attributes/new" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/mobile/products">{t.back}</Link>
        </Button>
        <h1 className="text-xl font-bold text-ink">{t.title}</h1>
        {/* 仅当前服务端视图拥有草稿与请求，不将身份信息作为客户端属性。 */}
        <CustomAttribute key={randomUUID()} t={t} />
      </div>
    </AppShell>
  )
}
