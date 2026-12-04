// /quotes 报价与收款（Figma D04）：统计卡、类型标签、状态筛选与搜索、桌面表格、手机卡片。筛选都在地址里（GET）。
// D04 里的收款单、对账、退款与争议标签属于 E3/E4，不在本页。
import { Eye, FileText, PenLine, Search, Send } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { formatMoney } from '@/app/customers/shared'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, Input, Label, Select } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { listInquiries } from '@/server/inquiries'
import { load } from '@/server/page-load'
import { listQuotes, QUOTE_KINDS, QUOTE_STATUSES, quoteCapabilities, quoteStats } from '@/server/quotes'
import { requireSession } from '@/server/session'
import { NewQuoteDialog } from './new-quote-dialog'
import { filterFrom, hrefWith, type SP, STATUS_TONE } from './shared'

export const dynamic = 'force-dynamic'

function Stat({ label, value, sub, icon }: { label: string; value: ReactNode; sub?: ReactNode; icon: ReactNode }) {
  return (
    <li className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm text-ink-muted">{label}</span>
        <span aria-hidden="true" className="flex size-7 items-center justify-center rounded-[var(--radius-control)] bg-brand-soft text-brand">
          {icon}
        </span>
      </div>
      <p className="mt-2 text-xl font-semibold tabular-nums md:text-2xl">{value}</p>
      {sub ? <p className="mt-1 text-xs text-ok">{sub}</p> : null}
    </li>
  )
}

