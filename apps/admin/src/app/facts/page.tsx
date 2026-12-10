// /facts 资料与事实（Figma D10）：左栏资料进件；右栏状态标签（带数量）、风险与主体筛选、搜索（GET），桌面表格、手机卡片；
// ?fact=<id> 打开确认抽屉（OT9）；?view=certificates 是证书墙。确认与拒绝只能由有“事实确认”权限的人做，硬规则在数据库触发器里。
import { type FactValue, formatFactValue } from '@platform/core'
import { Download, FileText, Search, ShieldCheck } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, Input, Label, Select } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import {
  factCapabilities,
  getFact,
  listCertificates,
  listFactSubjects,
  listFacts,
  listSourceFiles,
  packAttributes,
  RISK_LEVELS,
  SUBJECT_TYPES,
} from '@/server/facts'
import { UUID_RE } from '@/server/member'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { CertificateDialog, ConfirmAllButton, type DrawerFact, FactDrawer, NewFactDialog, RowActions } from './forms'
import { filterFrom, hrefWith, one, RISK_TONE, type SP, STATUS_TONE } from './shared'

export const dynamic = 'force-dynamic'

const TABS = ['DRAFT', 'CONFIRMED', 'EXPIRED', 'REJECTED'] as const

function show(v: FactValue, locale: string, enumLabels?: Record<string, string>): string {
  try {
    return formatFactValue(v, locale, { enumLabels })
  } catch {
    return '—'
  }
}

