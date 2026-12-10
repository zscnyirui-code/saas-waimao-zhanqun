// /customers 客户与线索（Figma D03）：分段标签、关键词搜索、桌面表格、手机卡片。筛选都在地址里（GET）。
import { Eye, Search } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, Input, Label } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { crmCapabilities, listCompanies, SEGMENTS } from '@/server/crm'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { countryName } from '../inquiries/view'
import { NewCustomerDialog } from './new-customer-dialog'
import { filterFrom, formatMoney, hrefWith, type SP } from './shared'

export const dynamic = 'force-dynamic'

export default async function CustomersPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('customers')
  const tAll = await getTranslations()
  const f = await getFormatter()
  const locale = await getLocale()
  const filter = filterFrom(sp)
  const res = await load(async (db) => {
    const [list, caps] = await Promise.all([listCompanies(db, session, filter), crmCapabilities(db, session)])
    return { list, caps }
  })
  const rel = (d: Date) => {
    const days = Math.floor((Date.now() - d.getTime()) / 86_400_000)
    return days < 1 ? t('today') : f.relativeTime(d)
  }

  return (
    <AppShell current="/customers" title={t('title')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="sr-only md:not-sr-only">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t('subtitle')}</p>
        </div>
        {res.ok && res.data.caps.canWrite ? (
          <div className="flex gap-2">
            <NewCustomerDialog />
          </div>
        ) : null}
      </div>

      {!res.ok ? (
        <Card className="mt-4 p-5 text-sm">
          {res.reason === 'no_member' ? t('noMember') : res.reason === 'invalid_input' ? tAll('errors.invalid_input') : t('dbDown')}
        </Card>
      ) : (
        <>
          <div className="mt-4 flex flex-col gap-3 md:mt-5 md:flex-row md:items-center md:justify-between">
            <nav aria-label={t('title')}>
              <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 py-1 [scrollbar-width:none]">
                {SEGMENTS.map((s) => {
                  const active = (filter.segment ?? 'all') === s
                  return (
                    <li key={s} className="shrink-0">
                      <Link
                        href={hrefWith(filter, { segment: s, page: undefined })}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'ui-interactive inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm',
                          active ? 'border-ink bg-ink text-white' : 'border-line bg-surface text-ink hover:bg-surface-hover',
                        )}
                      >
                        {t(`segment.${s}`)}
                        <span className={cn('text-xs', active ? 'text-white/70' : 'text-ink-subtle')}>{res.data.list.counts[s]}</span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </nav>
            <search>
              <form method="get" action="/customers" className="flex gap-2">
                {filter.segment ? <input type="hidden" name="segment" value={filter.segment} /> : null}
                <Label htmlFor="c-q" className="sr-only">
                  {t('searchLabel')}
                </Label>
                <Input
                  id="c-q"
                  name="q"
                  type="search"
                  defaultValue={filter.q ?? ''}
                  maxLength={100}
                  placeholder={t('searchLabel')}
                  className="md:w-72"
                  autoCapitalize="none"
                  spellCheck={false}
                />
                <Button type="submit" variant="outline">
                  <Search aria-hidden="true" size={16} />
                  <span className="sr-only md:not-sr-only">{t('search')}</span>
                </Button>
              </form>
            </search>
          </div>

          <Card className="mt-3 overflow-hidden">
            {res.data.list.items.length === 0 ? (
              <p className="p-6 text-center text-sm text-ink-muted">
                {filter.q || (filter.segment && filter.segment !== 'all') ? t('emptyFiltered') : t('emptyAll')}
              </p>
            ) : (
              <>
                {/* 桌面：表格（表头语义，mwg: responsive-table） */}
                <table className="hidden w-full text-sm md:table">
                  <caption className="sr-only">{t('title')}</caption>
                  <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colCompany')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colContact')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colCountry')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        {t('colInquiries')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colWon')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colLast')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colTags')}
                      </th>
                      <th scope="col" className="px-4 py-2.5">
                        <span className="sr-only">{t('view')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {
                      await Promise.all(
                        res.data.list.items.map(async (c) => (
                          <tr key={c.id} className="hover:bg-surface-hover">
                            <th scope="row" className="px-4 py-3 text-left font-semibold text-ink">
                              <Link href={`/customers/${c.id}`} className="ui-interactive rounded hover:text-brand">
                                {c.name}
                              </Link>
                            </th>
                            <td className="px-4 py-3 text-ink">{c.primaryContact?.name ?? t('noValue')}</td>
                            <td className="px-4 py-3 text-ink">{(await countryName(c.country)) ?? t('noValue')}</td>
                            <td className="px-4 py-3 text-right tabular-nums">{c.inquiryCount}</td>
                            <td className="px-4 py-3 tabular-nums">
                              {c.wonAmounts.length ? c.wonAmounts.map((m) => formatMoney(m, locale)).join(' + ') : t('noValue')}
                            </td>
                            <td className="px-4 py-3 text-ink-muted">{rel(c.lastInteractionAt)}</td>
                            <td className="px-4 py-3">
                              <span className="flex flex-wrap gap-1">
                                {c.tags.slice(0, 2).map((tag) => (
                                  <Badge key={tag} tone="brand">
                                    {tag}
                                  </Badge>
                                ))}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <Link
                                href={`/customers/${c.id}`}
                                className="ui-interactive inline-flex items-center gap-1 rounded text-xs text-brand hover:text-brand-strong"
                              >
                                <Eye aria-hidden="true" size={14} />
                                {t('view')}
                                <span className="sr-only">{c.name}</span>
                              </Link>
                            </td>
                          </tr>
                        )),
                      )
                    }
                  </tbody>
                </table>
                {/* 手机：卡片 */}
                <ul className="divide-y divide-line md:hidden">
                  {
                    await Promise.all(
                      res.data.list.items.map(async (c) => (
                        <li key={c.id}>
                          <Link href={`/customers/${c.id}`} className="ui-interactive block px-4 py-3.5 hover:bg-surface-hover">
                            <div className="flex items-start justify-between gap-3">
                              <span className="min-w-0 truncate text-sm font-semibold">{c.name}</span>
                              <span className="shrink-0 text-xs text-ink-subtle">{rel(c.lastInteractionAt)}</span>
                            </div>
                            <p className="mt-0.5 truncate text-xs text-ink-muted">
                              {[c.primaryContact?.name, await countryName(c.country)].filter(Boolean).join(' · ') || t('noValue')}
                            </p>
                            <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                              <span>
                                {t('colInquiries')} {c.inquiryCount}
                              </span>
                              {c.wonAmounts.length ? <span>· {c.wonAmounts.map((m) => formatMoney(m, locale)).join(' + ')}</span> : null}
                              {c.tags.slice(0, 2).map((tag) => (
                                <Badge key={tag} tone="brand">
                                  {tag}
                                </Badge>
                              ))}
                            </p>
                          </Link>
                        </li>
                      )),
                    )
                  }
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
  const t = await getTranslations('customers')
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
