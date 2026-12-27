import { ticketReference } from '@platform/core/ticket-reference'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { ResponsiveTable } from '@/components/workbench/primitives'
import en from '@/components/workbench/ticket-live.en.json'
import zhCN from '@/components/workbench/ticket-live.zh-CN.json'
import { getOpsDb } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { listOpsTicketsFromDb, OPS_TICKET_STATUSES, parseOpsTicketListQuery } from '@/server/ops-ticket-list'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  return { title: (locale === 'en' ? en : zhCN).list.title }
}

const FIELD = 'min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink'
const BUTTON =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover'
const LINK = 'inline-flex min-h-11 items-center font-medium text-brand underline-offset-2 hover:underline'

/** 平台运营台 /tickets：全部支持工单（含已解决、已关闭） */
export default async function OpsTicketListPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string | string[]; q?: string | string[]; page?: string | string[] }>
}) {
  const session = await currentOpsCookieSession().catch(() => null)
  if (!session) redirect('/login?next=%2Ftickets')
  const [locale, t, params] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ?? Promise.resolve<{ status?: string | string[]; q?: string | string[]; page?: string | string[] }>({}),
  ])
  const c = locale === 'en' ? en : zhCN
  const query = parseOpsTicketListQuery(params)
  const result = await getOpsDb()
    .then((db) => listOpsTicketsFromDb(db, { ...query, staffId: session.staffId, email: session.email, tenantIds: session.qaTenantIds }))
    .catch(() => null)
  const pageHref = (page: number) =>
    `/tickets?${new URLSearchParams({ ...(query.q ? { q: query.q } : {}), ...(query.status ? { status: query.status } : {}), page: String(page) })}`

  return (
    <OpsShell
      current="/"
      locale={locale}
      title={c.list.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={`${session.email} · ${session.role}`}
    >
      <div className="min-w-0 space-y-4">
        <search>
          <form method="get" action="/tickets" className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-xs text-ink-muted">
              {c.list.searchHint}
              <input type="search" name="q" defaultValue={query.q} maxLength={100} className={FIELD} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              {c.status}
              <select name="status" defaultValue={query.status ?? ''} className={FIELD}>
                <option value="">{c.list.allStatuses}</option>
                {OPS_TICKET_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {c.statuses[status]}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className={BUTTON}>
              {c.list.apply}
            </button>
          </form>
        </search>

        {result ? (
          <ResponsiveTable
            caption={c.list.caption}
            columns={[c.list.number, c.list.subject, c.tenant, c.status, c.created]}
            emptyMessage={c.list.empty}
            rows={result.items.map((ticket) => ({
              id: ticket.id,
              cells: [
                <a key={ticket.id} href={`/tickets/${ticket.id}?tenantId=${ticket.tenantId}`} className={LINK}>
                  {ticketReference(ticket.id)}
                </a>,
                ticket.subject,
                ticket.tenantName,
                c.statuses[ticket.status],
                formatOpsMalaysiaDateTime(ticket.createdAt),
              ],
            }))}
          />
        ) : (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-sm text-danger">
            {c.list.loadFailed}
          </p>
        )}

        {result && (result.hasMore || query.page > 1) ? (
          <nav aria-label={c.list.pagination} className="flex flex-wrap items-center gap-3">
            {query.page > 1 ? (
              <a href={pageHref(query.page - 1)} className={BUTTON}>
                {c.list.previous}
              </a>
            ) : null}
            <span className="text-xs text-ink-muted">
              {c.list.page} {query.page}
            </span>
            {result.hasMore ? (
              <a href={pageHref(query.page + 1)} className={BUTTON}>
                {c.list.next}
              </a>
            ) : null}
          </nav>
        ) : null}
      </div>
    </OpsShell>
  )
}
