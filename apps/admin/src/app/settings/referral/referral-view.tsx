// 商户后台 /settings/referral 视图（纯服务端渲染，不声明 use client）：
// 推荐码、只读分享链接、当前比例与说明、合计、被推荐商户（只显示打码名称）与发放记录。
// MWG：forms（label for/id、只读输入保留可选中复制）、responsive-table（caption、th scope、可聚焦横向滚动容器）。

import type { MyReferralSummary } from '@platform/db-repositories/referral'
import type { ReactNode } from 'react'
import { ReaderTime } from '@/components/local-time'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { buildReferralShareUrl, formatBpsAsPercent, formatMicros, formatUsdMicros } from './referral-model'

export type ReferralSettingsState =
  | { readonly kind: 'ready'; readonly summary: MyReferralSummary }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'unavailable' }

const cardClass = 'rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const thClass = 'px-3 py-2 text-left text-xs font-medium text-ink-muted'
const tdClass = 'px-3 py-2 align-top text-sm text-ink [overflow-wrap:anywhere]'
const utc = (iso: string) => <ReaderTime value={`${iso.slice(0, 16).replace('T', ' ')} UTC`} />

function TableFrame({ labelledBy, children }: { labelledBy: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: 可横向滚动的表格容器需要能用键盘聚焦（MWG responsive-table）
    <section aria-labelledby={labelledBy} tabIndex={0} className="mt-3 overflow-x-auto rounded-[var(--radius-control)] border border-line">
      {children}
    </section>
  )
}

export function ReferralSettingsView({
  locale,
  state,
  wwwOrigin,
}: {
  readonly locale: string
  readonly state: ReferralSettingsState
  readonly wwwOrigin: string
}) {
  const copy = locale === 'en' ? en : zhCN
  if (state.kind !== 'ready') {
    return (
      <p role={state.kind === 'forbidden' ? 'note' : 'alert'} className="type-body rounded-[var(--radius-control)] bg-canvas px-4 py-3 text-ink-muted">
        {state.kind === 'forbidden' ? copy.forbidden : copy.unavailable}
      </p>
    )
  }
  const { summary } = state
  const shareUrl = buildReferralShareUrl(wwwOrigin, summary.sharePath)

  return (
    <div className="space-y-6">
      <section aria-labelledby="referral-code-heading" className={cardClass}>
        <h2 id="referral-code-heading" className="type-h2 text-ink">
          {copy.codeHeading}
        </h2>
        {summary.code ? (
          <>
            <p className="mt-2 font-mono text-3xl font-semibold tracking-wider text-ink">{summary.code}</p>
            {shareUrl ? (
              <div className="mt-4">
                <label htmlFor="referral-share-link" className="block text-sm font-medium text-ink">
                  {copy.shareLinkLabel}
                </label>
                <input
                  id="referral-share-link"
                  type="url"
                  readOnly
                  value={shareUrl}
                  aria-describedby="referral-share-link-hint"
                  className="mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3 py-2 font-mono text-sm text-ink"
                />
                <p id="referral-share-link-hint" className="type-caption mt-1 text-ink-muted">
                  {copy.shareLinkHint}
                </p>
              </div>
            ) : null}
          </>
        ) : (
          <p className="type-body mt-2 text-ink-muted">{copy.noCode}</p>
        )}
        <dl className="mt-5 border-t border-line pt-4">
          <dt className="type-caption text-ink-muted">{copy.rateLabel}</dt>
          <dd className="mt-0.5 text-xl font-semibold text-ink">{summary.shareBps === null ? copy.rateNone : formatBpsAsPercent(summary.shareBps)}</dd>
        </dl>
        <p className="type-caption mt-1 text-ink-muted">{copy.rateNote}</p>
      </section>

      <section aria-labelledby="referral-totals-heading" className={cardClass}>
        <h2 id="referral-totals-heading" className="type-h2 text-ink">
          {copy.totalsHeading}
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          {(
            [
              [copy.totalAccrued, summary.totals.accruedUsdMicros],
              [copy.totalPaid, summary.totals.paidUsdMicros],
              [copy.totalPending, summary.totals.pendingUsdMicros],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="rounded-[var(--radius-control)] bg-canvas px-3.5 py-2.5">
              <dt className="type-caption text-ink-muted">{label}</dt>
              <dd className="mt-0.5 text-lg font-semibold tabular-nums text-ink">{formatUsdMicros(value)}</dd>
            </div>
          ))}
        </dl>
        <p className="type-caption mt-3 text-ink-muted">{copy.creditNote}</p>
      </section>

      <section aria-labelledby="referral-referred-heading" className={cardClass}>
        <h2 id="referral-referred-heading" className="type-h2 text-ink">
          {copy.referredHeading}
        </h2>
        {summary.referred.length === 0 ? (
          <p className="type-body mt-3 text-ink-muted">{copy.emptyReferred}</p>
        ) : (
          <TableFrame labelledBy="referral-referred-heading">
            <table className="w-full min-w-[32rem] border-collapse">
              <caption className="sr-only">{copy.referredCaption}</caption>
              <thead className="bg-canvas">
                <tr>
                  <th scope="col" className={thClass}>
                    {copy.colMerchant}
                  </th>
                  <th scope="col" className={thClass}>
                    {copy.colBoundAt}
                  </th>
                  <th scope="col" className={`${thClass} text-right`}>
                    {copy.colAccrued}
                  </th>
                </tr>
              </thead>
              <tbody>
                {summary.referred.map((r) => (
                  <tr key={r.referralId} className="border-t border-line">
                    <td className={tdClass}>{r.maskedName}</td>
                    <td className={tdClass}>{utc(r.boundAtIso)}</td>
                    <td className={`${tdClass} text-right tabular-nums`}>{formatUsdMicros(r.accruedUsdMicros)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
        )}
      </section>

      <section aria-labelledby="referral-payouts-heading" className={cardClass}>
        <h2 id="referral-payouts-heading" className="type-h2 text-ink">
          {copy.payoutsHeading}
        </h2>
        {summary.payouts.length === 0 ? (
          <p className="type-body mt-3 text-ink-muted">{copy.emptyPayouts}</p>
        ) : (
          <TableFrame labelledBy="referral-payouts-heading">
            <table className="w-full min-w-[32rem] border-collapse">
              <caption className="sr-only">{copy.payoutsCaption}</caption>
              <thead className="bg-canvas">
                <tr>
                  <th scope="col" className={thClass}>
                    {copy.colPaidAt}
                  </th>
                  <th scope="col" className={`${thClass} text-right`}>
                    {copy.colAmount}
                  </th>
                  <th scope="col" className={`${thClass} text-right`}>
                    {copy.colAmountUsd}
                  </th>
                </tr>
              </thead>
              <tbody>
                {summary.payouts.map((p) => (
                  <tr key={p.id} className="border-t border-line">
                    <td className={tdClass}>{utc(p.createdAtIso)}</td>
                    <td className={`${tdClass} text-right tabular-nums`}>{formatMicros(p.amountMicros, p.currency)}</td>
                    <td className={`${tdClass} text-right tabular-nums`}>{formatUsdMicros(p.amountUsdMicros)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
        )}
      </section>
    </div>
  )
}
