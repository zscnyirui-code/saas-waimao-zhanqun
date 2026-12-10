// /products 产品（Figma D09）：状态标签（带数量）、分类下拉与关键词搜索（GET）、桌面表格、手机卡片、新建产品与分类。
// D09 里的“批量导入”属于 B4-09，不在本页。
import { ImageOff, PenLine, Search } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { formatMoney } from '@/app/customers/shared'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, Input, Label, Select } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { load } from '@/server/page-load'
import { listCategories, listProducts, type PRODUCT_STATUSES, productCapabilities } from '@/server/products'
import { requireSession } from '@/server/session'
import { NewCategoryDialog, NewProductDialog } from './new-product-dialog'
import { filterFrom, hrefWith, type SP, STATUS_TONE } from './shared'

export const dynamic = 'force-dynamic'

function Meter({ value, label }: { value: number; label: string }) {
  const tone = value >= 80 ? 'bg-ok' : value >= 50 ? 'bg-warn' : 'bg-danger'
  return (
    <span className="inline-flex items-center gap-2">
      <meter min={0} max={100} low={50} high={79} optimum={100} value={value} className="sr-only">
        {value}%
      </meter>
      <span aria-hidden="true" className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-muted">
        <span className={cn('block h-full rounded-full', tone)} style={{ width: `${value}%` }} />
      </span>
      <span className="text-xs tabular-nums text-ink-muted">
        <span className="sr-only">{label} </span>
        {value}%
      </span>
    </span>
  )
}

