'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'
import { type JitReadOnlyState, parseJitState } from './detail-state'
import { type BadgeTone, KpiCard, OpsModalDialog, PolicyNotice, ResponsiveTable, StatusBadge } from './primitives'

export { type JitReadOnlyState, parseJitState }

const JIT_WINDOW_SECONDS = 30 * 60

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds)
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

const JIT_BADGE_TONE: Record<JitReadOnlyState, BadgeTone> = {
  unrequested: 'neutral',
  pending_approval: 'warn',
  authorized: 'ok',
}

export function TenantDetailWorkbench({
  tenantId,
  locale,
  initialJitState = 'unrequested',
}: {
  tenantId: string
  locale: string
  initialJitState?: JitReadOnlyState
}) {
  const wb = locale === 'en' ? en.workbench : zhCN.workbench
  const td = wb.tenantDetail

  const [jitState, setJitState] = useState<JitReadOnlyState>(initialJitState)
  const [remainingSeconds, setRemainingSeconds] = useState(JIT_WINDOW_SECONDS)
  const [jitNotice, setJitNotice] = useState('')

  const [jitModalOpen, setJitModalOpen] = useState(false)
  const [jitScope, setJitScope] = useState('kyb-summary')
  const [jitReason, setJitReason] = useState('')
  const [jitReasonError, setJitReasonError] = useState(false)

  const [revokeModalOpen, setRevokeModalOpen] = useState(false)
  const [revokeNotice, setRevokeNotice] = useState('')

  const [freezeModalOpen, setFreezeModalOpen] = useState(false)
  const [freezeMode, setFreezeMode] = useState<'freeze' | 'unfreeze'>('freeze')
  const [freezeReason, setFreezeReason] = useState('')
  const [freezeReasonError, setFreezeReasonError] = useState(false)
  const [freezeNotice, setFreezeNotice] = useState('')

  const [ledgerModalOpen, setLedgerModalOpen] = useState(false)
  const [ledgerType, setLedgerType] = useState<'credit' | 'reversal'>('credit')
  const [ledgerCurrency, setLedgerCurrency] = useState<'USD' | 'MYR'>('USD')
  const [ledgerAmount, setLedgerAmount] = useState('')
  const [ledgerAmountError, setLedgerAmountError] = useState(false)
  const [ledgerReason, setLedgerReason] = useState('')
  const [ledgerReasonError, setLedgerReasonError] = useState(false)
  const [ledgerNotice, setLedgerNotice] = useState('')

  const jitScopeId = useId()
  const jitReasonId = useId()
  const jitReasonErrorId = useId()
  const freezeModeId = useId()
  const freezeReasonId = useId()
  const freezeReasonErrorId = useId()
  const ledgerTypeId = useId()
  const ledgerCurrencyId = useId()
  const ledgerAmountId = useId()
  const ledgerAmountErrorId = useId()
  const ledgerReasonId = useId()
  const ledgerReasonErrorId = useId()

  const jitReasonRef = useRef<HTMLTextAreaElement>(null)
  const freezeReasonRef = useRef<HTMLTextAreaElement>(null)
  const ledgerAmountRef = useRef<HTMLInputElement>(null)
  const ledgerReasonRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setJitState(initialJitState)
    if (initialJitState === 'authorized') {
      setRemainingSeconds(JIT_WINDOW_SECONDS)
    }
  }, [initialJitState])

  useEffect(() => {
    if (jitState !== 'authorized') return
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => (prev > 0 ? prev - 1 : 0))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [jitState])

  const handleJitSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (jitReason.trim() === '') {
      setJitReasonError(true)
      jitReasonRef.current?.focus()
      return
    }
    setJitReasonError(false)
    setJitState('pending_approval')
    setJitNotice(td.jit.pendingSubmitNotice)
    setJitModalOpen(false)
  }

  const handleRevokeSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setRevokeNotice(td.jit.revokePendingNotice)
  }

  const handleFreezeSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (freezeReason.trim() === '') {
      setFreezeReasonError(true)
      setFreezeNotice('')
      freezeReasonRef.current?.focus()
      return
    }
    setFreezeReasonError(false)
    setFreezeNotice(td.actions.freezeModal.pendingNotice)
  }

  const handleLedgerSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsed = Number(ledgerAmount)
    const invalidAmount = ledgerAmount.trim() === '' || !Number.isFinite(parsed) || parsed <= 0
    const invalidReason = ledgerReason.trim() === ''
    setLedgerAmountError(invalidAmount)
    setLedgerReasonError(invalidReason)
    if (invalidAmount || invalidReason) {
      setLedgerNotice('')
      if (invalidAmount) ledgerAmountRef.current?.focus()
      else ledgerReasonRef.current?.focus()
      return
    }
    setLedgerNotice(td.actions.ledgerModal.pendingNotice)
  }

  return (
    <div data-ops-tenant-detail={tenantId} className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label={td.backToTenants} className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <a
            href="/tenants"
            className="ui-interactive inline-flex min-h-8 items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 font-medium text-ink hover:bg-surface-hover"
          >
            ← {td.backToTenants}
          </a>
          <span aria-hidden="true">/</span>
          <span className="[overflow-wrap:anywhere] font-medium text-ink">
            {td.tenantIdLabel}: {tenantId}
          </span>
        </nav>
        <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
      </div>

      <PolicyNotice tone="info">{td.privacyBanner}</PolicyNotice>

      <section aria-labelledby="ops-tenant-360-overview">
        <h2 id="ops-tenant-360-overview" className="text-base font-semibold text-ink">
          {td.overviewTitle}
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <KpiCard label={td.cards.identity.title} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={td.cards.identity.hint} />
          <KpiCard label={td.cards.trustTier.title} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={td.cards.trustTier.hint} />
          <KpiCard label={td.cards.wallet.title} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={td.cards.wallet.hint} />
          <KpiCard label={td.cards.modelEligibility.title} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={td.cards.modelEligibility.hint} />
          <KpiCard label={td.cards.riskFlags.title} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={td.cards.riskFlags.hint} />
        </div>
      </section>

      <section
        aria-labelledby="ops-tenant-compliance-panel"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0">
          <h2 id="ops-tenant-compliance-panel" className="text-base font-semibold text-ink">
            {td.complianceTitle}
          </h2>
          <p className="mt-1 text-sm text-ink-muted">{td.complianceSubtitle}</p>
        </div>

        <div data-jit-state={jitState} className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">{td.jit.title}</h3>
            <StatusBadge tone={JIT_BADGE_TONE[jitState]}>{td.jit.states[jitState]}</StatusBadge>
          </div>

          <p className="text-sm text-ink-muted">
            {jitState === 'unrequested' ? td.jit.unrequestedDesc : null}
            {jitState === 'pending_approval' ? td.jit.pendingDesc : null}
            {jitState === 'authorized' ? td.jit.authorizedDesc : null}
          </p>

          {jitState === 'authorized' ? (
            <div className="space-y-2 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">{td.jit.countdownLabel}</span>
                <span data-jit-countdown="" className="type-metric text-ok">
                  {formatCountdown(remainingSeconds)}
                </span>
              </div>
              <p className="text-xs text-ink-muted">{td.jit.exportDisabledNote}</p>
            </div>
          ) : null}

          {jitNotice ? (
            <p data-jit-status-notice="" role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {jitNotice}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {jitState === 'authorized' ? (
              <button
                type="button"
                data-ops-action="jit-revoke"
                onClick={() => {
                  setRevokeNotice('')
                  setRevokeModalOpen(true)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-3.5 text-sm font-medium text-danger hover:bg-danger-soft"
              >
                {td.jit.revokeButton}
              </button>
            ) : (
              <button
                type="button"
                data-ops-action="jit-request"
                onClick={() => {
                  setJitReasonError(false)
                  setJitModalOpen(true)
                }}
                className="ui-interactive ui-press-primary inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3.5 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {td.jit.requestButton}
              </button>
            )}

            <button
              type="button"
              data-ops-action="freeze-toggle"
              onClick={() => {
                setFreezeReasonError(false)
                setFreezeNotice('')
                setFreezeModalOpen(true)
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {td.actions.freezeButton}
            </button>

            <button
              type="button"
              data-ops-action="ledger-adjust"
              onClick={() => {
                setLedgerAmountError(false)
                setLedgerReasonError(false)
                setLedgerNotice('')
                setLedgerModalOpen(true)
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {td.actions.ledgerButton}
            </button>
          </div>
        </div>
      </section>

      <ResponsiveTable
        caption={td.activityTitle}
        columns={[td.activityCols.time, td.activityCols.action, td.activityCols.actor, td.activityCols.result]}
        emptyMessage={td.activityEmptyRow}
      />

      <OpsModalDialog
        open={jitModalOpen}
        onClose={() => setJitModalOpen(false)}
        modalId="jit-request"
        title={td.jit.modal.title}
        subtitle={td.jit.modal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleJitSubmit} className="space-y-4" noValidate>
          <PolicyNotice tone="warn">{td.jit.modal.auditNotice}</PolicyNotice>

          <div>
            <label htmlFor={jitScopeId} className="block text-xs font-medium text-ink-muted">
              {td.jit.modal.scopeLabel}
            </label>
            <select
              id={jitScopeId}
              name="scope"
              value={jitScope}
              onChange={(e) => setJitScope(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(td.jit.modal.scopeOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={jitReasonId} className="block text-xs font-medium text-ink-muted">
              {td.jit.modal.reasonLabel}
            </label>
            <textarea
              ref={jitReasonRef}
              id={jitReasonId}
              name="reason"
              rows={3}
              required
              aria-invalid={jitReasonError ? 'true' : 'false'}
              aria-describedby={jitReasonError ? jitReasonErrorId : undefined}
              value={jitReason}
              onChange={(e) => {
                setJitReason(e.target.value)
                if (jitReasonError && e.target.value.trim() !== '') setJitReasonError(false)
              }}
              placeholder={td.jit.modal.reasonPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {jitReasonError ? (
              <p id={jitReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {td.jit.modal.reasonError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside confirmation modals
              autoFocus
              onClick={() => setJitModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {td.jit.modal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>

      <OpsModalDialog
        open={revokeModalOpen}
        onClose={() => setRevokeModalOpen(false)}
        modalId="jit-revoke"
        title={td.jit.revokeModal.title}
        subtitle={td.jit.revokeModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleRevokeSubmit} className="space-y-4">
          {revokeNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {revokeNotice}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside confirmation modals
              autoFocus
              onClick={() => setRevokeModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-white hover:opacity-95"
            >
              {td.jit.revokeModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>

      <OpsModalDialog
        open={freezeModalOpen}
        onClose={() => setFreezeModalOpen(false)}
        modalId="freeze-confirm"
        title={td.actions.freezeModal.title}
        subtitle={td.actions.freezeModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleFreezeSubmit} className="space-y-4" noValidate>
          <div>
            <label htmlFor={freezeModeId} className="block text-xs font-medium text-ink-muted">
              {td.actions.freezeModal.modeLabel}
            </label>
            <select
              id={freezeModeId}
              name="mode"
              value={freezeMode}
              onChange={(e) => setFreezeMode(e.target.value === 'unfreeze' ? 'unfreeze' : 'freeze')}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              <option value="freeze">{td.actions.freezeModal.modeOptions.freeze}</option>
              <option value="unfreeze">{td.actions.freezeModal.modeOptions.unfreeze}</option>
            </select>
          </div>

          <div>
            <label htmlFor={freezeReasonId} className="block text-xs font-medium text-ink-muted">
              {td.actions.freezeModal.reasonLabel}
            </label>
            <textarea
              ref={freezeReasonRef}
              id={freezeReasonId}
              name="reason"
              rows={3}
              required
              aria-invalid={freezeReasonError ? 'true' : 'false'}
              aria-describedby={freezeReasonError ? freezeReasonErrorId : undefined}
              value={freezeReason}
              onChange={(e) => {
                setFreezeReason(e.target.value)
                if (freezeReasonError && e.target.value.trim() !== '') setFreezeReasonError(false)
              }}
              placeholder={td.actions.freezeModal.reasonPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {freezeReasonError ? (
              <p id={freezeReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {td.actions.freezeModal.reasonError}
              </p>
            ) : null}
          </div>

          {freezeNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {freezeNotice}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside destructive confirmation modals
              autoFocus
              onClick={() => setFreezeModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-white hover:opacity-95"
            >
              {td.actions.freezeModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>

      <OpsModalDialog
        open={ledgerModalOpen}
        onClose={() => setLedgerModalOpen(false)}
        modalId="ledger-adjust"
        title={td.actions.ledgerModal.title}
        subtitle={td.actions.ledgerModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleLedgerSubmit} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={ledgerTypeId} className="block text-xs font-medium text-ink-muted">
                {td.actions.ledgerModal.typeLabel}
              </label>
              <select
                id={ledgerTypeId}
                name="adjustType"
                value={ledgerType}
                onChange={(e) => setLedgerType(e.target.value === 'reversal' ? 'reversal' : 'credit')}
                className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="credit">{td.actions.ledgerModal.typeOptions.credit}</option>
                <option value="reversal">{td.actions.ledgerModal.typeOptions.reversal}</option>
              </select>
            </div>

            <div>
              <label htmlFor={ledgerCurrencyId} className="block text-xs font-medium text-ink-muted">
                {td.actions.ledgerModal.currencyLabel}
              </label>
              <select
                id={ledgerCurrencyId}
                name="currency"
                value={ledgerCurrency}
                onChange={(e) => setLedgerCurrency(e.target.value === 'MYR' ? 'MYR' : 'USD')}
                className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="USD">USD</option>
                <option value="MYR">MYR</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor={ledgerAmountId} className="block text-xs font-medium text-ink-muted">
              {td.actions.ledgerModal.amountLabel}
            </label>
            <input
              ref={ledgerAmountRef}
              id={ledgerAmountId}
              name="amount"
              type="number"
              min="0.01"
              step="0.01"
              required
              aria-invalid={ledgerAmountError ? 'true' : 'false'}
              aria-describedby={ledgerAmountError ? ledgerAmountErrorId : undefined}
              value={ledgerAmount}
              onChange={(e) => {
                setLedgerAmount(e.target.value)
                if (ledgerAmountError && Number(e.target.value) > 0) setLedgerAmountError(false)
              }}
              placeholder={td.actions.ledgerModal.amountPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {ledgerAmountError ? (
              <p id={ledgerAmountErrorId} role="alert" className="mt-1 text-xs text-danger">
                {td.actions.ledgerModal.amountError}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor={ledgerReasonId} className="block text-xs font-medium text-ink-muted">
              {td.actions.ledgerModal.reasonLabel}
            </label>
            <textarea
              ref={ledgerReasonRef}
              id={ledgerReasonId}
              name="reason"
              rows={3}
              required
              aria-invalid={ledgerReasonError ? 'true' : 'false'}
              aria-describedby={ledgerReasonError ? ledgerReasonErrorId : undefined}
              value={ledgerReason}
              onChange={(e) => {
                setLedgerReason(e.target.value)
                if (ledgerReasonError && e.target.value.trim() !== '') setLedgerReasonError(false)
              }}
              placeholder={td.actions.ledgerModal.reasonPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {ledgerReasonError ? (
              <p id={ledgerReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {td.actions.ledgerModal.reasonError}
              </p>
            ) : null}
          </div>

          {ledgerNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {ledgerNotice}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside financial confirmation modals
              autoFocus
              onClick={() => setLedgerModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {td.actions.ledgerModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>
    </div>
  )
}
