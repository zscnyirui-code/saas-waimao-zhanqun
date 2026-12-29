'use client'

import Link from 'next/link'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { FixPlaceLink } from '@/components/publish-notices'
import { Button } from '@/components/ui/button'
import { rollbackWords } from '../rollback-words'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  formatUtcTimestamp,
  normalizeQaStatusKey,
  type RollbackPreflightEvaluation,
  type RollbackReasonError,
  type RollbackTokenError,
  type ScrubbedRollbackBlockedFinding,
  type SiteReleaseQaRow,
  validateRollbackConfirmationInput,
} from './release-qa-rollback-model'

export type RollbackServerErrorState =
  | { readonly code: '409' | '403' | '404' | '503' }
  | { readonly code: '422'; readonly findings: readonly ScrubbedRollbackBlockedFinding[] }

export interface RollbackConfirmDialogProps {
  readonly locale: 'zh-CN' | 'en'
  readonly selectedRelease: SiteReleaseQaRow | null
  readonly preflight: RollbackPreflightEvaluation
  readonly open: boolean
  readonly submitting: boolean
  readonly serverError: RollbackServerErrorState | null
  readonly onOpenChange: (nextOpen: boolean) => void
  readonly onExecuteRollback: (reason: string) => Promise<void>
  readonly onRefreshSnapshots: () => void
}