export default async function ProductsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('products')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const filter = filterFrom(sp)
  const res = await load(async (db) => {
    const [list, categories, caps] = await Promise.all([listProducts(db, session, filter), listCategories(db, session), productCapabilities(db, session)])
    return { list, categories, caps }
  })
  const price = (p: { currency: string; minMinor: number; maxMinor: number } | null) =>
    p
      ? p.minMinor === p.maxMinor
        ? formatMoney({ currency: p.currency, amountMinor: p.minMinor }, locale)
        : `${formatMoney({ currency: p.currency, amountMinor: p.minMinor }, locale)} – ${formatMoney({ currency: p.currency, amountMinor: p.maxMinor }, locale)}`
      : null

  return (
    <AppShell current="/products" title={t('title')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="sr-only md:not-sr-only">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t('subtitle')}</p>
        </div>
        {res.ok && res.data.caps.canWrite ? (
          <div className="flex gap-2">
            <NewCategoryDialog categories={res.data.categories} />
            <NewProductDialog categories={res.data.categories} />
          </div>
        ) : null}
      </div>

      {!res.ok ? (
        <Card className="mt-4 p-5 text-sm">
          {res.reason === 'no_member' ? t('noMember') : res.reason === 'invalid_input' ? tAll('errors.invalid_input') : t('dbDown')}
          {res.reason === 'invalid_input' ? (
            <Link href="/products" className="ml-2 text-brand">
              {t('allProducts')}
            </Link>
          ) : null}
        </Card>
      ) : (
        <>
          <nav aria-label={t('statusLabel')} className="mt-4 border-b border-line">
            <ul className="-mb-px flex gap-4 overflow-x-auto [scrollbar-width:none]">
              {[undefined, 'ACTIVE', 'DRAFT', 'DISCONTINUED'].map((s) => {
                const active = (filter.status ?? undefined) === s
                const n = s ? res.data.list.counts[s as (typeof PRODUCT_STATUSES)[number]] : res.data.list.counts.all
                return (
                  <li key={s ?? 'all'} className="shrink-0">
                    <Link
                      href={hrefWith(filter, { status: s, page: undefined })}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'ui-interactive inline-flex min-h-10 items-center gap-1 border-b-2 px-1 text-sm',
                        active ? 'border-brand font-medium text-brand' : 'border-transparent text-ink-muted hover:text-ink',
                      )}
                    >
                      {s ? t(`status.${s}`) : t('allProducts')}
                      <span className="text-xs tabular-nums">{n}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </nav>

          <search className="mt-3 block">
            <form method="get" action="/products" className="flex flex-wrap gap-2">
              {filter.status ? <input type="hidden" name="status" value={filter.status} /> : null}
              <Label htmlFor="p-cat" className="sr-only">
                {t('category')}
              </Label>
              <Select id="p-cat" name="category" defaultValue={filter.categoryId ?? ''} className="w-auto max-w-[45%] md:max-w-none">
                <option value="">{t('allCategories')}</option>
                {res.data.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {'  '.repeat(c.depth - 1)}
                    {c.nameZh}
                  </option>
                ))}
              </Select>
              <Label htmlFor="p-q" className="sr-only">
                {t('searchLabel')}
              </Label>
              <Input
                id="p-q"
                name="q"
                type="search"
                defaultValue={filter.q ?? ''}
                maxLength={100}
                placeholder={t('searchLabel')}
                className="min-w-0 flex-1 md:w-72 md:flex-none"
                autoCapitalize="none"
                spellCheck={false}
              />
              <Button type="submit" variant="outline">
                <Search aria-hidden="true" size={16} />
                <span className="sr-only md:not-sr-only">{t('search')}</span>
              </Button>
            </form>
          </search>

          <Card className="mt-3 overflow-hidden">
            {res.data.list.items.length === 0 ? (
              <p className="p-6 text-center text-sm text-ink-muted">{filter.q || filter.status || filter.categoryId ? t('emptyFiltered') : t('emptyAll')}</p>
            ) : (
              <>
                <table className="hidden w-full text-sm md:table">
                  <caption className="sr-only">{t('title')}</caption>
                  <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colProduct')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colModel')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colCategory')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colCompleteness')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        {t('colPrice')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colStatus')}
                      </th>
                      <th scope="col" className="px-4 py-2.5">
                        <span className="sr-only">{t('edit')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {res.data.list.items.map((p) => (
                      <tr key={p.id} className="hover:bg-surface-hover">
                        <th scope="row" className="px-4 py-3 text-left font-medium text-ink">
                          <span className="flex items-center gap-3">
                            <span
                              aria-hidden="true"
                              className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-surface-muted text-ink-subtle"
                            >
                              <ImageOff size={16} />
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate">{p.nameZh}</span>
                              <span className="block text-xs font-normal text-ink-muted">
                                {p.variantCount ? t('variantCount', { n: p.variantCount }) : (p.sku ?? '')}
                              </span>
                            </span>
                          </span>
                        </th>
                        <td className="px-4 py-3 font-mono text-xs">{p.modelNo ?? <span className="font-sans text-ink-subtle">{t('noModel')}</span>}</td>
                        <td className="px-4 py-3 text-ink-muted">{p.category?.path ?? t('noCategory')}</td>
                        <td className="px-4 py-3">
                          <Meter value={p.completeness} label={t('colCompleteness')} />
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {price(p.price) ?? <span className="text-ink-subtle">{t('priceOnInquiry')}</span>}
                        </td>
                        <td className="px-4 py-3">
                          <Badge tone={STATUS_TONE[p.status]}>{t(`status.${p.status}`)}</Badge>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Link
                            href={`/products/${p.id}`}
                            className="ui-interactive inline-flex min-h-8 items-center gap-1 rounded-[var(--radius-control)] px-2 text-xs text-brand hover:text-brand-strong"
                            aria-label={`${t('edit')} ${p.nameZh}`}
                          >
                            <PenLine aria-hidden="true" size={14} />
                            {t('edit')}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <ul className="divide-y divide-line md:hidden">
                  {res.data.list.items.map((p) => (
                    <li key={p.id}>
                      <Link href={`/products/${p.id}`} className="ui-interactive block px-4 py-3 hover:bg-surface-hover">
                        <div className="flex items-start justify-between gap-2">
                          <span className="min-w-0 font-medium text-ink">{p.nameZh}</span>
                          <Badge tone={STATUS_TONE[p.status]}>{t(`status.${p.status}`)}</Badge>
                        </div>
                        <p className="mt-0.5 text-xs text-ink-muted">{[p.modelNo, p.category?.nameZh, price(p.price)].filter(Boolean).join(' · ')}</p>
                        <div className="mt-1.5">
                          <Meter value={p.completeness} label={t('colCompleteness')} />
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <Pager filter={filter} total={res.data.list.total} pageSize={res.data.list.pageSize} />
          </Card>
        </>
      )}
    </AppShell>
  )
}

async function Pager({ filter, total, pageSize }: { filter: ReturnType<typeof filterFrom>; total: number; pageSize: number }) {
  const t = await getTranslations('products')
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages <= 1) return null
  const link = 'ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line px-3 text-sm hover:bg-surface-hover'
  return (
    <nav aria-label={t('pagination')} className="flex items-center justify-between gap-2 border-t border-line px-4 py-3 text-xs text-ink-muted">
      {filter.page > 1 ? (
        <Link className={link} href={hrefWith(filter, { page: filter.page - 1 })}>
          {t('prev')}
        </Link>
      ) : (
        <span />
      )}
      <span>{t('pageOf', { page: filter.page, pages })}</span>
      {filter.page < pages ? (
        <Link className={link} href={hrefWith(filter, { page: filter.page + 1 })}>
          {t('next')}
        </Link>
      ) : (
        <span />
      )}
    </nav>
  )
}
