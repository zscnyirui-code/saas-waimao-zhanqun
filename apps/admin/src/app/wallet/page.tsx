// /wallet 钱包与用量（Figma D17）：四张统计卡（余额、本月已用、低余额提醒、发票）、本月用量构成（按预算项）、流水表（分页、按类型筛选，手机端卡片）。
// 没开钱包时显示开钱包表单：选定币种后不可改（A5-05）。入账、冲正、退款审批都在运营台，这里只读。
import { ArrowUpRight, Bell, FileText, Gauge, Wallet as WalletIcon } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, Label, Select } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { getBudgets, getWallet, LEDGER_KINDS, listInvoices, listLedger, usageSummary, WALLET_CURRENCIES, walletCapabilities } from '@/server/wallet'
import { openWalletAction } from './actions'
import { WalletForm } from './forms'
import { exponent, fmtMicros, one, PageError, type SP, WalletTabs } from './shared'

export const dynamic = 'force-dynamic'

export default async function WalletPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('wallet')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const kind = one(sp.kind)
  const pageNo = Number(one(sp.page) ?? '1')
  const res = await load(async (db) => {
    const caps = await walletCapabilities(db, session)
    const wallet = await getWallet(db, session)
    if (!wallet) return { caps, wallet, ledger: null, summary: null, budgets: [], invoices: [] }
    const [ledger, summary, budgets, invoices] = await Promise.all([
      listLedger(db, session, { kind, page: Number.isInteger(pageNo) && pageNo > 0 ? pageNo : 1 }),
      usageSummary(db, session),
      getBudgets(db, session),
      listInvoices(db, session),
    ])
    return { caps, wallet, ledger, summary, budgets, invoices }
  })
  if (!res.ok)
    return (
      <AppShell current="/wallet" title={t('title')}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
        <Link href="/wallet" className="mt-2 inline-block text-sm text-brand">
          {t('reset')}
        </Link>
      </AppShell>
    )
  const { caps, wallet, ledger, summary, budgets, invoices } = res.data
  const fmtTime = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

  if (!wallet) {
    return (
      <AppShell current="/wallet" title={t('title')}>
        <div className="grid gap-5">
          <header className="grid gap-1">
            <h1 className="text-2xl font-semibold">{t('title')}</h1>
            <p className="text-sm text-ink-muted">{t('subtitle')}</p>
          </header>
          <Card className="grid max-w-xl gap-3 p-5">
            <h2 className="text-base font-semibold">{t('open.title')}</h2>
            <p className="text-sm text-ink-muted">{t('open.desc')}</p>
            {caps.canManage ? (
              <WalletForm action={openWalletAction} label={t('open.submit')} okText={t('open.done')}>
                <div className="grid gap-1">
                  <Label htmlFor="currency">{t('open.currency')}</Label>
                  <Select id="currency" name="currency" required defaultValue="">
                    <option value="" disabled>
                      {t('open.choose')}
                    </option>
                    {WALLET_CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {t(`currency.${c}`)}
                      </option>
                    ))}
                  </Select>
                </div>
              </WalletForm>
            ) : (
              <p className="text-sm text-ink-muted">{t('open.askOwner')}</p>
            )}
          </Card>
        </div>
      </AppShell>
    )
  }

  const cur = wallet.currency
  const money = (m: number) => fmtMicros(m, cur, locale)
  // 小额扣费（不到最小货币单位）按 6 位小数显示，免得出现 -US$0.00
  const amt = (m: number) => fmtMicros(m, cur, locale, Math.abs(m) < 1_000_000 / 10 ** exponent(cur))
  const total = budgets.find((b) => b.scope === 'TOTAL' && b.period === 'MONTHLY')
  const totalPages = ledger ? Math.max(1, Math.ceil(ledger.total / ledger.pageSize)) : 1
  const href = (patch: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams()
    const m = { kind, page: ledger && ledger.page > 1 ? ledger.page : undefined, ...patch }
    for (const [k, v] of Object.entries(m)) if (v !== undefined && v !== '' && !(k === 'page' && v === 1)) p.set(k, String(v))
    const s = p.toString()
    return s ? `/wallet?${s}` : '/wallet'
  }
  const scopeMax = Math.max(1, ...(summary?.byScope.map((s) => s.micros) ?? [1]))
  const ledgerText = (x: { kind: string; taskKey: string | null; topupMethod: string | null; reason: string | null }) =>
    x.kind === 'USAGE'
      ? (x.taskKey ?? t('ledgerKind.USAGE'))
      : x.kind === 'TOPUP'
        ? t(`topupMethod.${x.topupMethod ?? 'MANUAL'}`)
        : (x.reason ?? t(`ledgerKind.${x.kind}`))

  const stats = [
    {
      icon: WalletIcon,
      label: t('stats.balance'),
      value: money(wallet.availableMicros),
      note: [
        wallet.heldMicros > 0 ? t('stats.held', { amount: money(wallet.heldMicros) }) : null,
        wallet.daysLeft !== null ? t('stats.daysLeft', { n: wallet.daysLeft }) : null,
      ]
        .filter(Boolean)
        .join(' · '),
      tone: wallet.lowBalance ? 'text-warn' : 'text-ok',
    },
    {
      icon: Gauge,
      label: t('stats.monthUsed'),
      value: money(wallet.monthUsedMicros),
      note:
        total?.limitMicros !== null && total?.limitMicros !== undefined
          ? t('stats.budgetOf', {
              amount: money(total.limitMicros),
              pct: total.limitMicros > 0 ? Math.round((total.usedMicros / total.limitMicros) * 100) : 100,
            })
          : t('stats.noBudget'),
      tone: 'text-ok',
    },
    {
      icon: Bell,
      label: t('stats.lowBalance'),
      value: wallet.lowBalanceThresholdMicros > 0 ? money(wallet.lowBalanceThresholdMicros) : t('stats.off'),
      note: wallet.lowBalance ? t('stats.belowThreshold') : wallet.autoTopup.enabled ? t('stats.autoOn') : t('stats.autoOff'),
      tone: wallet.lowBalance ? 'text-warn' : 'text-ink-muted',
    },
    {
      icon: FileText,
      label: t('stats.invoices'),
      value: t('stats.invoiceCount', { n: invoices.filter((i) => !i.voided).length }),
      note: t('stats.invoiceNote'),
      tone: 'text-ok',
    },
  ]

  return (
    <AppShell current="/wallet" title={t('title')}>
      <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1">
            <h1 className="text-2xl font-semibold">{t('title')}</h1>
            <p className="text-sm text-ink-muted">{t('subtitle')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href="/wallet/usage#budgets">
                <ArrowUpRight aria-hidden="true" size={16} />
                {t('setBudget')}
              </Link>
            </Button>
            <Button asChild>
              <Link href="/wallet/topup">
                <ArrowUpRight aria-hidden="true" size={16} />
                {t('topupCta')}
              </Link>
            </Button>
          </div>
        </header>
        <WalletTabs current="overview" />

        {wallet.lowBalance ? (
          <p role="status" className="rounded-[var(--radius-card)] bg-warn-soft p-3 text-sm text-warn">
            {t('lowBalanceBanner')}
          </p>
        ) : null}

        <ul className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,15rem),1fr))]">
          {stats.map((s) => (
            <li key={s.label}>
              <Card className="grid h-full gap-2 p-5">
                <div className="flex items-center justify-between text-sm text-ink-muted">
                  {s.label}
                  <span className="grid size-7 place-items-center rounded-[var(--radius-control)] bg-brand-soft text-brand">
                    <s.icon aria-hidden="true" size={16} />
                  </span>
                </div>
                <p className="text-2xl font-semibold tabular-nums">{s.value}</p>
                {s.note ? <p className={cn('text-xs', s.tone)}>{s.note}</p> : null}
              </Card>
            </li>
          ))}
        </ul>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Card className="grid content-start gap-3 p-5">
            <h2 className="text-base font-semibold">{t('breakdown')}</h2>
            {!summary || summary.byScope.length === 0 ? (
              <p className="text-sm text-ink-muted">{t('noUsage')}</p>
            ) : (
              <ul className="grid gap-3">
                {summary.byScope.map((s) => (
                  <li key={s.scope ?? 'none'} className="grid gap-1.5">
                    <div className="flex justify-between gap-2 text-sm">
                      <span>{t(`scope.${s.scope ?? 'none'}`)}</span>
                      <span className="tabular-nums">{money(s.micros)}</span>
                    </div>
                    <div className="h-2 rounded-full bg-surface-muted" aria-hidden="true">
                      <div className="h-2 rounded-full bg-brand" style={{ width: `${Math.max(2, Math.round((s.micros / scopeMax) * 100))}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {summary && (summary.retryMicros > 0 || summary.blockedMicros > 0) ? (
              <p className="text-xs text-ink-subtle">{t('retryNote', { retry: money(summary.retryMicros), blocked: money(summary.blockedMicros) })}</p>
            ) : null}
            <Link href="/wallet/usage" className="text-sm text-brand hover:underline">
              {t('usageDetail')}
            </Link>
          </Card>

          <Card className="grid min-w-0 content-start gap-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">{t('ledger')}</h2>
              <nav aria-label={t('ledgerFilter')} className="flex flex-wrap gap-1.5">
                {[undefined, ...LEDGER_KINDS].map((k) => (
                  <Link
                    key={k ?? 'all'}
                    href={href({ kind: k, page: undefined })}
                    aria-current={kind === k ? 'true' : undefined}
                    className={cn(
                      'ui-interactive rounded-full border px-2.5 py-0.5 text-xs',
                      kind === k ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:text-ink',
                    )}
                  >
                    {k ? t(`ledgerKind.${k}`) : t('all')}
                  </Link>
                ))}
              </nav>
            </div>
            {!ledger || ledger.items.length === 0 ? (
              <p className="text-sm text-ink-muted">{t('noLedger')}</p>
            ) : (
              <>
                <div className="relative hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-surface-muted text-xs text-ink-muted">
                      <tr>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {t('col.time')}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {t('col.kind')}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {t('col.desc')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {t('col.amount')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {t('col.balance')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.items.map((x) => (
                        <tr key={x.id} className="border-t border-line">
                          <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">{fmtTime.format(x.createdAt)}</td>
                          <td className="px-3 py-2.5">{t(`ledgerKind.${x.kind}`)}</td>
                          <td className="max-w-64 truncate px-3 py-2.5">{ledgerText(x)}</td>
                          <td className={cn('whitespace-nowrap px-3 py-2.5 text-right tabular-nums', x.amountMicros > 0 ? 'text-ok' : '')}>
                            {x.amountMicros > 0 ? '+' : ''}
                            {amt(x.amountMicros)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{money(x.balanceAfterMicros)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="grid gap-2 md:hidden">
                  {ledger.items.map((x) => (
                    <li key={x.id} className="grid gap-1 rounded-[var(--radius-control)] border border-line p-3 text-sm">
                      <div className="flex justify-between gap-2">
                        <Badge dot={false}>{t(`ledgerKind.${x.kind}`)}</Badge>
                        <span className={cn('tabular-nums', x.amountMicros > 0 ? 'text-ok' : '')}>
                          {x.amountMicros > 0 ? '+' : ''}
                          {amt(x.amountMicros)}
                        </span>
                      </div>
                      <p className="truncate">{ledgerText(x)}</p>
                      <p className="flex justify-between text-xs text-ink-muted">
                        <span>{fmtTime.format(x.createdAt)}</span>
                        <span>{t('balanceAfter', { amount: money(x.balanceAfterMicros) })}</span>
                      </p>
                    </li>
                  ))}
                </ul>
                {totalPages > 1 ? (
                  <nav aria-label={t('pagination')} className="flex items-center justify-center gap-3 text-sm">
                    {ledger.page > 1 ? <Link href={href({ page: ledger.page - 1 })}>{t('prev')}</Link> : null}
                    <span className="text-ink-muted">{t('pageOf', { page: ledger.page, total: totalPages })}</span>
                    {ledger.page < totalPages ? <Link href={href({ page: ledger.page + 1 })}>{t('next')}</Link> : null}
                  </nav>
                ) : null}
              </>
            )}
          </Card>
        </div>
      </div>
    </AppShell>
  )
}