export default async function FactsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('facts')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const filter = filterFrom(sp)
  const certView = filter.view === 'certificates'
  const factParam = one(sp.fact)
  const openId = factParam && UUID_RE.test(factParam) ? factParam : null
  const res = await load(async (db) => {
    const [caps, files, attrs] = await Promise.all([factCapabilities(db, session), listSourceFiles(db, session, 5), packAttributes(db, session, locale)])
    const [list, certs, subjects, detail] = await Promise.all([
      certView ? null : listFacts(db, session, filter),
      certView ? listCertificates(db, session) : null,
      caps.canWrite ? listFactSubjects(db, session) : { products: [], certificates: [] },
      openId ? getFact(db, session, openId) : null,
    ])
    return { caps, files, attrs, list, certs, subjects, detail }
  })
  const status = filter.status ?? 'DRAFT'

  if (!res.ok) {
    return (
      <AppShell current="/facts" title={t('title')}>
        <Card className="p-5 text-sm">
          {res.reason === 'no_member' ? t('noMember') : res.reason === 'invalid_input' ? tAll('errors.invalid_input') : t('dbDown')}
          {res.reason === 'invalid_input' ? (
            <Link href="/facts" className="ml-2 text-brand">
              {t('reset')}
            </Link>
          ) : null}
        </Card>
      </AppShell>
    )
  }
  const d = res.data
  const label = (key: string) => d.attrs.attributes.find((a) => a.key === key)?.label ?? key
  const subjectLabel = (s: { type: string; name: string | null }) => s.name ?? t(`subject.${s.type}`)
  const sourceLabel = (src: { fileName: string | null; page: number | null } | null) =>
    src ? [src.fileName ?? t('fileDeleted'), src.page ? t('page', { n: src.page }) : null].filter(Boolean).join(' · ') : null
  const items = d.list?.items ?? []
  const bulkIds = status === 'DRAFT' ? items.filter((i) => i.risk !== 'HIGH' && !i.hasConflict).map((i) => i.id) : []

  let drawer: DrawerFact | null = null
  let nextHref = hrefWith(filter, { fact: undefined })
  let prevHref: string | null = null
  let remaining = 0
  if (d.detail) {
    const x = d.detail
    const highNoEvidence = x.risk === 'HIGH' && !x.evidence.some((e) => e.checkStatus === 'PASSED')
    drawer = {
      id: x.id,
      title: `${subjectLabel(x.subject)} ${label(x.attributeKey)}`,
      subjectLabel: subjectLabel(x.subject),
      value: x.value as DrawerFact['value'],
      valueText: show(x.value, locale, d.attrs.enumLabels[x.attributeKey]),
      status: x.status,
      risk: x.risk,
      confidence: x.confidence,
      sourceLabel: sourceLabel(x.source),
      sourceQuote: x.sourceQuote,
      validUntil: x.validUntil,
      evidence: x.evidence.map((e) => ({ id: e.id, label: e.certificate?.label ?? e.fileName ?? t(`evidenceKind.${e.kind}`), checkStatus: e.checkStatus })),
      alternatives: x.alternatives.map((a) => ({
        id: a.id,
        valueText: show(a.value, locale, d.attrs.enumLabels[x.attributeKey]),
        status: a.status,
        sourceLabel: sourceLabel(a.source),
      })),
      usages: x.usages.length,
      canConfirm: x.caps.canConfirm,
      blockedReason: highNoEvidence ? t('blockedHigh') : null,
      valueLocked: x.evidence.length > 0,
    }
    const idx = items.findIndex((i) => i.id === x.id)
    const others = items.filter((i) => i.id !== x.id && i.status === 'DRAFT')
    const after = idx >= 0 ? items.slice(idx + 1).find((i) => i.status === 'DRAFT') : others[0]
    nextHref = after ? hrefWith(filter, { fact: after.id }) : hrefWith(filter, { fact: undefined })
    const before = idx > 0 ? [...items.slice(0, idx)].reverse().find((i) => i.status === 'DRAFT') : undefined
    prevHref = before ? hrefWith(filter, { fact: before.id }) : null
    remaining = Math.max(0, (d.list?.counts.DRAFT ?? 0) - 1)
  }

  return (
    <AppShell current="/facts" title={t('title')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="sr-only md:not-sr-only">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t('subtitle')}</p>
        </div>
        {d.caps.canWrite ? (
          <div className="flex flex-wrap items-start gap-2">
            {certView ? (
              <CertificateDialog />
            ) : (
              <NewFactDialog products={d.subjects.products} certificates={d.subjects.certificates} attributes={d.attrs.attributes} />
            )}
            {!certView && status === 'DRAFT' ? <ConfirmAllButton ids={bulkIds} /> : null}
          </div>
        ) : null}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <Card className="h-fit p-4">
          <h2 className="text-base font-semibold">{t('intake')}</h2>
          <p className="mt-2 rounded-[var(--radius-card)] border border-dashed border-line p-3 text-center text-xs text-ink-muted">{t('intakeHint')}</p>
          {d.files.length === 0 ? (
            <p className="mt-3 text-sm text-ink-muted">{t('noFiles')}</p>
          ) : (
            <ul className="mt-3 grid gap-3">
              {d.files.map((s) => (
                <li key={s.id} className="flex items-start gap-2 text-sm">
                  <FileText aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-ink-subtle" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{s.fileName}</p>
                    <p className="text-xs text-ink-muted">{t('fileFacts', { n: s.factCount, draft: s.draftCount })}</p>
                  </div>
                  <Badge tone={s.parseStatus === 'DONE' ? 'ok' : s.parseStatus === 'FAILED' ? 'danger' : 'warn'}>{t(`parse.${s.parseStatus}`)}</Badge>
                </li>
              ))}
            </ul>
          )}
          <nav aria-label={t('viewLabel')} className="mt-4 grid gap-1 border-t border-line pt-3 text-sm">
            <Link
              href="/facts"
              aria-current={!certView ? 'page' : undefined}
              className={cn('ui-interactive rounded-[var(--radius-control)] px-2 py-1.5', !certView ? 'bg-brand-soft text-brand' : 'hover:bg-surface-hover')}
            >
              {t('factsView')}
            </Link>
            <Link
              href="/facts?view=certificates"
              aria-current={certView ? 'page' : undefined}
              className={cn(
                'ui-interactive flex items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5',
                certView ? 'bg-brand-soft text-brand' : 'hover:bg-surface-hover',
              )}
            >
              <ShieldCheck aria-hidden="true" size={14} />
              {t('certificates')}
            </Link>
          </nav>
        </Card>

        {certView ? (
          <Card className="overflow-hidden">
            <h2 className="px-4 pt-4 text-base font-semibold">{t('certificates')}</h2>
            {(d.certs ?? []).length === 0 ? (
              <p className="p-6 text-center text-sm text-ink-muted">{t('noCertificates')}</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">
                {(d.certs ?? []).map((c) => (
                  <li key={c.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                    <div className="min-w-0">
                      <p className="font-medium">
                        {c.schemeCode} <span className="font-mono text-xs">{c.certNumber}</span>
                      </p>
                      <p className="text-xs text-ink-muted">
                        {[c.standard, c.issuer, c.holderName, c.applicableModels.join(', ') || null].filter(Boolean).join(' · ')}
                      </p>
                      <p className="text-xs text-ink-muted">{c.claimScope === 'AS_HOLDER' ? t('claim.AS_HOLDER') : t('claim.MADE_BY_HOLDER')}</p>
                    </div>
                    <Badge tone={c.daysLeft === null ? 'neutral' : c.daysLeft <= 0 ? 'danger' : c.daysLeft <= 30 ? 'warn' : 'ok'}>
                      {c.daysLeft === null ? t('noExpiry') : c.daysLeft <= 0 ? t('expired') : t('daysLeft', { n: c.daysLeft, date: c.validUntil ?? '' })}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ) : (
          <Card className="min-w-0 overflow-hidden">
            <div className="px-4 pt-4">
              <h2 className="text-base font-semibold">{t('candidates', { n: d.list?.counts.DRAFT ?? 0 })}</h2>
              <nav aria-label={t('statusLabel')} className="mt-2 border-b border-line">
                <ul className="-mb-px flex gap-4 overflow-x-auto [scrollbar-width:none]">
                  {TABS.map((s) => (
                    <li key={s} className="shrink-0">
                      <Link
                        href={hrefWith(filter, { status: s === 'DRAFT' ? undefined : s, page: undefined, fact: undefined })}
                        aria-current={status === s ? 'page' : undefined}
                        className={cn(
                          'ui-interactive inline-flex min-h-10 items-center gap-1 border-b-2 px-1 text-sm',
                          status === s ? 'border-brand font-medium text-brand' : 'border-transparent text-ink-muted hover:text-ink',
                        )}
                      >
                        {t(`status.${s}`)}
                        <span className="text-xs tabular-nums">{d.list?.counts[s] ?? 0}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
              <search className="mt-3 block">
                <form method="get" action="/facts" className="flex flex-wrap gap-2">
                  {filter.status ? <input type="hidden" name="status" value={filter.status} /> : null}
                  <Label htmlFor="f-risk" className="sr-only">
                    {t('colRisk')}
                  </Label>
                  <Select id="f-risk" name="risk" defaultValue={filter.risk ?? ''} className="w-auto">
                    <option value="">{t('allRisks')}</option>
                    {RISK_LEVELS.map((r) => (
                      <option key={r} value={r}>
                        {t(`risk.${r}`)}
                      </option>
                    ))}
                  </Select>
                  <Label htmlFor="f-subject" className="sr-only">
                    {t('subjectType')}
                  </Label>
                  <Select id="f-subject" name="subject" defaultValue={filter.subjectType ?? ''} className="w-auto">
                    <option value="">{t('allSubjects')}</option>
                    {SUBJECT_TYPES.map((s) => (
                      <option key={s} value={s}>
                        {t(`subject.${s}`)}
                      </option>
                    ))}
                  </Select>
                  <Label htmlFor="f-q" className="sr-only">
                    {t('searchLabel')}
                  </Label>
                  <Input
                    id="f-q"
                    name="q"
                    type="search"
                    defaultValue={filter.q ?? ''}
                    maxLength={100}
                    placeholder={t('searchLabel')}
                    className="min-w-0 flex-1 md:w-56 md:flex-none"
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

            {items.length === 0 ? (
              <p className="p-6 text-center text-sm text-ink-muted">{t(status === 'DRAFT' ? 'emptyDraft' : 'emptyOther')}</p>
            ) : (
              <>
                <table className="mt-3 hidden w-full text-sm md:table">
                  <caption className="sr-only">{t('candidates', { n: d.list?.counts.DRAFT ?? 0 })}</caption>
                  <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('colFact')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('value')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {t('source')}
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-medium">
                        {status === 'DRAFT' ? t('colConfidence') : t('validUntil')}
                      </th>
                      <th scope="col" className="px-4 py-2.5">
                        <span className="sr-only">{t('actions')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {items.map((x) => {
                      const name = `${subjectLabel(x.subject)} ${label(x.attributeKey)}`
                      return (
                        <tr key={x.id} className={cn('hover:bg-surface-hover', openId === x.id && 'bg-brand-soft')}>
                          <th scope="row" className="px-4 py-3 text-left font-medium text-ink">
                            <Link href={hrefWith(filter, { fact: x.id })} className="ui-interactive hover:text-brand">
                              {name}
                            </Link>
                            <span className="mt-0.5 flex flex-wrap gap-1">
                              {x.risk !== 'LOW' ? <Badge tone={RISK_TONE[x.risk]}>{t(`risk.${x.risk}`)}</Badge> : null}
                              {x.hasConflict ? <Badge tone="warn">{t('conflict')}</Badge> : null}
                            </span>
                          </th>
                          <td className="px-4 py-3 tabular-nums">{show(x.value, locale, d.attrs.enumLabels[x.attributeKey])}</td>
                          <td className="px-4 py-3 text-ink-muted">{sourceLabel(x.source) ?? t('ownerInput')}</td>
                          <td className="px-4 py-3 tabular-nums text-ink-muted">
                            {status === 'DRAFT' ? (x.confidence !== null ? `${Math.round(x.confidence * 100)}%` : '—') : (x.validUntil ?? t('noExpiry'))}
                          </td>
                          <td className="px-4 py-3">
                            {d.caps.canWrite && x.status === 'DRAFT' && x.risk !== 'HIGH' ? (
                              <RowActions id={x.id} label={name} />
                            ) : (
                              <div className="text-right">
                                <Link href={hrefWith(filter, { fact: x.id })} className="text-xs text-brand hover:text-brand-strong">
                                  {x.status === 'DRAFT' && d.caps.canWrite ? t('review') : t('details')}
                                </Link>
                              </div>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                <ul className="mt-3 divide-y divide-line md:hidden">
                  {items.map((x) => (
                    <li key={x.id}>
                      <Link href={hrefWith(filter, { fact: x.id })} className="ui-interactive block px-4 py-3 hover:bg-surface-hover">
                        <div className="flex items-start justify-between gap-2">
                          <span className="min-w-0 font-medium">
                            {subjectLabel(x.subject)} {label(x.attributeKey)}
                          </span>
                          <Badge tone={STATUS_TONE[x.status]}>{t(`status.${x.status}`)}</Badge>
                        </div>
                        <p className="mt-0.5 text-sm">{show(x.value, locale, d.attrs.enumLabels[x.attributeKey])}</p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          {[
                            sourceLabel(x.source) ?? t('ownerInput'),
                            x.confidence !== null ? `${Math.round(x.confidence * 100)}%` : null,
                            x.hasConflict ? t('conflict') : null,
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
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-xs text-ink-muted">
              <Pager filter={filter} total={d.list?.total ?? 0} pageSize={d.list?.pageSize ?? 20} />
              <form method="post" action="/facts/export">
                {filter.status ? <input type="hidden" name="status" value={filter.status} /> : null}
                {filter.risk ? <input type="hidden" name="risk" value={filter.risk} /> : null}
                {filter.subjectType ? <input type="hidden" name="subject" value={filter.subjectType} /> : null}
                {filter.q ? <input type="hidden" name="q" value={filter.q} /> : null}
                <Button type="submit" variant="ghost" size="sm">
                  <Download aria-hidden="true" size={14} />
                  {t('exportCsv')}
                </Button>
              </form>
            </footer>
          </Card>
        )}
      </div>
      {drawer ? (
        <FactDrawer fact={drawer} closeHref={hrefWith(filter, { fact: undefined })} nextHref={nextHref} prevHref={prevHref} remaining={remaining} />
      ) : null}
      {openId && !d.detail ? <p className="sr-only">{t('notFound')}</p> : null}
    </AppShell>
  )
}

async function Pager({ filter, total, pageSize }: { filter: ReturnType<typeof filterFrom>; total: number; pageSize: number }) {
  const t = await getTranslations('facts')
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages <= 1) return <span />
  const link = 'ui-interactive inline-flex min-h-8 items-center rounded-[var(--radius-control)] border border-line px-3 hover:bg-surface-hover'
  return (
    <nav aria-label={t('pagination')} className="flex items-center gap-2">
      {filter.page > 1 ? (
        <Link className={link} href={hrefWith(filter, { page: filter.page - 1, fact: undefined })}>
          {t('prev')}
        </Link>
      ) : null}
      <span>{t('pageOf', { page: filter.page, pages })}</span>
      {filter.page < pages ? (
        <Link className={link} href={hrefWith(filter, { page: filter.page + 1, fact: undefined })}>
          {t('next')}
        </Link>
      ) : null}
    </nav>
  )
}