export default async function QuotesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('quotes')
  const tAll = await getTranslations()
  const f = await getFormatter()
  const locale = await getLocale()
  const filter = filterFrom(sp)
  const res = await load(async (db) => {
    const [list, stats, caps] = await Promise.all([listQuotes(db, session, filter), quoteStats(db, session), quoteCapabilities(db, session)])
    const inquiries = caps.canCreate
      ? await listInquiries(db, session, { pageSize: 50 })
          .then((r) => r.items.map((i) => ({ id: i.id, label: [i.buyerCompany ?? i.buyerName, i.subject].filter(Boolean).join(' · ').slice(0, 80) })))
          .catch(() => [])
      : []
    return { list, stats, caps, inquiries }
  })
  const money = (totals: { currency: string; amountMinor: number }[]) => totals.map((m) => formatMoney(m, locale)).join(' + ')

  return (
    <AppShell current="/quotes" title={t('title')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="sr-only md:not-sr-only">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t('subtitle')}</p>
        </div>
        {res.ok && res.data.caps.canCreate ? <NewQuoteDialog inquiries={res.data.inquiries} /> : null}
      </div>

      {!res.ok ? (
        <Card className="mt-4 p-5 text-sm">
          {res.reason === 'no_member' ? t('noMember') : res.reason === 'invalid_input' ? tAll('errors.invalid_input') : t('dbDown')}
          {res.reason === 'invalid_input' ? (
            <Link href="/quotes" className="ml-2 text-brand">
              {t('allStatuses')}
            </Link>
          ) : null}
        </Card>
      ) : (
        <>
          <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 md:mt-5 md:gap-4">
            <Stat
              label={t('statAwaiting')}
              value={res.data.stats.awaitingView.count}
              sub={res.data.stats.awaitingView.totals.length ? t('statTotal', { amount: money(res.data.stats.awaitingView.totals) }) : null}
              icon={<Eye size={16} />}
            />
            <Stat label={t('statDrafts')} value={res.data.stats.drafts} icon={<PenLine size={16} />} />
            <Stat
              label={t('statAccepted')}
              value={res.data.stats.acceptedThisMonth.totals.length ? money(res.data.stats.acceptedThisMonth.totals) : res.data.stats.acceptedThisMonth.count}
              icon={<FileText size={16} />}
            />
          </ul>

          {/* 类型标签：链接（mwg: tabs 的导航形态） */}
          <nav aria-label={t('kindLabel')} className="mt-5 border-b border-line">
            <ul className="-mb-px flex gap-4 overflow-x-auto [scrollbar-width:none]">
              {[undefined, ...QUOTE_KINDS].map((k) => {
                const active = (filter.kind ?? undefined) === k
                return (
                  <li key={k ?? 'all'} className="shrink-0">
                    <Link
                      href={hrefWith(filter, { kind: k, page: undefined })}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'ui-interactive inline-flex min-h-10 items-center border-b-2 px-1 text-sm',
                        active ? 'border-brand font-medium text-brand' : 'border-transparent text-ink-muted hover:text-ink',
                      )}
                    >
                      {k ? t(`kind.${k}`) : t('allStatuses').replace(/状态|statuses/i, '') || t('allStatuses')}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </nav>

          <search className="mt-3 block">
            <form method="get" action="/quotes" className="flex flex-wrap gap-2">
              {filter.kind ? <input type="hidden" name="kind" value={filter.kind} /> : null}
              <Label htmlFor="q-status" className="sr-only">
                {t('filterStatus')}
              </Label>
              <Select id="q-status" name="status" defaultValue={filter.status ?? ''} className="w-auto">
                <option value="">{t('allStatuses')}</option>
                <option value="OPEN">{t('openStatus')}</option>
                {QUOTE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`status.${s}`)} ({res.data.list.counts[s]})
                  </option>
                ))}
              </Select>
              <Label htmlFor="q-q" className="sr-only">
                {t('searchLabel')}
              </Label>
              <Input
                id="q-q"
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
              <p className="p-6 text-center text-sm text-ink-muted">{filter.q || filter.status || filter.kind ? t('emptyFiltered') : t('emptyAll')}</p>
            ) : (
              <>
                <table className="hidden w-full text-sm md:table">
                  <caption className="sr-only">{t('title')}</caption>
                  <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colNumber')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colBuyer')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 text-right font-medium">
                        {t('colAmount')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colValid')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colStatus')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colOrder')}
                      </th>
                      <th scope="col" className="px-4 py-2.5">
                        <span className="sr-only">{t('open')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {res.data.list.items.map((q) => (
                      <tr key={q.id} className="hover:bg-surface-hover">
                        <th scope="row" className="px-4 py-3 text-left font-semibold text-ink">
                          {q.number ?? t('draftNumber')}
                          {q.revision > 1 ? <span className="ml-1 text-xs font-normal text-ink-muted">{t('revisionShort', { n: q.revision })}</span> : null}
                          <span className="block text-xs font-normal text-ink-subtle">{t(`kind.${q.kind}`)}</span>
                        </th>
                        <td className="px-4 py-3">{q.buyerCompany ?? q.buyerName ?? <span className="text-ink-subtle">{t('noBuyer')}</span>}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{formatMoney({ currency: q.currency, amountMinor: q.totalMinor }, locale)}</td>
                        <td className="px-4 py-3 tabular-nums">{q.validUntil ? f.dateTime(q.validUntil, { dateStyle: 'medium' }) : t('none')}</td>
                        <td className="px-4 py-3">
                          <Badge tone={q.expired ? 'danger' : STATUS_TONE[q.status]}>{q.expired ? t('status.EXPIRED') : t(`status.${q.status}`)}</Badge>
                        </td>
                        <td className="px-4 py-3">{q.orderStatus ? <Badge tone="ok">{t(`orderStatus.${q.orderStatus}`)}</Badge> : t('none')}</td>
                        <td className="px-4 py-3 text-right">
                          <Link
                            href={`/quotes/${q.id}`}
                            className="ui-interactive inline-flex min-h-8 items-center gap-1 rounded-[var(--radius-control)] px-2 text-xs text-brand hover:text-brand-strong"
                            aria-label={`${t('open')} ${q.number ?? t('draftNumber')}`}
                          >
                            {q.status === 'DRAFT' ? (
                              <PenLine aria-hidden="true" size={14} />
                            ) : q.status === 'SENT' ? (
                              <Send aria-hidden="true" size={14} />
                            ) : (
                              <Eye aria-hidden="true" size={14} />
                            )}
                            {t('open')}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <ul className="divide-y divide-line md:hidden">
                  {res.data.list.items.map((q) => (
                    <li key={q.id}>
                      <Link href={`/quotes/${q.id}`} className="ui-interactive block px-4 py-3 hover:bg-surface-hover">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-ink">{q.number ?? t('draftNumber')}</span>
                          <Badge tone={q.expired ? 'danger' : STATUS_TONE[q.status]}>{q.expired ? t('status.EXPIRED') : t(`status.${q.status}`)}</Badge>
                        </div>
                        <p className="mt-0.5 text-sm text-ink-muted">{q.buyerCompany ?? q.buyerName ?? t('noBuyer')}</p>
                        <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                          {[
                            formatMoney({ currency: q.currency, amountMinor: q.totalMinor }, locale),
                            q.validUntil ? f.dateTime(q.validUntil, { dateStyle: 'medium' }) : null,
                            t(`kind.${q.kind}`),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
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
  const t = await getTranslations('quotes')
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
