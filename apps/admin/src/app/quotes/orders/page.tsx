// E3-10 订单跟踪。

import { AppError } from '@platform/core'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { ListCap, pageNumber } from '@/components/list-cap'
import { merchantMoney } from '@/lib/money'
import { getDb } from '@/server/db'
import { listOrders } from '@/server/order-tracking'
import { requireSession } from '@/server/session'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { OrderList } from './order-list'

export const dynamic = 'force-dynamic'

export default async function OrdersPage({ searchParams }: { searchParams?: Promise<{ q?: string | string[]; page?: string }> } = {}) {
  const params = await searchParams
  const rawQuery = params?.q
  const page = pageNumber(params?.page)
  const query = typeof rawQuery === 'string' ? rawQuery.trim() : ''
  const session = await requireSession()
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN
  const data = await listOrders(await getDb(), session, query, page).catch((error) => {
    if (error instanceof AppError && error.code === 'forbidden') return null
    throw error
  })
  const format = (minor: string, currency: string) => merchantMoney(minor, currency)

  return (
    <AppShell current="/quotes" title={copy.title}>
      <div className="mx-auto w-full min-w-0 max-w-3xl space-y-5">
        <header className="space-y-1.5">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.intro}</p>
          <Link href="/quotes" className="inline-flex min-h-11 items-center font-medium text-brand underline">
            {copy.back}
          </Link>
        </header>
        {data ? <ListCap locale={locale} shown={data.orders.length} total={data.total} page={page} query={query} action="/quotes/orders" /> : null}
        {data ? (
          <OrderList
            copy={copy}
            canWrite={data.canWrite}
            orders={data.orders.map((o) => ({
              ...o,
              total: format(o.totalMinor, o.currency),
              outstanding: o.outstandingMinor === '0' ? null : format(o.outstandingMinor, o.currency),
            }))}
          />
        ) : (
          <p className="type-body text-ink">{copy.forbidden}</p>
        )}
      </div>
    </AppShell>
  )
}
