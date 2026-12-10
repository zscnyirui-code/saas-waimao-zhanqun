// /quotes/[id] 报价单编辑与详情（Figma D23）：基本信息、明细、合计；右栏发送前检查、收款账户、税费提示、版本历史、订单。
// 草稿且有写权限才能改；已发出的只读。看不到一律 404。
import { ChevronLeft, CircleCheck, CircleX } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { formatMoney } from '@/app/customers/shared'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { UUID_RE } from '@/server/member'
import { load } from '@/server/page-load'
import { getQuote, listQuoteOptions, quoteSendChecks } from '@/server/quotes'
import { requireSession } from '@/server/session'
import { STATUS_TONE } from '../shared'
import {
  ActionButton,
  AddLineDialog,
  BasicInfoForm,
  DeleteDraftDialog,
  EditLineDialog,
  OrderForm,
  RemoveLineButton,
  RotateLinkDialog,
  SendDialog,
} from './editor'

export const dynamic = 'force-dynamic'

/** 最小货币单位 → 输入框里的数字文字 */
function minorToInput(amount: number | null, currency: string): string {
  if (amount === null) return ''
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  return (amount / 10 ** digits).toFixed(digits).replace(/\.?0+$/, (m) => (m.startsWith('.') ? '' : m))
}

