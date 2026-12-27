import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import { CustomAttribute } from './custom-attribute'
import en from './en.json'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function NewCustomAttributePage(props?: { searchParams?: Promise<{ from?: string | string[] }> }) {
  const blocked = await roleGate(await requireSession(), 'attributes', '/products')
  if (blocked) return blocked
  const t = (await getLocale()) === 'en' ? en : zhCN
  const from = (await props?.searchParams)?.from
  // A source is a tag, never a URL. Missing, repeated and unknown tags keep the mobile return.
  const back = from === 'products' ? '/products' : from === 'catalog' ? '/products/catalog' : '/mobile/products'
  return (
    <AppShell current="/products/custom-attributes/new" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href={back} prefetch={false}>
            {t.back}
          </Link>
        </Button>
        <h1 className="text-xl font-bold text-ink">{t.title}</h1>
        {/* 仅当前服务端视图拥有草稿与请求，不将身份信息作为客户端属性。 */}
        <CustomAttribute key={randomUUID()} t={t} />
      </div>
    </AppShell>
  )
}
