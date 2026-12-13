// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D04 报价与收款只读兼容视图（6:578）+ D23 结构预览（11:1849）。
// 纯服务端/只读组件（无 'use client'）：严守既有锁测 adm-quote-dispute-evidence.test.ts 边界——
// 零 <button>/[role="button"]、零 <a>、零 <form>/<input>/<select>/<textarea>、零 <article>，
// 原样承载 <DisputeEvidence /> 争议举证队列；完整交互版 D04/D23 工作台位于 /quotes/editor（sales-quotes.tsx）。
import type { ReactNode } from 'react'
import { DataRow } from '@/components/ui/data-row'
import { getSalesDesktopCopy } from './sales-messages'

export interface SalesQuotesReadonlyDesktopProps {
  locale: string
  title?: string
  children?: ReactNode
}

export function SalesQuotesReadonlyDesktop({ locale, title, children }: SalesQuotesReadonlyDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.quotes
  const tabLabels = [t.tabs.quotes, t.tabs.proforma, t.tabs.payments, t.tabs.reconciliation, t.tabs.disputes]

  return (
    <div data-desktop-section="quotes-readonly" className="mx-auto max-w-[1128px] space-y-5">
      {/* PageHeader — D04 (6:578) */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{title ?? t.title}</h1>
          <p className="type-body text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="type-caption inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-3 py-1.5 text-ink-muted">
            {t.readonlyNotice}
          </span>
        </div>
      </header>

      {/* 4 张 KPI 诚实指标卡（使用 div，绝不使用 article 以避免干扰争议队列锁测） */}
      <section aria-label={t.title} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div
          data-kpi-card="pending-view"
          className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
        >
          <span className="type-body text-ink-muted">{t.kpi.pendingView}</span>
          <span className="type-metric text-ink">{copy.common.countZero}</span>
          <span className="type-caption text-ink-muted">{t.kpi.pendingViewSub}</span>
        </div>
        <div
          data-kpi-card="pending-pay"
          className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
        >
          <span className="type-body text-ink-muted">{t.kpi.pendingPay}</span>
          <span className="type-metric text-ink">{copy.common.dash}</span>
          <span className="type-caption text-ink-muted">{t.kpi.pendingPaySub}</span>
        </div>
        <div
          data-kpi-card="received-month"
          className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
        >
          <span className="type-body text-ink-muted">{t.kpi.receivedMonth}</span>
          <span className="type-metric text-ink">{copy.common.dash}</span>
          <span className="type-caption text-ink-muted">{t.kpi.receivedMonthSub}</span>
        </div>
        <div
          data-kpi-card="disputes"
          className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
        >
          <span className="type-body text-ink-muted">{t.kpi.disputes}</span>
          <span className="type-metric text-ink">{copy.common.dash}</span>
          <span className="type-caption text-ink-muted">{t.kpi.disputesSub}</span>
        </div>
      </section>

      {/* 5 分区标签条（纯视觉语义列表，无 button/a） */}
      <div className="overflow-x-auto border-b border-line">
        <ul aria-label={t.tabsLabel} className="flex items-center gap-6">
          {tabLabels.map((label, idx) => (
            <li
              key={label}
              className={`whitespace-nowrap pb-2.5 ${
                idx === 0 ? 'type-body-strong border-b-2 border-brand text-brand' : 'type-body border-b-2 border-transparent text-ink-muted'
              }`}
            >
              {label}
            </li>
          ))}
        </ul>
      </div>

      {/* D04 6 列报价单主表卡（诚实空态） */}
      <section
        aria-labelledby="quotes-readonly-caption"
        className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
      >
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <caption id="quotes-readonly-caption" className="sr-only">
              {t.tableCaption}
            </caption>
            <thead>
              <tr className="border-b border-line bg-surface-muted">
                <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                  {t.columns.code}
                </th>
                <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                  {t.columns.buyer}
                </th>
                <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                  {t.columns.amount}
                </th>
                <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                  {t.columns.validUntil}
                </th>
                <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                  {t.columns.status}
                </th>
                <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                  {t.columns.payment}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td colSpan={6} className="px-6 py-10 text-center">
                  <div className="mx-auto flex max-w-md flex-col items-center gap-1.5">
                    <p className="type-h3 text-ink">{t.emptyTitle}</p>
                    <p className="type-body text-ink-muted">{t.emptyBody}</p>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* 原生 details/summary 展开 D23 报价单结构与发送前检查清单（零 button / 零 input / 零 a） */}
      <details data-d23-preview="" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <summary className="type-body-strong cursor-pointer select-none text-ink">{t.d23PreviewSummary}</summary>
        <div className="mt-4 grid grid-cols-1 gap-4 border-t border-line pt-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-3">
            <h2 className="type-h3 text-ink">{t.editor.basicInfoTitle}</h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <DataRow label={t.editor.incotermLabel} value={t.editor.incotermValue} />
              <DataRow label={t.editor.currencyLabel} value={t.editor.currencyValue} />
              <DataRow label={t.editor.validUntilLabel} value={copy.common.dash} />
            </div>
            <p className="type-caption text-ink-muted">{t.editor.lineEmpty}</p>
            <p className="type-caption text-ink-muted">{t.editor.paymentTermsHint}</p>
          </div>
          <div className="space-y-3">
            <h2 className="type-h3 text-ink">{t.editor.channelsTitle}</h2>
            <div className="space-y-2">
              <DataRow label={t.editor.paypalLabel} value={t.editor.channelDisconnected} />
              <DataRow label={t.editor.airwallexLabel} value={t.editor.channelDisconnected} />
            </div>
            <p className="type-caption text-ink-muted">{t.editor.channelsNotice}</p>
            <h2 className="type-h3 pt-1 text-ink">{t.editor.checklistTitle}</h2>
            <ul className="space-y-1.5 text-sm text-ink-muted">
              <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] bg-canvas px-3 py-2">
                <span>{t.editor.checks.priceValid}</span>
                <span className="type-caption rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5">{t.editor.checkStatusPending}</span>
              </li>
              <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] bg-canvas px-3 py-2">
                <span>{t.editor.checks.factSource}</span>
                <span className="type-caption rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5">{t.editor.checkStatusPending}</span>
              </li>
              <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] bg-canvas px-3 py-2">
                <span>{t.editor.checks.approvalGate}</span>
                <span className="type-caption rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5">{t.editor.checkStatusPending}</span>
              </li>
            </ul>
          </div>
        </div>
      </details>

      {/* 退款与争议分区：原样挂载既有 DisputeEvidence 组件 */}
      <section aria-label={t.disputesSectionTitle} className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        {children}
      </section>
    </div>
  )
}
