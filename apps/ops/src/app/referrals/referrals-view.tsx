// 运营台 /referrals 视图（纯服务端渲染，不声明 use client）：
// 比例历史只读展示（只增不改，无编辑/删除入口）；可写角色看到原生 POST 表单（server action）；
// 支持按商户筛选推荐关系，展示每个推荐人的累计分成/已发放/待发放（美元 micros 与钱包币种）及每笔发放的参考汇率版本。
// MWG：forms（label for/id、required、aria-describedby、POST、提交按钮动作文案）、responsive-table（caption、th scope、横向滚动容器）。

import type { ReactNode } from 'react'
import type { OpsReferralItem, ReferralShareConfigItem } from '../../../../../packages/db-repositories/src/referral.ts'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  filterReferralsByMerchant,
  formatBpsAsPercent,
  formatExactMicrosCount,
  formatPayoutFxVersion,
  formatUsdMicros,
  formatWalletCurrencyMicros,
  type OpsReferralPayoutItem,
  type OpsReferrerShareSummary,
  type ReferralsStatus,
} from './referrals-model'

const fieldClass =
  'mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle'
const cardClass = 'rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const thClass = 'px-3 py-2 text-left text-xs font-medium text-ink-muted'
const tdClass = 'px-3 py-2 align-top text-sm text-ink [overflow-wrap:anywhere]'

const utc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')}`

function TableFrame({ labelledBy, children }: { labelledBy: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: 可横向滚动的表格容器需要能用键盘聚焦（MWG responsive-table）
    <section aria-labelledby={labelledBy} tabIndex={0} className="mt-3 overflow-x-auto rounded-[var(--radius-control)] border border-line">
      {children}
    </section>
  )
}

function renderDualShareCell(input: {
  readonly usdMicros: string
  readonly walletCurrency: string | null
  readonly walletMicros: string | null
  readonly usdMicrosSuffix: string
  readonly walletNotOpened: string
  readonly fxPendingNotice: string
}) {
  const walletLine =
    input.walletCurrency === null
      ? input.walletNotOpened
      : input.walletCurrency === 'USD'
        ? null
        : input.walletMicros !== null
          ? formatWalletCurrencyMicros(input.walletMicros, input.walletCurrency)
          : `${input.walletCurrency} · ${input.fxPendingNotice}`

  return (
    <div className="space-y-0.5">
      <div className="font-medium tabular-nums text-ink">{formatUsdMicros(input.usdMicros)}</div>
      <div className="text-xs tabular-nums text-ink-muted">
        {formatExactMicrosCount(input.usdMicros)} {input.usdMicrosSuffix}
      </div>
      {walletLine ? <div className="text-xs tabular-nums text-ink-muted">{walletLine}</div> : null}
    </div>
  )
}

