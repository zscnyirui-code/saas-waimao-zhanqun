// /wallet/invoices 发票与价目表（D30 27:2461）：发票与收据列表；当前生效的价目表（加价率、原价与商户价、第三方按次费用、下一版预告）。
// 与 Figma 的差异：D30 画了“套餐与月费”，与方案 A5-01（没有套餐、没有功能墙）冲突，按方案以价目表代替。
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/field'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { getPriceList, listInvoices, type PriceItemView } from '@/server/wallet'
import { fmtMicros, fmtMinor, PageError, WalletTabs } from '../shared'

export const dynamic = 'force-dynamic'

export default async function InvoicesPage() {
  const session = await requireSession()
  const t = await getTranslations('wallet')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const [invoices, prices] = await Promise.all([listInvoices(db, session), getPriceList(db, session)])
    return { invoices, prices }
  })
  if (!res.ok)
    return (
      <AppShell current="/wallet" title={t('invoices.title')}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
      </AppShell>
    )
  const { invoices, prices } = res.data
  const fmtDay = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  // 价目表一律以美元计价（A5-02），扣费时按当日汇率折算成钱包币种
  const usd = (m: number | null) => (m === null ? '—' : fmtMicros(m, 'USD', locale, true))
  const models = prices?.items.filter((x) => x.kind === 'MODEL') ?? []
  const fees = prices?.items.filter((x) => x.kind === 'THIRD_PARTY') ?? []
  const modelName = (x: PriceItemView) => [x.provider, x.model].filter(Boolean).join(' / ') || x.code

  return (
    <AppShell current="/wallet" title={t('invoices.title')}>
      <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
        <header className="grid gap-1">
          <h1 className="text-2xl font-semibold">{t('invoices.title')}</h1>
          <p className="text-sm text-ink-muted">{t('invoices.subtitle')}</p>
        </header>
        <WalletTabs current="invoices" />

        <Card className="grid min-w-0 gap-3 p-5">
          <h2 className="text-base font-semibold">{t('invoices.list')}</h2>
          {invoices.length === 0 ? (
            <p className="text-sm text-ink-muted">{t('invoices.none')}</p>
          ) : (
            <ul className="grid gap-2">
              {invoices.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line p-3 text-sm">
                  <span className="grid min-w-0 gap-0.5">
                    <span className="flex flex-wrap items-center gap-1.5 font-medium">
                      {x.number}
                      <Badge tone={x.docType === 'INVOICE' ? 'info' : 'neutral'}>{t(`invoices.docType.${x.docType}`)}</Badge>
                      {x.voided ? <Badge tone="danger">{t('invoices.voided')}</Badge> : null}
                    </span>
                    <span className="text-xs text-ink-muted">
                      {[
                        fmtDay.format(x.issuedAt),
                        x.periodStart && x.periodEnd ? t('invoices.period', { from: x.periodStart, to: x.periodEnd }) : null,
                        x.taxMinor > 0 ? t('invoices.tax', { amount: fmtMinor(x.taxMinor, x.currency, locale) }) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className="grid text-right">
                    <span className={x.voided ? 'tabular-nums text-ink-subtle line-through' : 'font-medium tabular-nums'}>
                      {fmtMinor(x.totalMinor, x.currency, locale)}
                    </span>
                    <span className="text-xs text-ink-subtle">{x.hasFile ? t('invoices.fileReady') : t('invoices.filePending')}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-ink-subtle">{t('invoices.note')}</p>
        </Card>

        <Card className="grid min-w-0 gap-4 p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">{t('prices.title')}</h2>
            {prices ? (
              <span className="text-xs text-ink-muted">
                {t('prices.version', {
                  version: prices.version,
                  date: fmtDay.format(prices.effectiveFrom),
                  markup: (prices.markupBps / 100).toFixed(prices.markupBps % 100 ? 2 : 0),
                })}
              </span>
            ) : null}
          </div>
          {!prices ? (
            <p className="text-sm text-ink-muted">{t('prices.none')}</p>
          ) : (
            <>
              <p className="text-sm text-ink-muted">{t('prices.rule')}</p>
              {prices.changeNote ? <p className="text-xs text-ink-subtle">{prices.changeNote}</p> : null}
              {prices.upcoming ? (
                <p
                  role="note"
                  className={`rounded-[var(--radius-control)] p-2 text-sm ${prices.upcoming.containsIncrease ? 'bg-warn-soft text-warn' : 'bg-info-soft text-info'}`}
                >
                  {t(prices.upcoming.containsIncrease ? 'prices.upcomingIncrease' : 'prices.upcoming', {
                    version: prices.upcoming.version,
                    date: fmtDay.format(prices.upcoming.effectiveFrom),
                  })}
                  {prices.upcoming.changeNote ? ` ${prices.upcoming.changeNote}` : ''}
                </p>
              ) : null}

              <section className="grid min-w-0 gap-2" aria-labelledby="pl-models">
                <h3 id="pl-models" className="text-sm font-semibold">
                  {t('prices.models')}
                </h3>
                {models.length === 0 ? (
                  <p className="text-sm text-ink-muted">{t('prices.empty')}</p>
                ) : (
                  <>
                    <ul className="grid gap-2 sm:hidden">
                      {models.map((x) => (
                        <li key={x.code} className="grid gap-1 rounded-[var(--radius-control)] border border-line p-3 text-sm">
                          <span className="font-medium">{modelName(x)}</span>
                          <span className="text-xs text-ink-subtle">
                            {x.dataRegion ? `${x.dataRegion} · ` : ''}
                            {t(`prices.unit.${x.unit}_LABEL`)}
                          </span>
                          {x.unit === 'TOKEN' ? (
                            <span className="tabular-nums">
                              {[t('prices.in', { v: usd(x.inputPricePerMtokMicros) }), t('prices.out', { v: usd(x.outputPricePerMtokMicros) })]
                                .concat(x.cachedPricePerMtokMicros !== null ? [t('prices.cached', { v: usd(x.cachedPricePerMtokMicros) })] : [])
                                .join(' · ')}
                            </span>
                          ) : (
                            <span className="tabular-nums">{usd(x.unitPriceMicros)}</span>
                          )}
                          <span className="text-xs text-ink-subtle">
                            {t('prices.costIs', {
                              v: x.unit === 'TOKEN' ? `${usd(x.inputCostPerMtokMicros)} / ${usd(x.outputCostPerMtokMicros)}` : usd(x.unitCostMicros),
                            })}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <div className="relative hidden min-w-0 overflow-x-auto sm:block">
                      <table className="w-full min-w-[40rem] text-sm">
                        <caption className="sr-only">{t('prices.models')}</caption>
                        <thead className="text-left text-xs text-ink-muted">
                          <tr>
                            <th scope="col" className="py-2 pr-3 font-medium">
                              {t('prices.col.model')}
                            </th>
                            <th scope="col" className="py-2 pr-3 font-medium">
                              {t('prices.col.unit')}
                            </th>
                            <th scope="col" className="py-2 pr-3 text-right font-medium">
                              {t('prices.col.cost')}
                            </th>
                            <th scope="col" className="py-2 text-right font-medium">
                              {t('prices.col.price')}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {models.map((x) => (
                            <tr key={x.code} className="border-t border-line align-top">
                              <th scope="row" className="py-2 pr-3 text-left font-normal">
                                <span className="block">{modelName(x)}</span>
                                <code className="text-xs text-ink-subtle">{x.code}</code>
                                {x.dataRegion ? <span className="ml-1 text-xs text-ink-subtle">· {x.dataRegion}</span> : null}
                              </th>
                              <td className="py-2 pr-3 text-ink-muted">{t(`prices.unit.${x.unit}_LABEL`)}</td>
                              <td className="py-2 pr-3 text-right tabular-nums text-ink-muted">
                                {x.unit === 'TOKEN' ? (
                                  <span className="grid">
                                    <span>{t('prices.in', { v: usd(x.inputCostPerMtokMicros) })}</span>
                                    <span>{t('prices.out', { v: usd(x.outputCostPerMtokMicros) })}</span>
                                    {x.cachedCostPerMtokMicros !== null ? <span>{t('prices.cached', { v: usd(x.cachedCostPerMtokMicros) })}</span> : null}
                                  </span>
                                ) : (
                                  usd(x.unitCostMicros)
                                )}
                              </td>
                              <td className="py-2 text-right font-medium tabular-nums">
                                {x.unit === 'TOKEN' ? (
                                  <span className="grid">
                                    <span>{t('prices.in', { v: usd(x.inputPricePerMtokMicros) })}</span>
                                    <span>{t('prices.out', { v: usd(x.outputPricePerMtokMicros) })}</span>
                                    {x.cachedPricePerMtokMicros !== null ? <span>{t('prices.cached', { v: usd(x.cachedPricePerMtokMicros) })}</span> : null}
                                  </span>
                                ) : (
                                  usd(x.unitPriceMicros)
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>

              <section className="grid gap-2" aria-labelledby="pl-fees">
                <h3 id="pl-fees" className="text-sm font-semibold">
                  {t('prices.fees')}
                </h3>
                {fees.length === 0 ? (
                  <p className="text-sm text-ink-muted">{t('prices.empty')}</p>
                ) : (
                  <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,14rem),1fr))]">
                    {fees.map((x) => (
                      <li key={x.code} className="grid gap-0.5 rounded-[var(--radius-control)] border border-line p-3 text-sm">
                        <span className="font-medium">{t(`feeType.${x.feeType ?? 'X_POST'}`)}</span>
                        <span className="tabular-nums">{t('prices.perCount', { v: usd(x.unitPriceMicros) })}</span>
                        <span className="text-xs text-ink-subtle">{t('prices.costIs', { v: usd(x.unitCostMicros) })}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </Card>
      </div>
    </AppShell>
  )
}
