'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:3] · M09 手机报价单移动审批与快捷样品收款单（57:250）。
// 零假业务数据（不写死 PI-2026-0043 / $28,400 / 银行卡尾号），所有按钮 min-h-11（>=44px），390x844 零横向溢出。
import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { MobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

type SampleCurrency = 'USD' | 'EUR' | 'MYR'

export function MobileQuotesView({ locale, initialState = 'empty' }: { locale: string; initialState?: MobileViewState }) {
  const copy = locale === 'en' ? en : zhCN
  const [viewState, setViewState] = useState<MobileViewState>(initialState)

  const [currency, setCurrency] = useState<SampleCurrency>('USD')
  const [sampleItem, setSampleItem] = useState('')
  const [sampleFee, setSampleFee] = useState('0')
  const [courierFee, setCourierFee] = useState('0')
  const [itemError, setItemError] = useState<string | null>(null)
  const [feeError, setFeeError] = useState<string | null>(null)
  const [draftSummary, setDraftSummary] = useState<{ item: string; total: string } | null>(null)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const parsedSample = Number(sampleFee)
  const parsedCourier = Number(courierFee)
  const feesValid = Number.isFinite(parsedSample) && parsedSample >= 0 && Number.isFinite(parsedCourier) && parsedCourier >= 0
  const formattedTotal = feesValid ? (parsedSample + parsedCourier).toFixed(2) : '—'

  function handleSampleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const trimmedItem = sampleItem.trim()
    const nextItemErr = trimmedItem.length === 0 ? copy.itemError : null
    const nextFeeErr = !feesValid ? copy.feeError : null
    setItemError(nextItemErr)
    setFeeError(nextFeeErr)
    if (nextItemErr || nextFeeErr) {
      setDraftSummary(null)
      return
    }
    setDraftSummary({ item: trimmedItem, total: `${currency} ${formattedTotal}` })
  }

  return (
    <div data-mobile-page="quotes" className="mx-auto w-full max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link
            href="/more"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            ‹ {copy.backToMore}
          </Link>
          <h1 className="text-lg font-bold text-ink">{copy.title}</h1>
        </div>
        <Link href="/quotes" className="ui-interactive inline-flex min-h-11 items-center text-xs font-medium text-brand hover:text-brand-strong">
          {copy.desktopViewLink}
        </Link>
      </div>

      {viewState === 'loading' ? (
        <section data-view-state="loading" aria-busy="true" className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <progress aria-label={copy.loadingLabel} className="h-2 w-24 accent-brand" />
            <span>{copy.loadingLabel}</span>
          </div>
          {[0, 1].map((idx) => (
            <div key={idx} aria-hidden="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <div className="h-4 w-2/3 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="mt-3 h-3 w-full rounded bg-surface-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </section>
      ) : null}

      {viewState === 'error' ? (
        <section data-view-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-5 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
            {copy.errorMessage}
          </p>
          <Button type="button" variant="outline" data-action="retry" className="mt-4 min-h-11" onClick={() => setViewState('empty')}>
            {copy.reload}
          </Button>
        </section>
      ) : null}

      {viewState === 'empty' ? (
        <div data-view-state="empty" className="space-y-4">
          {/* Card 1: 报价发送人工审批 */}
          <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="type-h3 text-ink">{copy.approvalTitle}</h2>
              <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">{copy.approvalBadge}</span>
            </div>
            <div className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas p-3.5">
              <p className="text-sm font-medium text-ink">{copy.approvalEmptyTitle}</p>
              <p className="mt-1 text-xs text-ink-muted">{copy.approvalEmptyBody}</p>
            </div>
            <ul className="space-y-1 text-xs text-ink-muted">
              <li>• {copy.approvalChecklist.tier}</li>
              <li>• {copy.approvalChecklist.terms}</li>
              <li>• {copy.approvalChecklist.bank}</li>
            </ul>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Button type="button" variant="outline" disabled className="min-h-11 w-full">
                {copy.rejectAction}
              </Button>
              <Button type="button" data-quotes-action="approve" disabled className="min-h-11 w-full">
                {copy.approveAction}
              </Button>
            </div>
          </section>

          {/* Card 2: 简化样品单极速开单 */}
          <form
            data-quotes-form="sample"
            noValidate
            onSubmit={handleSampleSubmit}
            className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <div className="space-y-1">
              <h2 className="type-h3 text-ink">{copy.sampleTitle}</h2>
              <p className="text-xs text-ink-muted">{copy.sampleSubtitle}</p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink">{copy.currencyLabel}</span>
              <SegmentedControl
                aria-label={copy.currencyLabel}
                value={currency}
                onValueChange={(v) => {
                  if (v !== currency) setDraftSummary(null)
                  setCurrency(v as SampleCurrency)
                }}
              >
                <SegmentedControlItem value="USD" className="min-h-11">
                  USD
                </SegmentedControlItem>
                <SegmentedControlItem value="EUR" className="min-h-11">
                  EUR
                </SegmentedControlItem>
                <SegmentedControlItem value="MYR" className="min-h-11">
                  MYR
                </SegmentedControlItem>
              </SegmentedControl>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="mobile-sample-item" className="block text-xs font-medium text-ink">
                {copy.itemLabel}
              </label>
              <input
                id="mobile-sample-item"
                data-quotes-field="sample-item"
                type="text"
                required
                placeholder={copy.itemPlaceholder}
                value={sampleItem}
                onChange={(e) => {
                  if (e.target.value !== sampleItem) setDraftSummary(null)
                  setSampleItem(e.target.value)
                  if (itemError) setItemError(null)
                }}
                aria-invalid={itemError ? 'true' : 'false'}
                aria-describedby={itemError ? 'mobile-sample-item-error' : undefined}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
              />
              {itemError ? (
                <p id="mobile-sample-item-error" data-quotes-error="sample-item" role="alert" className="text-xs text-danger">
                  {itemError}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="mobile-sample-fee" className="block text-xs font-medium text-ink">
                  {copy.sampleFeeLabel} ({currency})
                </label>
                <input
                  id="mobile-sample-fee"
                  data-quotes-field="sample-fee"
                  type="number"
                  min="0"
                  step="0.01"
                  value={sampleFee}
                  onChange={(e) => {
                    if (e.target.value !== sampleFee) setDraftSummary(null)
                    setSampleFee(e.target.value)
                    if (feeError) setFeeError(null)
                  }}
                  aria-invalid={feeError ? 'true' : 'false'}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm tabular-nums text-ink"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="mobile-courier-fee" className="block text-xs font-medium text-ink">
                  {copy.courierFeeLabel} ({currency})
                </label>
                <input
                  id="mobile-courier-fee"
                  data-quotes-field="courier-fee"
                  type="number"
                  min="0"
                  step="0.01"
                  value={courierFee}
                  onChange={(e) => {
                    if (e.target.value !== courierFee) setDraftSummary(null)
                    setCourierFee(e.target.value)
                    if (feeError) setFeeError(null)
                  }}
                  aria-invalid={feeError ? 'true' : 'false'}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm tabular-nums text-ink"
                />
              </div>
            </div>

            {feeError ? (
              <p role="alert" className="text-xs text-danger">
                {feeError}
              </p>
            ) : null}

            <div data-quotes-total="" className="flex items-center justify-between rounded-[var(--radius-control)] bg-canvas px-3.5 py-2.5 text-sm">
              <span className="text-ink-muted">{copy.totalLabel}</span>
              <span className="font-semibold tabular-nums text-ink">
                {currency} {formattedTotal}
              </span>
            </div>

            <Button type="submit" className="min-h-11 w-full">
              {copy.generateAction}
            </Button>

            {draftSummary ? (
              <p data-quotes-status="sample-draft" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
                {copy.draftStatus} ({draftSummary.item} · {draftSummary.total})
              </p>
            ) : null}
          </form>
        </div>
      ) : null}
    </div>
  )
}