export function RollbackConfirmDialog({
  locale,
  selectedRelease,
  preflight,
  open,
  submitting,
  serverError,
  onOpenChange,
  onExecuteRollback,
  onRefreshSnapshots,
}: RollbackConfirmDialogProps) {
  const copy = locale === 'en' ? en : zhCN
  const rCopy = copy.rollback
  const dCopy = rCopy.dialog
  const hCopy = copy.history

  const baseId = useId()
  const dialogId = `rollback-confirm-${baseId}`
  const titleId = `${dialogId}-title`
  const descId = `${dialogId}-desc`
  const reasonId = `${dialogId}-reason`
  const reasonHintId = `${dialogId}-reason-hint`
  const reasonErrId = `${dialogId}-reason-err`
  const tokenId = `${dialogId}-token`
  const tokenHintId = `${dialogId}-token-hint`
  const tokenErrId = `${dialogId}-token-err`

  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const tokenRef = useRef<HTMLInputElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const submittingRef = useRef(submitting)
  const onOpenChangeRef = useRef(onOpenChange)

  submittingRef.current = submitting
  onOpenChangeRef.current = onOpenChange

  const [reason, setReason] = useState('')
  const [typedToken, setTypedToken] = useState('')
  const [reasonError, setReasonError] = useState<RollbackReasonError | null>(null)
  const [tokenError, setTokenError] = useState<RollbackTokenError | null>(null)
  const [validationAlert, setValidationAlert] = useState(false)

  const expectedToken = preflight.confirmToken ?? (selectedRelease ? `v${selectedRelease.version}` : 'v1')
  const versionStr = selectedRelease ? String(selectedRelease.version) : '—'

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      setReason('')
      setTypedToken('')
      setReasonError(null)
      setTokenError(null)
      setValidationAlert(false)
      if (!dialog.open) {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        dialog.showModal()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (submittingRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      onOpenChangeRef.current(false)
      const restoreTarget = triggerRef.current ?? previousFocusRef.current
      if (restoreTarget?.isConnected && document.activeElement !== restoreTarget) {
        restoreTarget.focus()
      }
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
    }
  }, [])

  const closeDialog = () => {
    if (submitting) return
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    } else {
      onOpenChange(false)
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting || !preflight.eligible) return

    const check = validateRollbackConfirmationInput({
      reason,
      typedToken,
      expectedToken,
    })

    if (!check.ok) {
      setReasonError(check.reasonError)
      setTokenError(check.tokenError)
      setValidationAlert(true)
      if (check.reasonError) {
        reasonRef.current?.focus()
      } else if (check.tokenError) {
        tokenRef.current?.focus()
      }
      return
    }

    setReasonError(null)
    setTokenError(null)
    setValidationAlert(false)
    await onExecuteRollback(check.reason)
  }

  const eligibilityMessage = preflight.eligible
    ? rCopy.eligibilityReady
    : preflight.reason === 'already_live'
      ? rCopy.ineligibleAlreadyLive
      : preflight.reason === 'not_previously_published'
        ? rCopy.ineligibleNotPublished
        : rCopy.ineligibleNoSelection

  const reasonErrorText =
    reasonError === 'required'
      ? dCopy.reasonErrorRequired
      : reasonError === 'too_short'
        ? dCopy.reasonErrorTooShort
        : reasonError === 'too_long'
          ? dCopy.reasonErrorTooLong
          : null

  const tokenErrorText =
    tokenError === 'required'
      ? dCopy.tokenErrorRequired.replace('{token}', expectedToken)
      : tokenError === 'mismatch'
        ? dCopy.tokenErrorMismatch.replace('{token}', expectedToken)
        : null

  const qaStatusKey = normalizeQaStatusKey(selectedRelease?.qaStatus)

  return (
    <section
      data-section="rollback-preflight"
      aria-labelledby="rollback-preflight-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id="rollback-preflight-heading" className="type-h2 text-ink">
          {rCopy.preflightHeading}
        </h2>
        <p className="type-caption text-ink-muted">{rCopy.preflightSubtitle}</p>
      </div>

      <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:grid-cols-2">
        <div className="space-y-1">
          <p className="type-caption text-ink-muted">{rCopy.targetLabel}</p>
          <p className="font-mono text-sm font-semibold text-ink">{selectedRelease ? `v${selectedRelease.version}` : '—'}</p>
        </div>
        <div className="space-y-1">
          <p className="type-caption text-ink-muted">{rCopy.currentLiveLabel}</p>
          <p className="font-mono text-sm font-semibold text-ink">
            {preflight.currentLiveVersion !== null ? `v${preflight.currentLiveVersion}` : copy.overview.noLiveVersion}
          </p>
        </div>
      </div>

      <div
        className={`rounded-[var(--radius-control)] border p-3.5 text-sm ${
          preflight.eligible ? 'border-ok/30 bg-ok-soft text-ink' : 'border-line bg-surface-muted text-ink-muted'
        }`}
      >
        <p>{eligibilityMessage}</p>
        {preflight.eligible && preflight.hasTargetWarnings ? <p className="mt-1.5 text-xs text-warn">{rCopy.warningCarryNotice}</p> : null}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button
          ref={triggerRef}
          type="button"
          variant={preflight.eligible ? 'danger' : 'outline'}
          data-action="open-rollback-dialog"
          disabled={!preflight.eligible}
          onClick={() => {
            if (preflight.eligible) onOpenChange(true)
          }}
          className="min-h-11"
        >
          {preflight.eligible && selectedRelease ? rCopy.openDialogBtn.replace('{version}', String(selectedRelease.version)) : rCopy.openDialogDisabledBtn}
        </Button>
      </div>

      {/* 原生模态 <dialog>：遵循 MWG dialog Rule 1，不添加冗余 role="dialog" 或 aria-modal */}
      <dialog
        id={dialogId}
        ref={dialogRef}
        data-rollback-dialog=""
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="m-auto w-[min(34rem,calc(100vw-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] max-sm:mb-0 max-sm:mt-auto max-sm:w-full max-sm:rounded-b-none open:flex open:flex-col motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
      >
        <div className="flex max-h-[88dvh] min-w-0 flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id={titleId} className="type-h2 text-ink">
                {dCopy.title.replace('{version}', versionStr)}
              </h2>
              <p id={descId} className="type-caption text-ink-muted">
                {dCopy.description.replace('{version}', versionStr)}
              </p>
            </div>
            <button
              type="button"
              data-action="close-rollback-dialog"
              disabled={submitting}
              aria-label={dCopy.closeLabel}
              onClick={closeDialog}
              className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <form method="post" aria-labelledby={titleId} noValidate onSubmit={handleSubmit} className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {/* 目标版本摘要 */}
              <div data-rollback-summary="" className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <p className="text-xs font-semibold text-ink">{dCopy.summaryHeading}</p>
                <dl className="divide-y divide-line text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 py-1.5 first:pt-0">
                    <dt className="text-xs text-ink-muted">{dCopy.summarySourceVersion}</dt>
                    <dd className="font-mono font-semibold text-ink">v{versionStr}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
                    <dt className="text-xs text-ink-muted">{dCopy.summaryCurrentLive}</dt>
                    <dd className="font-mono font-medium text-ink">
                      {preflight.currentLiveVersion !== null ? `v${preflight.currentLiveVersion}` : copy.overview.noLiveVersion}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
                    <dt className="text-xs text-ink-muted">{dCopy.summarySourceQa}</dt>
                    <dd className="font-medium text-ink">{hCopy.qaStatuses[qaStatusKey]}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 py-1.5 last:pb-0">
                    <dt className="text-xs text-ink-muted">{dCopy.summaryPublishedAt}</dt>
                    <dd className="font-mono text-xs text-ink">{formatUtcTimestamp(selectedRelease?.publishedAt ?? selectedRelease?.createdAt)}</dd>
                  </div>
                </dl>
              </div>

              {/* 影响告知 */}
              <div
                data-rollback-impact=""
                className="space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 p-3.5 text-xs leading-relaxed text-ink"
              >
                <p className="font-semibold text-warn">{dCopy.impactHeading}</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>{rollbackWords(locale, selectedRelease?.recordsSite !== false).scope}</li>
                  <li>{dCopy.impactRecompile}</li>
                  <li>{dCopy.impactQaGate}</li>
                  <li>{dCopy.impactDraftSafe}</li>
                </ul>
              </div>

              {/* 校验未通过汇总提醒 */}
              {validationAlert ? (
                <div
                  role="alert"
                  data-rollback-validation-alert=""
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
                >
                  {dCopy.validationAlert}
                </div>
              ) : null}

              {/* 必填回滚原因 */}
              <div className="space-y-1.5">
                <label htmlFor={reasonId} className="block text-sm font-medium text-ink">
                  {dCopy.reasonLabel}
                </label>
                <p id={reasonHintId} className="text-xs text-ink-muted">
                  {dCopy.reasonHint}
                </p>
                <textarea
                  ref={reasonRef}
                  id={reasonId}
                  name="rollbackReason"
                  data-field="rollback-reason"
                  rows={3}
                  required
                  maxLength={280}
                  disabled={submitting}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value)
                    if (reasonError) setReasonError(null)
                    if (validationAlert) setValidationAlert(false)
                  }}
                  onBlur={() => {
                    if (reason.length > 0) {
                      const check = validateRollbackConfirmationInput({ reason, typedToken: expectedToken, expectedToken })
                      if (!check.ok && check.reasonError) setReasonError(check.reasonError)
                    }
                  }}
                  placeholder={dCopy.reasonPlaceholder}
                  aria-invalid={reasonError ? 'true' : 'false'}
                  aria-describedby={reasonError ? `${reasonHintId} ${reasonErrId}` : reasonHintId}
                  className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle aria-invalid:border-danger"
                />
                {reasonErrorText ? (
                  <p id={reasonErrId} className="text-xs text-danger">
                    {reasonErrorText}
                  </p>
                ) : null}
              </div>

              {/* 必填版本号确认词 */}
              <div className="space-y-1.5">
                <label htmlFor={tokenId} className="block text-sm font-medium text-ink">
                  {dCopy.tokenLabel.replace('{token}', expectedToken)}
                </label>
                <p id={tokenHintId} className="text-xs text-ink-muted">
                  {dCopy.tokenHint.replace('{token}', expectedToken)}
                </p>
                <input
                  ref={tokenRef}
                  id={tokenId}
                  name="confirmVersion"
                  data-field="rollback-confirm-token"
                  type="text"
                  required
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={submitting}
                  value={typedToken}
                  onChange={(e) => {
                    setTypedToken(e.target.value)
                    if (tokenError) setTokenError(null)
                    if (validationAlert) setValidationAlert(false)
                  }}
                  onBlur={() => {
                    if (typedToken.length > 0 && typedToken.trim() !== expectedToken) {
                      setTokenError('mismatch')
                    }
                  }}
                  placeholder={dCopy.tokenPlaceholder.replace('{token}', expectedToken)}
                  aria-invalid={tokenError ? 'true' : 'false'}
                  aria-describedby={tokenError ? `${tokenHintId} ${tokenErrId}` : tokenHintId}
                  className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle aria-invalid:border-danger"
                />
                {tokenErrorText ? (
                  <p id={tokenErrId} className="text-xs text-danger">
                    {tokenErrorText}
                  </p>
                ) : null}
              </div>

              {/* 服务端冲突与错误反馈（409 / 403 / 404 / 503 / 422） */}
              {serverError ? (
                <div
                  role="alert"
                  data-rollback-error={serverError.code}
                  className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
                >
                  {serverError.code === '409' ? (
                    <>
                      <p className="[overflow-wrap:anywhere]">{dCopy.error409}</p>
                      <Button type="button" variant="outline" data-action="refresh-after-conflict" onClick={onRefreshSnapshots} className="min-h-11">
                        {dCopy.refreshAfterConflict}
                      </Button>
                    </>
                  ) : serverError.code === '403' ? (
                    <p className="[overflow-wrap:anywhere]">{dCopy.error403}</p>
                  ) : serverError.code === '404' ? (
                    <p className="[overflow-wrap:anywhere]">{dCopy.error404}</p>
                  ) : serverError.code === '422' ? (
                    <div className="space-y-2.5">
                      <p className="font-semibold text-danger">{dCopy.error422Title}</p>
                      <p className="text-xs text-ink">{dCopy.error422Body}</p>
                      {serverError.findings.length > 0 ? (
                        <ul className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/25 bg-surface p-3 text-xs text-ink">
                          {serverError.findings.map((finding: ScrubbedRollbackBlockedFinding) => (
                            <li key={finding.slotKey} className="[overflow-wrap:anywhere]">
                              {/* a certification finding is said in words: the code would mean nothing to a merchant */}
                              {finding.code.includes('certification') || finding.code === 'rollback_changed_fact' ? null : (
                                <code className="mr-1.5 font-mono font-semibold text-danger">{finding.code}</code>
                              )}
                              <span>{finding.scrubbedMessage}</span>
                              {finding.code.includes('certification') ? <FixPlaceLink href={finding.fixHref} locale={locale} /> : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      <Button asChild variant="outline" className="min-h-11">
                        <Link href="/facts" className="min-h-11">
                          {dCopy.error422FixLink}
                        </Link>
                      </Button>
                    </div>
                  ) : (
                    <p className="[overflow-wrap:anywhere]">{dCopy.error503}</p>
                  )}
                </div>
              ) : null}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
              <Button type="button" variant="outline" data-action="cancel-rollback" disabled={submitting} onClick={closeDialog} className="min-h-11">
                {dCopy.cancelBtn}
              </Button>
              <Button
                type="submit"
                variant="danger"
                data-action="confirm-rollback"
                disabled={submitting}
                aria-busy={submitting ? 'true' : undefined}
                className="min-h-11"
              >
                {submitting ? dCopy.confirmingBtn : dCopy.confirmBtn.replace('{version}', versionStr)}
              </Button>
            </div>
          </form>
        </div>
      </dialog>
    </section>
  )
}
