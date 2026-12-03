// /customers/[id] 客户详情（Figma D25）：统计卡、往来记录、联系人、公司信息、商机、任务。看不到一律 404。
import { ChevronLeft, Circle, CircleCheck, Inbox, ListTodo, Target, Wallet } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/field'
import { crmCapabilities, getCompany } from '@/server/crm'
import { listAssignableMembers } from '@/server/inquiries'
import { UUID_RE } from '@/server/member'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { countryName } from '../../inquiries/view'
import { taskStatusAction } from '../actions'
import { AddContactDialog, EditCompanyDialog, NewDealDialog, NewTaskDialog, NoteForm, StageForm } from '../forms'
import { formatMoney } from '../shared'

export const dynamic = 'force-dynamic'

function Stat({ label, value, icon }: { label: string; value: ReactNode; icon: ReactNode }) {
  return (
    <li className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm text-ink-muted">{label}</span>
        <span aria-hidden="true" className="flex size-7 items-center justify-center rounded-[var(--radius-control)] bg-brand-soft text-brand">
          {icon}
        </span>
      </div>
      <p className="mt-2 text-xl font-semibold tabular-nums md:text-2xl">{value}</p>
    </li>
  )
}

export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { id } = await params
  const contactError = (await searchParams).contact_error
  if (!UUID_RE.test(id)) notFound()
  const session = await requireSession()
  const t = await getTranslations('customers')
  const tAll = await getTranslations()
  const f = await getFormatter()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const [company, caps, members] = await Promise.all([getCompany(db, session, id), crmCapabilities(db, session), listAssignableMembers(db, session)])
    return { company, caps, members }
  })
  if (res.ok && !res.data.company) notFound()
  if (!res.ok || !res.data.company) {
    return (
      <AppShell current="/customers" title={t('title')}>
        <Card className="p-5 text-sm">{!res.ok && res.reason === 'no_member' ? t('noMember') : t('dbDown')}</Card>
      </AppShell>
    )
  }
  const c = res.data.company
  const canWrite = res.data.caps.canWrite
  const names = new Map(res.data.members.map((m) => [m.userId, m.displayName]))
  const country = await countryName(c.country)
  const owner = c.deals.find((d) => d.ownerUserId)?.ownerUserId
  const money = c.stats.wonAmounts.length ? c.stats.wonAmounts.map((m) => formatMoney(m, locale)).join(' + ') : t('noValue')

  return (
    <AppShell current="/customers" title={c.name}>
      <Link
        href="/customers"
        className="ui-interactive inline-flex min-h-9 items-center gap-1 rounded-[var(--radius-control)] text-sm text-ink-muted hover:text-ink"
      >
        <ChevronLeft aria-hidden="true" size={16} />
        {t('back')}
      </Link>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold md:text-3xl">{c.name}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {[country, ...c.tags.slice(0, 2), owner ? `${t('owner')} ${names.get(owner) ?? ''}` : null].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>

      {typeof contactError === 'string' ? (
        <p role="alert" className="mt-3 rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-sm text-warn">
          {t('contactCreateFailed', {
            reason: tAll(`errors.${['conflict', 'invalid_input', 'forbidden'].includes(contactError) ? contactError : 'internal'}` as 'errors.internal'),
          })}
        </p>
      ) : null}
      <ul className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
        <Stat label={t('statWon')} value={money} icon={<Wallet size={16} />} />
        <Stat label={t('statInquiries')} value={c.stats.inquiryCount} icon={<Inbox size={16} />} />
        <Stat label={t('statOpenDeals')} value={c.stats.openDeals} icon={<Target size={16} />} />
        <Stat label={t('statOpenTasks')} value={c.stats.openTasks} icon={<ListTodo size={16} />} />
      </ul>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid content-start gap-4">
          <Card aria-labelledby="tl-title" className="p-5">
            <h2 id="tl-title" className="text-base font-semibold">
              {t('timeline')}
            </h2>
            {canWrite ? (
              <div className="mt-3">
                <NoteForm companyId={c.id} />
              </div>
            ) : null}
            {c.timeline.length === 0 ? (
              <p className="mt-3 text-sm text-ink-muted">{t('timelineEmpty')}</p>
            ) : (
              <ol className="mt-3 grid gap-3">
                {c.timeline.map((e) => (
                  <li key={`${e.kind}-${e.at.toISOString()}-${e.title ?? ''}-${e.actorId ?? ''}`} className="flex gap-3">
                    <span
                      aria-hidden="true"
                      className={`mt-1.5 size-2 shrink-0 rounded-full ${e.kind === 'INQUIRY' ? 'bg-warn' : e.kind === 'PAYMENT' ? 'bg-ok' : e.kind === 'QUOTE' ? 'bg-brand' : 'bg-ink-muted'}`}
                    />
                    <div className="min-w-0">
                      <p className="break-words text-sm text-ink">
                        <span className="font-medium">{t(`kind.${e.kind}` as 'kind.NOTE')}</span>
                        {e.title ? `：${e.title}` : ''}
                      </p>
                      <p className="text-xs text-ink-muted">
                        <time dateTime={e.at.toISOString()}>{f.dateTime(e.at, { dateStyle: 'medium', timeStyle: 'short' })}</time>
                        {e.actorId && names.get(e.actorId) ? ` · ${names.get(e.actorId)}` : ''}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <Card aria-labelledby="deals-title" className="p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 id="deals-title" className="text-base font-semibold">
                {t('deals')}
              </h2>
              {canWrite ? <NewDealDialog companyId={c.id} members={res.data.members} me={session.userId} /> : null}
            </div>
            {c.deals.length === 0 ? (
              <p className="mt-3 text-sm text-ink-muted">{t('dealsEmpty')}</p>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {c.deals.map((d) => (
                  <li key={d.id} className="py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-ink">{d.title}</span>
                      <Badge tone={d.stage === 'WON' ? 'ok' : d.stage === 'LOST' ? 'neutral' : d.stage === 'NEW' ? 'brand' : 'warn'}>
                        {t(`stage.${d.stage}`)}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      {[
                        d.amountMinor !== null && d.currency ? formatMoney({ amountMinor: d.amountMinor, currency: d.currency }, locale) : null,
                        d.nextFollowUpOn ? `${t('followUp')} ${d.nextFollowUpOn}` : null,
                        d.ownerUserId ? `${t('owner')} ${names.get(d.ownerUserId) ?? ''}` : null,
                        d.closeReason,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {canWrite ? <StageForm companyId={c.id} dealId={d.id} stage={d.stage} /> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid content-start gap-4">
          <Card aria-labelledby="contacts-title" className="p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 id="contacts-title" className="text-base font-semibold">
                {t('contacts')}
              </h2>
              {canWrite ? <AddContactDialog companyId={c.id} /> : null}
            </div>
            {c.contacts.length === 0 ? (
              <p className="mt-3 text-sm text-ink-muted">{t('contactsEmpty')}</p>
            ) : (
              <ul className="mt-3 grid gap-3">
                {c.contacts.map((p) => (
                  <li key={p.id}>
                    <p className="text-sm font-medium text-ink">{p.name ?? t('noValue')}</p>
                    {c.contactRedacted ? (
                      <p className="text-xs text-ink-subtle">{t('hidden')}</p>
                    ) : (
                      <>
                        {p.email ? (
                          <a href={`mailto:${p.email}`} className="block break-all text-xs text-brand hover:text-brand-strong">
                            {p.email}
                          </a>
                        ) : null}
                        {p.phone ? <p className="text-xs text-ink-muted">{p.phone}</p> : null}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card aria-labelledby="info-title" className="p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 id="info-title" className="text-base font-semibold">
                {t('companyInfo')}
              </h2>
              {canWrite ? <EditCompanyDialog company={c} /> : null}
            </div>
            <dl className="mt-3 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2.5 text-sm">
              <dt className="text-ink-muted">{t('emailDomain')}</dt>
              <dd className="min-w-0 break-words">{c.emailDomain ?? t('noValue')}</dd>
              <dt className="text-ink-muted">{t('website')}</dt>
              <dd className="min-w-0 break-words">{c.website ?? t('noValue')}</dd>
              <dt className="text-ink-muted">{t('colCountry')}</dt>
              <dd>{country ?? t('noValue')}</dd>
              <dt className="text-ink-muted">{t('tags')}</dt>
              <dd className="flex flex-wrap gap-1">
                {c.tags.length
                  ? c.tags.map((tag) => (
                      <Badge key={tag} tone="ok">
                        {tag}
                      </Badge>
                    ))
                  : t('noValue')}
              </dd>
              <dt className="text-ink-muted">{t('source')}</dt>
              <dd>{t(`sourceValue.${c.source}` as 'sourceValue.MANUAL')}</dd>
            </dl>
          </Card>

          <Card aria-labelledby="tasks-title" className="p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 id="tasks-title" className="text-base font-semibold">
                {t('tasks')}
              </h2>
              {canWrite ? (
                <NewTaskDialog
                  companyId={c.id}
                  members={res.data.members}
                  me={session.userId}
                  contacts={c.contacts.map((p) => ({ id: p.id, label: p.name ?? p.id.slice(0, 8) }))}
                  deals={c.deals.map((d) => ({ id: d.id, label: d.title }))}
                />
              ) : null}
            </div>
            {c.tasks.length === 0 ? (
              <p className="mt-3 text-sm text-ink-muted">{t('tasksEmpty')}</p>
            ) : (
              <ul className="mt-3 grid gap-2">
                {c.tasks.map((task) => (
                  <li key={task.id} className="flex items-start gap-2">
                    {canWrite && task.status !== 'CANCELLED' ? (
                      <form action={taskStatusAction}>
                        <input type="hidden" name="companyId" value={c.id} />
                        <input type="hidden" name="taskId" value={task.id} />
                        <input type="hidden" name="status" value={task.status === 'OPEN' ? 'DONE' : 'OPEN'} />
                        <button
                          type="submit"
                          className="ui-interactive mt-0.5 flex size-6 items-center justify-center rounded text-ink-muted hover:text-brand"
                          aria-label={`${task.status === 'OPEN' ? t('markDone') : t('reopen')}：${task.title}`}
                        >
                          {task.status === 'DONE' ? <CircleCheck aria-hidden="true" size={18} className="text-ok" /> : <Circle aria-hidden="true" size={18} />}
                        </button>
                      </form>
                    ) : null}
                    <div className="min-w-0">
                      <p className={`text-sm ${task.status === 'OPEN' ? 'text-ink' : 'text-ink-subtle line-through'}`}>{task.title}</p>
                      <p className="text-xs text-ink-muted">
                        {[
                          t(`taskStatus.${task.status}`),
                          task.dueAt ? `${t('due')} ${f.dateTime(task.dueAt, { dateStyle: 'medium' })}` : null,
                          task.assigneeUserId ? names.get(task.assigneeUserId) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card aria-labelledby="privacy-title" className="p-5">
            <h2 id="privacy-title" className="text-base font-semibold">
              {t('privacy')}
            </h2>
            <p className="mt-2 text-xs leading-5 text-ink-muted">{t('privacyText')}</p>
            {!canWrite ? <p className="mt-2 text-xs text-ink-muted">{t('readOnly')}</p> : null}
          </Card>
        </div>
      </div>
    </AppShell>
  )
}
