'use client'

import type { WalletCurrency } from '@platform/core'
import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { cn } from '@/lib/utils'
import type { WalletCurrencyOption } from '@/server/wallet-currency'
import type { FirstFundCopy } from './estimate-balance-card'
import { formatMinorBigInt, getMinimumTopupMinorBigInt, SUPPORTED_FIRST_FUND_CURRENCIES } from './first-fund-model'

export interface CurrencyLockCardProps {
  readonly copy: FirstFundCopy
  readonly locale: 'zh-CN' | 'en'
  readonly activeCurrency: WalletCurrency
  readonly isLocked: boolean
  readonly lockFailed: boolean
  readonly options?: readonly WalletCurrencyOption[]
  readonly undecided?: boolean
  readonly onSelectCurrency: (next: WalletCurrency) => void
  readonly onConfirmLockCurrency: (lockedCurrency: WalletCurrency) => void
}

export function CurrencyLockCard({
  copy,
  locale,
  activeCurrency,
  isLocked,
  lockFailed,
  options,
  undecided = false,
  onSelectCurrency,
  onConfirmLockCurrency,
}: CurrencyLockCardProps) {
  const baseId = useId()
  const lockTriggerRef = useRef<HTMLButtonElement>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const unpayable = options?.find((o) => o.code === activeCurrency)?.receivable === false
  const minTopupMinor = getMinimumTopupMinorBigInt(activeCurrency)
  const minTopupDisplay = formatMinorBigInt(minTopupMinor, activeCurrency, locale)
  const activeMeta = copy.currencyCard.currencies[activeCurrency]

  return (
    <section
      data-first-fund-card="currency-lock"
      data-currency-lock-state={isLocked ? 'locked' : 'pick'}
      data-active-currency={activeCurrency}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="type-caption font-medium text-brand">{copy.currencyCard.badge}</p>
          <h2 className="type-h2 text-ink">{copy.currencyCard.title}</h2>
          <p className="type-body text-ink-muted">{copy.currencyCard.description}</p>
        </div>
        <span
          className={cn(
            'inline-flex min-h-8 items-center rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-medium',
            isLocked ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
          )}
        >
          {isLocked ? `${copy.currencyCard.statusLockedBadge} · ${activeCurrency}` : copy.currencyCard.statusPickBadge}
        </span>
      </div>

      {/* MWG forms & accessibility：2-5 个互斥单选项使用 <fieldset>/<legend> + 可见 radio，严禁用 <ul>/<ol> 包裹 */}
      <fieldset className="min-w-0 space-y-3">
        <legend className="type-body-strong text-ink">{copy.currencyCard.legend}</legend>

        <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {SUPPORTED_FIRST_FUND_CURRENCIES.map((code) => {
            const radioId = `${baseId}-currency-${code}`
            const checked = !undecided && activeCurrency === code
            const option = isLocked ? undefined : options?.find((o) => o.code === code)
            const meta = copy.currencyCard.currencies[code]
            return (
              <div
                key={code}
                className={cn(
                  'ui-interactive flex min-w-0 items-start gap-2.5 rounded-[var(--radius-control)] border p-3',
                  checked ? 'border-brand bg-brand-soft' : 'border-line bg-canvas hover:border-line-strong',
                  isLocked && !checked ? 'opacity-60' : undefined,
                )}
              >
                <input
                  id={radioId}
                  type="radio"
                  name="settlementCurrency"
                  value={code}
                  data-currency-option={code}
                  checked={checked}
                  disabled={isLocked}
                  onChange={() => {
                    if (!isLocked) onSelectCurrency(code)
                  }}
                  className="mt-1 size-4 shrink-0 accent-brand disabled:cursor-not-allowed"
                />
                <label
                  htmlFor={radioId}
                  className={cn('flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5', isLocked ? 'cursor-not-allowed' : 'cursor-pointer')}
                >
                  <span className="type-body-strong text-ink">{meta.name}</span>
                  <span className="type-caption text-ink-muted [overflow-wrap:anywhere]">{meta.hint}</span>
                  {option ? (
                    <span data-currency-readiness={option.receivable && option.priced ? 'ready' : 'missing'} className="type-caption text-ink">
                      {option.receivable ? copy.currencyCard.readiness.receivable : copy.currencyCard.readiness.notReceivable}
                      {' · '}
                      {option.priced ? copy.currencyCard.readiness.priced : copy.currencyCard.readiness.notPriced}
                    </span>
                  ) : null}
                </label>
              </div>
            )
          })}
        </div>
      </fieldset>

      {!isLocked && options && !options.some((o) => o.receivable && o.priced) ? (
        <p data-currency-none-usable="" role="status" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 text-sm text-ink">
          {copy.currencyCard.readiness.noneUsable}
        </p>
      ) : null}

      {isLocked ? (
        <div data-currency-locked-readonly="" role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-sm text-ink">
          <p className="type-body-strong text-ok">{copy.currencyCard.lockedReadonlyNotice}</p>
          <p className="mt-1 type-caption text-ink-muted">
            {copy.currencyCard.minTopupLabel}: <span className="font-mono font-medium text-ink">{minTopupDisplay}</span>
          </p>
        </div>
      ) : (
        <div
          data-currency-lock-warning="visible"
          className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 space-y-1">
            <p className="type-body-strong text-warn">{copy.currencyCard.lockWarningTitle}</p>
            <p className="type-caption text-ink-muted">{copy.currencyCard.lockWarningBody}</p>
            {undecided ? null : (
              <p className="type-caption text-ink-muted">
                {copy.currencyCard.minTopupLabel}: <span className="font-mono font-medium text-ink">{minTopupDisplay}</span>
              </p>
            )}
          </div>
          <Button
            ref={lockTriggerRef}
            type="button"
            variant="outline"
            data-currency-action="open-lock-confirm"
            disabled={undecided || unpayable}
            onClick={() => setConfirmOpen(true)}
            className="ui-press-outline min-h-11 shrink-0"
          >
            {copy.currencyCard.openLockConfirmButton}
          </Button>
        </div>
      )}

      {lockFailed ? (
        <p data-currency-lock-error="" role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
          {copy.currencyCard.lockFailed}
        </p>
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={copy.currencyCard.confirmDialog.title}
        description={copy.currencyCard.confirmDialog.description}
        tone="default"
        locale={locale}
        returnFocusRef={lockTriggerRef}
        summaryItems={[
          { label: copy.currencyCard.confirmDialog.currencySummaryLabel, value: activeMeta.name },
          { label: copy.currencyCard.confirmDialog.minTopupSummaryLabel, value: minTopupDisplay },
        ]}
        consequences={[copy.currencyCard.confirmDialog.consequencePermanent, copy.currencyCard.confirmDialog.consequenceNoExchange]}
        confirmLabel={copy.currencyCard.confirmDialog.confirmButton}
        cancelLabel={copy.currencyCard.confirmDialog.cancelButton}
        onConfirm={() => {
          onConfirmLockCurrency(activeCurrency)
        }}
      />
    </section>
  )
}
