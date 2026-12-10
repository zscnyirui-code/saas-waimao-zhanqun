// /wallet/usage 用量与预算（D17 衍生）：按月汇总（模型 / 第三方、重试与被拦下的照实计费）、按功能排行、明细表（筛选、分页、导出 CSV）；预算七格。
import { Download } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, Input } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { BUDGET_SCOPES, getBudgets, getWallet, listUsage, usageSummary, walletCapabilities } from '@/server/wallet'
import { budgetAction } from '../actions'
import { WalletForm } from '../forms'
import { fmtMicros, microsToInput, one, PageError, type SP, WalletTabs } from '../shared'

export const dynamic = 'force-dynamic'

export default async function UsagePage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('wallet')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const month = one(sp.month)
  const kind = one(sp.kind)
  const scope = one(sp.scope)
  const pageNo = Number(one(sp.page) ?? '1')
  const exportErr = one(sp.export)
  const res = await load(async (db) => {
    const caps = await walletCapabilities(db, session)
    const wallet = await getWallet(db, session)
    if (!wallet) return { caps, wallet, summary: null, usage: null, budgets: [] }
    const [summary, usage, budgets] = await Promise.all([
      usageSummary(db, session, { month }),
      listUsage(db, session, { month, kind, scope, page: Number.isInteger(pageNo) && pageNo > 0 ? pageNo : 1 }),
      getBudgets(db, session),
    ])
    return { caps, wallet, summary, usage, budgets }
  })
  if (!res.ok)
    return (
      <AppShell current="/wallet" title={t('usage.title')}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
        <Link href="/wallet/usage" className="mt-2 inline-block text-sm text-brand">
          {t('reset')}
        </Link>
      </AppShell>
    )
  const { caps, wallet, summary, usage, budgets } = res.data
  const cur = wallet?.currency ?? 'USD'
  const money = (m: number, precise = false) => fmtMicros(m, cur, locale, precise)
  const fmtTime = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  const num = new Intl.NumberFormat(locale)
  const href = (patch: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams()
    const m = { month, kind, scope, page: usage && usage.page > 1 ? usage.page : undefined, ...patch }
    for (const [k, v] of Object.entries(m)) if (v !== undefined && v !== '' && !(k === 'page' && v === 1)) p.set(k, String(v))
    const s = p.toString()
    return s ? `/wallet/usage?${s}` : '/wallet/usage'
  }
  const totalPages = usage ? Math.max(1, Math.ceil(usage.total / usage.pageSize)) : 1
  const chip = (active: boolean) =>
    cn(
      'ui-interactive rounded-full border px-2.5 py-0.5 text-xs',
      active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:text-ink',
    )

  return (
    <AppShell current="/wallet" title={t('usage.title')}>
      <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1">
            <h1 className="text-2xl font-semibold">{t('usage.title')}</h1>
            <p className="text-sm text-ink-muted">{t('usage.subtitle')}</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {summary ? (
              <form method="get" className="flex items-end gap-2">
                <label className="grid gap-1 text-xs text-ink-muted" htmlFor="month">
                  {t('usage.month')}
                  <Input id="month" type="month" name="month" defaultValue={summary.month} className="w-40" />
                </label>
                <Button type="submit" variant="outline" size="sm">
                  {t('usage.go')}
                </Button>
              </form>
            ) : null}
            {summary ? (
              <form method="post" action="/wallet/usage/export">
                <input type="hidden" name="month" value={summary.month} />
                <Button type="submit" size="sm" variant="outline">
                  <Download aria-hidden="true" size={14} />
                  {t('usage.export')}
                </Button>
              </form>
            ) : null}
          </div>
        </header>
        <WalletTabs current="usage" />
        {exportErr ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft p-2 text-sm text-danger">
            {t('usage.exportFailed')}
          </p>
        ) : null}

        {!wallet || !summary || !usage ? (
          <Card className="p-5 text-sm">
            {t('needWallet')}{' '}
            <Link href="/wallet" className="text-brand hover:underline">
              {t('open.title')}
            </Link>
          </Card>
        ) : (
          <>
            <ul className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,13rem),1fr))]">
              {[
                [t('usage.total'), money(summary.totalMicros)],
                [t('usage.model'), money(summary.model)],
                [t('usage.thirdParty'), money(summary.thirdParty)],
                [t('usage.retryBlocked'), money(summary.retryMicros + summary.blockedMicros)],
              ].map(([k, v]) => (
                <li key={k}>
                  <Card className="grid gap-1 p-4">
                    <span className="text-sm text-ink-muted">{k}</span>
                    <span className="text-xl font-semibold tabular-nums">{v}</span>
                  </Card>
                </li>
              ))}
            </ul>
            <p className="text-xs text-ink-subtle">{t('usage.billingRule')}</p>

            <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <Card className="grid content-start gap-3 p-5">
                <h2 className="text-base font-semibold">{t('usage.byTask')}</h2>
                {summary.byTask.length === 0 ? (
                  <p className="text-sm text-ink-muted">{t('noUsage')}</p>
                ) : (
                  <ol className="grid gap-2 text-sm">
                    {summary.byTask.map((x) => (
                      <li key={x.taskKey} className="flex justify-between gap-2">
                        <span className="min-w-0 truncate">
                          <code className="text-xs">{x.taskKey}</code> <span className="text-xs text-ink-muted">× {num.format(x.count)}</span>
                        </span>
                        <span className="tabular-nums">{money(x.micros, true)}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </Card>

              <Card id="budgets" className="grid content-start gap-3 p-5">
                <h2 className="text-base font-semibold">{t('budget.title')}</h2>
                <p className="text-xs text-ink-subtle">{t('budget.hint')}</p>
                <ul className="grid gap-3">
                  {budgets.map((b) => {
                    const pct = b.limitMicros ? Math.min(100, Math.round(((b.usedMicros + b.heldMicros) / Math.max(1, b.limitMicros)) * 100)) : 0
                    return (
                      <li key={`${b.scope}-${b.period}`} className="grid gap-1.5 border-t border-line pt-3 first:border-t-0 first:pt-0">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <span className="font-medium">
                            {t(`scope.${b.scope}`)} · {t(`period.${b.period}`)}
                          </span>
                          <span className="tabular-nums text-ink-muted">
                            {money(b.usedMicros)} / {b.limitMicros !== null ? money(b.limitMicros) : t('budget.unlimited')}
                          </span>
                        </div>
                        {b.limitMicros !== null ? (
                          <div
                            className="h-2 rounded-full bg-surface-muted"
                            role="progressbar"
                            aria-valuenow={pct}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={t('budget.progress', { name: t(`scope.${b.scope}`) })}
                          >
                            <div
                              className={cn('h-2 rounded-full', pct >= 100 ? 'bg-danger' : pct >= 80 ? 'bg-warn' : 'bg-brand')}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        ) : null}
                        {caps.canManage ? (
                          <WalletForm
                            action={budgetAction}
                            hidden={{ scope: b.scope, period: b.period }}
                            label={t('save')}
                            variant="outline"
                            className="flex flex-wrap items-start gap-2"
                          >
                            <Input
                              name="limit"
                              inputMode="decimal"
                              aria-label={t('budget.limitFor', { name: `${t(`scope.${b.scope}`)} · ${t(`period.${b.period}`)}`, currency: cur })}
                              defaultValue={microsToInput(b.limitMicros, cur)}
                              placeholder={t('budget.unlimited')}
                              className="w-36"
                            />
                          </WalletForm>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              </Card>
            </div>

            <Card className="grid min-w-0 gap-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold">{t('usage.detail')}</h2>
                <nav aria-label={t('usage.filters')} className="flex flex-wrap gap-1.5">
                  {[undefined, 'MODEL', 'THIRD_PARTY'].map((k) => (
                    <Link
                      key={k ?? 'all'}
                      href={href({ kind: k, page: undefined })}
                      aria-current={kind === k ? 'true' : undefined}
                      className={chip(kind === k)}
                    >
                      {k ? t(`chargeKind.${k}`) : t('all')}
                    </Link>
                  ))}
                  <span aria-hidden="true" className="mx-1 text-line">
                    |
                  </span>
                  {[undefined, ...BUDGET_SCOPES, 'none'].map((k) => (
                    <Link
                      key={k ?? 'all'}
                      href={href({ scope: k, page: undefined })}
                      aria-current={scope === k ? 'true' : undefined}
                      className={chip(scope === k)}
                    >
                      {k ? t(`scope.${k}`) : t('allScopes')}
                    </Link>
                  ))}
                </nav>
              </div>
              {usage.items.length === 0 ? (
                <p className="text-sm text-ink-muted">{t('noUsage')}</p>
              ) : (
                <ul className="grid gap-2">
                  {usage.items.map((u) => (
                    <li
                      key={u.id}
                      className="grid gap-1 rounded-[var(--radius-control)] border border-line p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                    >
                      <div className="grid min-w-0 gap-0.5">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <code className="text-xs">{u.taskKey}</code>
                          {u.isRetry ? <Badge tone="warn">{t('usage.retry')}</Badge> : null}
                          {u.isBlocked ? <Badge tone="warn">{t('usage.blocked')}</Badge> : null}
                        </span>
                        <span className="truncate text-xs text-ink-muted">
                          {[
                            fmtTime.format(u.occurredAt),
                            u.kind === 'MODEL' ? [u.provider, u.model].filter(Boolean).join(' / ') : t(`feeType.${u.feeType ?? 'X_POST'}`),
                            u.kind === 'MODEL' && u.unit === 'TOKEN'
                              ? t('usage.tokens', { input: num.format(u.inputTokens), output: num.format(u.outputTokens), cached: num.format(u.cachedTokens) })
                              : t(`unit.${u.unit ?? 'COUNT'}_LABEL`, { n: num.format(u.quantity) }),
                            u.user?.name,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </div>
                      <span className="grid text-right tabular-nums">
                        <span>{money(u.amountMicros, true)}</span>
                        {u.fxRate ? (
                          <span className="text-xs text-ink-subtle">{t('usage.fx', { usd: (u.priceMicros / 1_000_000).toFixed(6), rate: u.fxRate })}</span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {totalPages > 1 ? (
                <nav aria-label={t('pagination')} className="flex items-center justify-center gap-3 text-sm">
                  {usage.page > 1 ? <Link href={href({ page: usage.page - 1 })}>{t('prev')}</Link> : null}
                  <span className="text-ink-muted">{t('pageOf', { page: usage.page, total: totalPages })}</span>
                  {usage.page < totalPages ? <Link href={href({ page: usage.page + 1 })}>{t('next')}</Link> : null}
                </nav>
              ) : null}
            </Card>
          </>
        )}
      </div>
    </AppShell>
  )
}