export function ReferralsOpsView({
  locale,
  config,
  referrals,
  canWrite,
  status,
  action,
  merchantFilterEnabled = false,
  merchantQuery = '',
  referrerSummaries,
  payouts,
}: {
  readonly locale: string
  readonly config: readonly ReferralShareConfigItem[]
  readonly referrals: readonly OpsReferralItem[]
  readonly canWrite: boolean
  readonly status: ReferralsStatus | null
  readonly action: string | ((formData: FormData) => void | Promise<void>)
  readonly merchantFilterEnabled?: boolean
  readonly merchantQuery?: string
  readonly referrerSummaries?: readonly OpsReferrerShareSummary[]
  readonly payouts?: readonly OpsReferralPayoutItem[]
}) {
  const copy = locale === 'en' ? en : zhCN
  const nowIso = new Date().toISOString()
  const current = config.find((c) => c.effectiveFromIso <= nowIso) ?? null
  const latest = config[0] ?? null
  const trimmedMerchant = merchantQuery.trim()
  const visibleReferrals = trimmedMerchant ? filterReferralsByMerchant(referrals, trimmedMerchant) : referrals
  const statusText =
    status === 'saved'
      ? copy.statusSaved
      : status === 'invalid'
        ? copy.statusInvalid
        : status === 'forbidden'
          ? copy.statusForbidden
          : status === 'unavailable'
            ? copy.statusUnavailable
            : null

  return (
    <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
      <header className="space-y-1.5">
        <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
      </header>

      {statusText ? (
        status === 'saved' ? (
          <p role="status" className="type-body rounded-[var(--radius-control)] bg-ok-soft px-4 py-3 text-ok">
            {statusText}
          </p>
        ) : (
          <p role="alert" className="type-body rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
            {statusText}
          </p>
        )
      ) : null}

      <section aria-labelledby="referral-rate-heading" className={cardClass}>
        <h2 id="referral-rate-heading" className="type-h2 text-ink">
          {copy.currentRateLabel}
        </h2>
        <p className="mt-2 text-3xl font-semibold text-ink">{current ? formatBpsAsPercent(current.shareBps) : copy.currentRateNone}</p>
        {latest && latest !== current ? (
          <p className="type-caption mt-1 text-ink-muted">
            {formatBpsAsPercent(latest.shareBps)} · {copy.colEffectiveFrom} {utc(latest.effectiveFromIso)}
          </p>
        ) : null}

        <h3 id="referral-history-heading" className="type-h3 mt-6 text-ink">
          {copy.historyHeading}
        </h3>
        <TableFrame labelledBy="referral-history-heading">
          <table className="w-full min-w-[40rem] border-collapse">
            <caption className="sr-only">{copy.historyCaption}</caption>
            <thead className="bg-canvas">
              <tr>
                <th scope="col" className={thClass}>
                  {copy.colRate}
                </th>
                <th scope="col" className={thClass}>
                  {copy.colEffectiveFrom}
                </th>
                <th scope="col" className={thClass}>
                  {copy.colReason}
                </th>
                <th scope="col" className={thClass}>
                  {copy.colCreatedAt}
                </th>
              </tr>
            </thead>
            <tbody>
              {config.map((c) => (
                <tr key={c.id} className="border-t border-line">
                  <td className={tdClass}>
                    {formatBpsAsPercent(c.shareBps)}
                    {c.isSeed ? (
                      <span className="ml-2 rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 text-xs text-brand-strong">{copy.seedBadge}</span>
                    ) : null}
                  </td>
                  <td className={tdClass}>{utc(c.effectiveFromIso)}</td>
                  <td className={tdClass}>{c.isSeed ? copy.seedBadge : c.reason}</td>
                  <td className={tdClass}>{utc(c.createdAtIso)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      </section>

      <section aria-labelledby="referral-form-heading" className={cardClass}>
        <h2 id="referral-form-heading" className="type-h2 text-ink">
          {copy.formHeading}
        </h2>
        <p className="type-caption mt-1 text-ink-muted">{copy.nonRetroactiveNote}</p>
        {canWrite ? (
          <form
            action={action}
            method={typeof action === 'string' ? 'post' : undefined}
            aria-labelledby="referral-form-heading"
            className="mt-4 grid gap-4 sm:grid-cols-2"
          >
            <div>
              <label htmlFor="referral-rate-percent" className="block text-sm font-medium text-ink">
                {copy.percentLabel}
              </label>
              <input
                id="referral-rate-percent"
                name="percent"
                type="text"
                inputMode="decimal"
                required
                autoComplete="off"
                aria-describedby="referral-rate-percent-hint"
                className={fieldClass}
              />
              <p id="referral-rate-percent-hint" className="type-caption mt-1 text-ink-muted">
                {copy.percentHint}
              </p>
            </div>
            <div>
              <label htmlFor="referral-rate-effective" className="block text-sm font-medium text-ink">
                {copy.effectiveLabel}
              </label>
              <input
                id="referral-rate-effective"
                name="effectiveFrom"
                type="datetime-local"
                aria-describedby="referral-rate-effective-hint"
                className={fieldClass}
              />
              <p id="referral-rate-effective-hint" className="type-caption mt-1 text-ink-muted">
                {copy.effectiveHint}
              </p>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="referral-rate-reason" className="block text-sm font-medium text-ink">
                {copy.reasonLabel}
              </label>
              <textarea
                id="referral-rate-reason"
                name="reason"
                required
                minLength={4}
                maxLength={500}
                rows={3}
                aria-describedby="referral-rate-reason-hint"
                className={fieldClass}
              />
              <p id="referral-rate-reason-hint" className="type-caption mt-1 text-ink-muted">
                {copy.reasonHint}
              </p>
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.submitButton}
              </button>
            </div>
          </form>
        ) : (
          <p className="type-body mt-4 rounded-[var(--radius-control)] bg-canvas px-4 py-3 text-ink-muted">{copy.readOnlyNotice}</p>
        )}
      </section>

      <section aria-labelledby="referral-list-heading" className={cardClass}>
        <h2 id="referral-list-heading" className="type-h2 text-ink">
          {copy.referralsHeading}
        </h2>

        {merchantFilterEnabled ? (
          <search className="mt-4">
            <form action="/referrals" method="get" className="flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1 basis-60">
                <label htmlFor="referral-merchant-filter" className="block text-xs font-medium text-ink">
                  {copy.filterLabel}
                </label>
                <input
                  id="referral-merchant-filter"
                  name="merchant"
                  type="search"
                  defaultValue={trimmedMerchant}
                  placeholder={copy.filterPlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                  className={fieldClass}
                />
              </div>
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.filterApplyButton}
              </button>
              {trimmedMerchant ? (
                <a
                  href="/referrals"
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 text-sm font-medium text-brand hover:text-brand-strong"
                >
                  {copy.filterClearLink}
                </a>
              ) : null}
            </form>
          </search>
        ) : null}

        {visibleReferrals.length === 0 ? (
          <p className="type-body mt-3 text-ink-muted">{trimmedMerchant ? copy.emptyFilteredReferrals : copy.emptyReferrals}</p>
        ) : (
          <TableFrame labelledBy="referral-list-heading">
            <table className="w-full min-w-[48rem] border-collapse">
              <caption className="sr-only">{copy.referralsCaption}</caption>
              <thead className="bg-canvas">
                <tr>
                  <th scope="col" className={thClass}>
                    {copy.colReferrer}
                  </th>
                  <th scope="col" className={thClass}>
                    {copy.colReferred}
                  </th>
                  <th scope="col" className={thClass}>
                    {copy.colCode}
                  </th>
                  <th scope="col" className={thClass}>
                    {copy.colBoundAt}
                  </th>
                  <th scope="col" className={`${thClass} text-right`}>
                    {copy.colAccrued}
                  </th>
                  <th scope="col" className={`${thClass} text-right`}>
                    {copy.colPaid}
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleReferrals.map((r) => (
                  <tr key={r.referralId} className="border-t border-line">
                    <td className={tdClass}>{r.referrerName}</td>
                    <td className={tdClass}>{r.referredName}</td>
                    <td className={`${tdClass} font-mono`}>{r.code}</td>
                    <td className={tdClass}>{utc(r.boundAtIso)}</td>
                    <td className={`${tdClass} text-right tabular-nums`}>{formatUsdMicros(r.accruedUsdMicros)}</td>
                    <td className={`${tdClass} text-right tabular-nums`}>{formatUsdMicros(r.paidUsdMicros)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
        )}
      </section>

      {referrerSummaries !== undefined ? (
        <section data-referrer-share-summary="" aria-labelledby="referrer-summary-heading" className={cardClass}>
          <h2 id="referrer-summary-heading" className="type-h2 text-ink">
            {copy.referrerSummaryHeading}
          </h2>
          <p className="type-caption mt-1 text-ink-muted">{copy.referrerSummaryNote}</p>
          {referrerSummaries.length === 0 ? (
            <p className="type-body mt-3 text-ink-muted">{copy.emptyReferrerSummary}</p>
          ) : (
            <TableFrame labelledBy="referrer-summary-heading">
              <table className="w-full min-w-[52rem] border-collapse">
                <caption className="sr-only">{copy.referrerSummaryCaption}</caption>
                <thead className="bg-canvas">
                  <tr>
                    <th scope="col" className={thClass}>
                      {copy.colReferrer}
                    </th>
                    <th scope="col" className={thClass}>
                      {copy.colReferredCount}
                    </th>
                    <th scope="col" className={thClass}>
                      {copy.colWalletCurrency}
                    </th>
                    <th scope="col" className={`${thClass} text-right`}>
                      {copy.colAccrued}
                    </th>
                    <th scope="col" className={`${thClass} text-right`}>
                      {copy.colPaid}
                    </th>
                    <th scope="col" className={`${thClass} text-right`}>
                      {copy.colPending}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {referrerSummaries.map((item) => (
                    <tr key={item.referrerRef} className="border-t border-line">
                      <td className={tdClass}>
                        <div className="font-medium text-ink">{item.referrerName}</div>
                        {item.referralCode ? <div className="font-mono text-xs text-ink-muted">{item.referralCode}</div> : null}
                      </td>
                      <td className={`${tdClass} tabular-nums`}>{item.referredCount}</td>
                      <td className={tdClass}>{item.walletCurrency ?? copy.walletNotOpened}</td>
                      <td className={`${tdClass} text-right`}>
                        {renderDualShareCell({
                          usdMicros: item.accruedUsdMicros,
                          walletCurrency: item.walletCurrency,
                          walletMicros: item.accruedWalletMicros,
                          usdMicrosSuffix: copy.usdMicrosSuffix,
                          walletNotOpened: copy.walletNotOpened,
                          fxPendingNotice: copy.fxPendingNotice,
                        })}
                      </td>
                      <td className={`${tdClass} text-right`}>
                        {renderDualShareCell({
                          usdMicros: item.paidUsdMicros,
                          walletCurrency: item.walletCurrency,
                          walletMicros: item.paidWalletMicros,
                          usdMicrosSuffix: copy.usdMicrosSuffix,
                          walletNotOpened: copy.walletNotOpened,
                          fxPendingNotice: copy.fxPendingNotice,
                        })}
                      </td>
                      <td className={`${tdClass} text-right`}>
                        {renderDualShareCell({
                          usdMicros: item.pendingUsdMicros,
                          walletCurrency: item.walletCurrency,
                          walletMicros: item.pendingWalletMicros,
                          usdMicrosSuffix: copy.usdMicrosSuffix,
                          walletNotOpened: copy.walletNotOpened,
                          fxPendingNotice: copy.fxPendingNotice,
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          )}
        </section>
      ) : null}

      {payouts !== undefined ? (
        <section data-referral-payouts-ledger="" aria-labelledby="referral-payouts-heading" className={cardClass}>
          <h2 id="referral-payouts-heading" className="type-h2 text-ink">
            {copy.payoutsHeading}
          </h2>
          {payouts.length === 0 ? (
            <p className="type-body mt-3 text-ink-muted">{copy.emptyPayouts}</p>
          ) : (
            <TableFrame labelledBy="referral-payouts-heading">
              <table className="w-full min-w-[48rem] border-collapse">
                <caption className="sr-only">{copy.payoutsCaption}</caption>
                <thead className="bg-canvas">
                  <tr>
                    <th scope="col" className={thClass}>
                      {copy.colPayoutTime}
                    </th>
                    <th scope="col" className={thClass}>
                      {copy.colReferrer}
                    </th>
                    <th scope="col" className={`${thClass} text-right`}>
                      {copy.colPayoutUsd}
                    </th>
                    <th scope="col" className={`${thClass} text-right`}>
                      {copy.colPayoutWallet}
                    </th>
                    <th scope="col" className={thClass}>
                      {copy.colFxVersion}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {payouts.map((p) => (
                    <tr key={p.payoutRef} className="border-t border-line">
                      <td className={`${tdClass} tabular-nums`}>{utc(p.createdAtIso)}</td>
                      <td className={tdClass}>{p.referrerName}</td>
                      <td className={`${tdClass} text-right tabular-nums`}>
                        <div>{formatUsdMicros(p.amountUsdMicros)}</div>
                        <div className="text-xs text-ink-muted">
                          {formatExactMicrosCount(p.amountUsdMicros)} {copy.usdMicrosSuffix}
                        </div>
                      </td>
                      <td className={`${tdClass} text-right font-medium tabular-nums`}>{formatWalletCurrencyMicros(p.amountMicros, p.currency)}</td>
                      <td className={tdClass}>
                        {formatPayoutFxVersion({
                          currency: p.currency,
                          fxRate: p.fxRate,
                          fxEffectiveDate: p.fxEffectiveDate,
                          fxSource: p.fxSource,
                          usdDirectLabel: copy.fxUsdDirect,
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          )}
        </section>
      ) : null}
    </div>
  )
}
