// /inquiries 询盘收件箱（Figma D02 桌面三栏、M02 手机列表）。筛选全部放在地址里（GET），可分享、可后退。
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Card } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import {
  countInquiriesByStatus,
  getInquiry,
  INQUIRY_STATUSES,
  type InquiryFilter,
  inquiryCapabilities,
  listAssignableMembers,
  listInquiries,
} from '@/server/inquiries'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { ActionsPanel } from './actions-panel'
import { ExportDialog } from './export-dialog'
import { FilterBar } from './filter-bar'
import { filterFrom, hrefWith, one, type SP } from './shared'
import { BuyerCard, InquiryBody, InquiryListRow, Timeline } from './view'

export const dynamic = 'force-dynamic'

export default async function InquiriesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('inquiries')
  const tc = await getTranslations()
  const uiLocale = await getLocale()
  const filter = filterFrom(sp)
  const selectedId = one(sp.id)

  const res = await load(async (db) => {
    const [list, counts, members, caps] = await Promise.all([
      listInquiries(db, session, filter),
      countInquiriesByStatus(db, session),
      listAssignableMembers(db, session),
      inquiryCapabilities(db, session),
    ])
    const selectedFirst = selectedId ?? list.items[0]?.id
    const detail = selectedFirst ? await getInquiry(db, session, selectedFirst, uiLocale).catch(() => null) : null
    return { list, counts, members, detail, caps }
  })

  const exportFilter = Object.fromEntries(
    Object.entries({ status: filter.status, assignee: filter.assignee, country: filter.country, quality: filter.quality, q: filter.q }).filter(([, v]) => v),
  ) as Record<string, string>
  const exportError = one(sp.export)

  return (
    <AppShell current="/inquiries" title={t('title')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="sr-only md:not-sr-only">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t('subtitle')}</p>
        </div>
        {res.ok && res.data.caps.canExport ? (
          <div className="hidden gap-2 md:flex">
            <ExportDialog filter={exportFilter} badCode={exportError === 'bad_code'} />
          </div>
        ) : null}
      </div>
      {exportError && exportError !== 'bad_code' ? (
        <p role="alert" className="mt-3 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-sm text-danger">
          {t('exportFailed', {
            reason: tc(
              `errors.${exportError === 'bad_code' ? 'invalid_input' : ['forbidden', 'precondition_failed', 'invalid_input'].includes(exportError) ? exportError : 'internal'}` as 'errors.internal',
            ),
          })}
        </p>
      ) : null}

      {!res.ok ? (
        <Card className="mt-4 p-5 md:mt-6">
          <p className="text-sm text-ink">
            {res.reason === 'no_member' ? t('noMember') : res.reason === 'invalid_input' ? tc('errors.invalid_input') : t('dbDown')}
          </p>
          {res.reason === 'invalid_input' ? (
            <Link href="/inquiries" className="mt-2 inline-block text-sm text-brand">
              {t('clearFilters')}
            </Link>
          ) : null}
        </Card>
      ) : (
        <>
          {/* 状态标签页：链接，不自动提交表单（mwg: forms）；横向放不下时可滚动（mwg: tabs） */}
          <nav aria-label={t('filterStatus')} className="mt-1 flex items-center gap-3 md:mt-5">
            <ul className="-mx-1 flex min-w-0 flex-1 gap-2 overflow-x-auto px-1 py-1 [scrollbar-width:none]">
              {[undefined, ...INQUIRY_STATUSES.filter((s) => s !== 'LOST')].map((s) => {
                const active = (filter.status ?? undefined) === s
                const n = s === undefined ? res.data.counts.all : res.data.counts[s]
                return (
                  <li key={s ?? 'all'} className="shrink-0">
                    <Link
                      href={hrefWith({ ...filter, status: s }, { page: undefined })}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'ui-interactive inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium',
                        active ? 'border-ink bg-ink text-white' : 'border-line bg-surface text-ink hover:bg-surface-hover',
                      )}
                    >
                      {s === undefined ? t('all') : t(`status.${s}`)}
                      <span className={cn('text-xs', active ? 'text-white/70' : 'text-ink-subtle')}>{n}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
            <Link
              href={hrefWith(filter, { assignee: filter.assignee === 'me' ? undefined : 'me', page: undefined })}
              aria-pressed={filter.assignee === 'me'}
              className="ui-interactive hidden shrink-0 items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 text-sm text-ink-muted hover:text-ink md:inline-flex"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-4 items-center justify-center rounded border',
                  filter.assignee === 'me' ? 'border-brand bg-brand text-white' : 'border-line-strong',
                )}
              >
                {filter.assignee === 'me' ? '✓' : ''}
              </span>
              {t('onlyMine')}
            </Link>
          </nav>

          <FilterBar filter={filter} members={res.data.members} />

          <div className="mt-3 grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)_17rem] xl:grid-cols-[22rem_minmax(0,1fr)_19rem]">
            <Card aria-label={t('title')} className="self-start overflow-hidden">
              {res.data.list.items.length === 0 ? (
                <p className="p-6 text-center text-sm text-ink-muted">{Object.values(exportFilter).length > 0 ? t('emptyFiltered') : t('emptyAll')}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {res.data.list.items.map((item) => (
                    <InquiryListRow
                      key={item.id}
                      item={item}
                      href={hrefWith(filter, { id: item.id })}
                      mobileHref={`/inquiries/${item.id}`}
                      selected={res.data.detail?.id === item.id}
                    />
                  ))}
                </ul>
              )}
              <Pager filter={filter} total={res.data.list.total} pageSize={res.data.list.pageSize} />
            </Card>

            {res.data.detail ? (
              <>
                <Card aria-labelledby="detail-title" className="hidden self-start p-5 lg:block">
                  <h2 id="detail-title" className="mb-3 text-lg font-semibold">
                    {[res.data.detail.buyerName ?? t('unknownBuyer'), res.data.detail.buyerCompany].filter(Boolean).join(' · ')}
                  </h2>
                  <InquiryBody inquiry={res.data.detail} uiLocale={uiLocale} />
                  <div className="mt-5 border-t border-line pt-5">
                    {res.data.detail.allowedNextStatuses.length === 0 ? (
                      <p className="text-sm text-ink-muted">{t('readOnly')}</p>
                    ) : (
                      <ActionsPanel
                        key={res.data.detail.id}
                        id={res.data.detail.id}
                        status={res.data.detail.status}
                        allowed={res.data.detail.allowedNextStatuses}
                        assigneeId={res.data.detail.assigneeId}
                        members={res.data.members}
                        tags={res.data.detail.tags}
                      />
                    )}
                  </div>
                </Card>
                <div className="hidden content-start gap-4 lg:grid">
                  <BuyerCard
                    inquiry={res.data.detail}
                    assigneeName={res.data.members.find((m) => m.userId === res.data.detail?.assigneeId)?.displayName ?? null}
                  />
                  <Timeline inquiry={res.data.detail} names={new Map(res.data.members.map((m) => [m.userId, m.displayName]))} />
                </div>
              </>
            ) : (
              <Card className="hidden p-6 text-sm text-ink-muted lg:col-span-2 lg:block">{t('selectHint')}</Card>
            )}
          </div>
        </>
      )}
    </AppShell>
  )
}

async function Pager({ filter, total, pageSize }: { filter: InquiryFilter & { page: number }; total: number; pageSize: number }) {
  const t = await getTranslations('inquiries')
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages <= 1) return null
  const link = 'ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line px-3 text-sm hover:bg-surface-hover'
  return (
    <nav aria-label={t('pagination')} className="flex items-center justify-between gap-2 border-t border-line px-4 py-3 text-xs text-ink-muted">
      {filter.page > 1 ? (
        <Link className={link} href={hrefWith(filter, { page: filter.page - 1, id: undefined })}>
          {t('prev')}
        </Link>
      ) : (
        <span />
      )}
      <span>{t('pageOf', { page: filter.page, pages })}</span>
      {filter.page < pages ? (
        <Link className={link} href={hrefWith(filter, { page: filter.page + 1, id: undefined })}>
          {t('next')}
        </Link>
      ) : (
        <span />
      )}
    </nav>
  )
}