export default async function QuoteDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) notFound()
  const session = await requireSession()
  const t = await getTranslations('quotes')
  const f = await getFormatter()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const quote = await getQuote(db, session, id)
    if (!quote) return { quote: null, options: null, checks: [] }
    const [options, checks] = await Promise.all([
      listQuoteOptions(db, session),
      quote.status === 'DRAFT' ? quoteSendChecks(db, session, id) : Promise.resolve([]),
    ])
    return { quote, options, checks }
  })
  if (res.ok && !res.data.quote) notFound()
  if (!res.ok || !res.data.quote || !res.data.options) {
    return (
      <AppShell current="/quotes" title={t('title')}>
        <Card className="p-5 text-sm">{!res.ok && res.reason === 'no_member' ? t('noMember') : t('dbDown')}</Card>
      </AppShell>
    )
  }
  const q = res.data.quote
  const opts = res.data.options
  const products = opts.products.map((p) => ({ id: p.id, label: [p.name, p.modelNo].filter(Boolean).join(' · ') }))
  const money = (amountMinor: number) => formatMoney({ currency: q.currency, amountMinor }, locale)
  const title = q.number ? `${t(`kind.${q.kind}`)} ${q.number}` : `${t(`kind.${q.kind}`)} · ${t('draftNumber')}`
  const linkBase = (process.env.NEXT_PUBLIC_QUOTE_PUBLIC_BASE ?? '').replace(/\/$/, '')
  const allOk = res.data.checks.every((c) => c.ok)
  const dateInput = q.validUntil ? q.validUntil.toISOString().slice(0, 10) : null

  return (
    <AppShell current="/quotes" title={title}>
      <Link
        href="/quotes"
        className="ui-interactive inline-flex min-h-9 items-center gap-1 rounded-[var(--radius-control)] text-sm text-ink-muted hover:text-ink"
      >
        <ChevronLeft aria-hidden="true" size={16} />
        {t('back')}
      </Link>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold md:text-3xl">
            {title}
            {q.revision > 1 ? <span className="ml-2 text-base font-normal text-ink-muted">{t('revisionShort', { n: q.revision })}</span> : null}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
            <Badge tone={q.expired ? 'danger' : STATUS_TONE[q.status]}>{q.expired ? t('status.EXPIRED') : t(`status.${q.status}`)}</Badge>
            <span>{[q.buyerCompany, q.buyerName].filter(Boolean).join(' · ') || t('noBuyer')}</span>
            {q.sentAt ? <span>· {t('sentAt', { time: f.dateTime(q.sentAt, { dateStyle: 'medium', timeStyle: 'short' }) })}</span> : null}
            {q.lastViewedAt ? <span>· {t('viewed', { time: f.dateTime(q.lastViewedAt, { dateStyle: 'medium', timeStyle: 'short' }) })}</span> : null}
            {q.acceptedAt ? <span>· {t('accepted', { time: f.dateTime(q.acceptedAt, { dateStyle: 'medium' }) })}</span> : null}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {q.caps.canEdit ? <DeleteDraftDialog id={q.id} /> : null}
          {q.caps.canRevise ? <ActionButton id={q.id} kind="revise" label={t('revise')} /> : null}
          {q.caps.canRotateLink ? <RotateLinkDialog id={q.id} linkBase={linkBase} /> : null}
          {q.caps.canConvert ? <ActionButton id={q.id} kind="convert" label={t('convert')} /> : null}
          {q.caps.canSend ? <SendDialog id={q.id} linkBase={linkBase} disabled={!allOk} /> : null}
        </div>
      </div>
      {q.status === 'DRAFT' && !q.caps.canSend ? <p className="mt-2 text-sm text-ink-muted">{t('noSendPermission')}</p> : null}
      {q.status !== 'DRAFT' ? <p className="mt-2 text-sm text-ink-muted">{t('readOnlySent')}</p> : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 content-start gap-4">
          <Card aria-labelledby="basic-title" className="p-5">
            <h2 id="basic-title" className="mb-3 text-base font-semibold">
              {t('basicInfo')}
            </h2>
            {q.caps.canEdit ? (
              <BasicInfoForm
                v={{
                  id: q.id,
                  kind: q.kind,
                  currency: q.currency,
                  locale: q.locale,
                  incoterm: q.incoterm,
                  incotermPlace: q.incotermPlace,
                  validUntil: dateInput,
                  paymentTerms: q.paymentTerms,
                  leadTime: q.leadTime,
                  packaging: q.packaging,
                  containerLoading: q.containerLoading,
                  notes: q.notes,
                  terms: q.terms,
                  payoutAccountId: q.payoutAccountId,
                }}
                payoutAccounts={opts.payoutAccounts.map((a) => ({ id: a.id, label: `${a.label ?? a.bankName} · ${a.currency} · ****${a.last4}` }))}
              />
            ) : (
              <dl className="grid gap-x-4 gap-y-2.5 text-sm sm:grid-cols-[8rem_1fr]">
                {(
                  [
                    [t('incoterm'), [q.incoterm, q.incotermPlace].filter(Boolean).join(' ')],
                    [t('currency'), q.currency],
                    [t('validUntil'), q.validUntil ? f.dateTime(q.validUntil, { dateStyle: 'medium' }) : null],
                    [t('paymentTerms'), q.paymentTerms],
                    [t('leadTime'), q.leadTime],
                    [t('packaging'), q.packaging],
                    [t('containerLoading'), q.containerLoading],
                    [t('notes'), q.notes],
                    [t('terms'), q.terms],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-ink-muted">{k}</dt>
                    <dd className="min-w-0 whitespace-pre-wrap break-words">{v || t('none')}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Card>

          <Card aria-labelledby="lines-title" className="p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 id="lines-title" className="text-base font-semibold">
                {t('lines')}
              </h2>
              {q.caps.canEdit ? <AddLineDialog quoteId={q.id} currency={q.currency} products={products} /> : null}
            </div>
            {q.lines.length === 0 ? (
              <p className="mt-3 text-sm text-ink-muted">{t('linesEmpty')}</p>
            ) : (
              <>
                {/* 桌面表格；窄屏改为卡片，避免横向滚动（mwg: responsive-table） */}
                <table className="mt-3 hidden w-full text-sm md:table">
                  <caption className="sr-only">{t('lines')}</caption>
                  <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">
                        {t('description')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        {t('quantity')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        {t('unitPrice')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        {t('amount')}
                      </th>
                      {q.caps.canEdit ? (
                        <th scope="col" className="px-3 py-2">
                          <span className="sr-only">{t('actions')}</span>
                        </th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {q.lines.map((l) => (
                      <tr key={l.id}>
                        <th scope="row" className="px-3 py-2.5 text-left font-medium text-ink">
                          <span className="whitespace-pre-wrap break-words">{l.description}</span>
                          {l.kind === 'SHIPPING' ? <span className="ml-1 text-xs font-normal text-ink-muted">({t('lineShipping')})</span> : null}
                        </th>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {l.quantity}
                          {l.unit ? ` ${l.unit}` : ''}
                        </td>
                        <td className={cn('px-3 py-2.5 text-right tabular-nums', l.unitPriceMinor === null && 'text-warn')}>
                          {l.unitPriceMinor === null ? t('noPrice') : money(l.unitPriceMinor)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{l.amountMinor === null ? t('none') : money(l.amountMinor)}</td>
                        {q.caps.canEdit ? (
                          <td className="px-1 py-1.5">
                            <div className="flex justify-end">
                              <EditLineDialog
                                quoteId={q.id}
                                currency={q.currency}
                                products={products}
                                v={{
                                  id: l.id,
                                  kind: l.kind,
                                  productId: l.productId,
                                  description: l.description,
                                  quantity: l.quantity,
                                  unit: l.unit,
                                  unitPrice: minorToInput(l.unitPriceMinor, q.currency),
                                }}
                              />
                              <RemoveLineButton quoteId={q.id} lineId={l.id} name={l.description} />
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <ul className="mt-3 divide-y divide-line md:hidden">
                  {q.lines.map((l) => (
                    <li key={l.id} className="flex items-start justify-between gap-2 py-2.5">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium text-ink">{l.description}</p>
                        <p className="text-xs text-ink-muted tabular-nums">
                          {l.quantity}
                          {l.unit ? ` ${l.unit}` : ''} × {l.unitPriceMinor === null ? t('noPrice') : money(l.unitPriceMinor)} ={' '}
                          {l.amountMinor === null ? t('none') : money(l.amountMinor)}
                        </p>
                      </div>
                      {q.caps.canEdit ? (
                        <div className="flex shrink-0">
                          <EditLineDialog
                            quoteId={q.id}
                            currency={q.currency}
                            products={products}
                            v={{
                              id: l.id,
                              kind: l.kind,
                              productId: l.productId,
                              description: l.description,
                              quantity: l.quantity,
                              unit: l.unit,
                              unitPrice: minorToInput(l.unitPriceMinor, q.currency),
                            }}
                          />
                          <RemoveLineButton quoteId={q.id} lineId={l.id} name={l.description} />
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="mt-4 border-t border-line pt-3 text-right">
              <p className="text-lg font-semibold tabular-nums">
                {t('total')} {money(q.totalMinor)}
              </p>
              {q.paymentTerms ? <p className="mt-0.5 text-xs text-ink-muted">{q.paymentTerms}</p> : null}
            </div>
          </Card>
        </div>

        <div className="grid content-start gap-4">
          {q.status === 'DRAFT' ? (
            <Card aria-labelledby="checks-title" className="p-5">
              <h2 id="checks-title" className="text-base font-semibold">
                {t('checks')}
              </h2>
              <ul className="mt-3 grid gap-2 text-sm">
                {res.data.checks
                  .filter((c) => c.key !== 'payout_account' || q.kind === 'PROFORMA')
                  .map((c) => (
                    <li key={c.key} className="flex items-center gap-2">
                      {c.ok ? (
                        <CircleCheck aria-hidden="true" size={16} className="shrink-0 text-ok" />
                      ) : (
                        <CircleX aria-hidden="true" size={16} className="shrink-0 text-danger" />
                      )}
                      <span className="sr-only">{c.ok ? t('checkPassed') : t('fail')}：</span>
                      <span className={c.ok ? 'text-ink' : 'text-danger'}>{t(`check.${c.key}`)}</span>
                    </li>
                  ))}
              </ul>
            </Card>
          ) : null}

          <Card aria-labelledby="tax-title" className="p-5">
            <h2 id="tax-title" className="text-base font-semibold">
              {t('tax')}
            </h2>
            <p className="mt-2 text-sm text-ink-muted">
              {q.taxHint === 'SELLER' ? t('taxSeller') : q.taxHint === 'BUYER' ? t('taxBuyer', { term: q.incoterm ?? '' }) : t('taxNone')}
            </p>
          </Card>

          {q.kind !== 'PROFORMA' ? null : (
            <Card aria-labelledby="payout-title" className="p-5">
              <h2 id="payout-title" className="text-base font-semibold">
                {t('payout')}
              </h2>
              <p className="mt-2 text-sm text-ink-muted">
                {(() => {
                  const a = opts.payoutAccounts.find((x) => x.id === q.payoutAccountId)
                  return a ? `${a.label ?? a.bankName} · ${a.currency} · ****${a.last4}` : t('payoutNone')
                })()}
              </p>
              <p className="mt-1 text-xs text-ink-subtle">{t('payoutHint')}</p>
            </Card>
          )}

          <Card aria-labelledby="hist-title" className="p-5">
            <h2 id="hist-title" className="text-base font-semibold">
              {t('history')}
            </h2>
            <ol className="mt-3 grid gap-2 text-sm">
              {q.history.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-2">
                  {h.id === q.id ? (
                    <span className="font-medium" aria-current="page">
                      {t('revisionShort', { n: h.revision })}
                    </span>
                  ) : (
                    <Link href={`/quotes/${h.id}`} className="text-brand hover:text-brand-strong">
                      {t('revisionShort', { n: h.revision })}
                    </Link>
                  )}
                  <span className="flex items-center gap-2 text-xs text-ink-muted">
                    {h.sentAt ? f.dateTime(h.sentAt, { dateStyle: 'medium' }) : null}
                    <Badge tone={STATUS_TONE[h.status]}>{t(`status.${h.status}`)}</Badge>
                  </span>
                </li>
              ))}
            </ol>
          </Card>

          <Card aria-labelledby="order-title" className="p-5">
            <h2 id="order-title" className="text-base font-semibold">
              {t('order')}
            </h2>
            {q.order ? (
              <>
                <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  <Badge tone={q.order.status === 'CANCELLED' ? 'neutral' : 'ok'}>{t(`orderStatus.${q.order.status}`)}</Badge>
                  {q.order.trackingNumber ? (
                    <span className="text-ink-muted">{[q.order.carrier, q.order.trackingNumber].filter(Boolean).join(' · ')}</span>
                  ) : null}
                  {q.order.cancelReason ? <span className="text-ink-muted">{q.order.cancelReason}</span> : null}
                </p>
                <OrderForm quoteId={q.id} orderId={q.order.id} status={q.order.status} />
              </>
            ) : (
              <p className="mt-2 text-sm text-ink-muted">{t('orderNone')}</p>
            )}
          </Card>
        </div>
      </div>
    </AppShell>
  )
}
