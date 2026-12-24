'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  CRM_DIRECTORY_ENDPOINTS,
  isValidSixDigitCode,
  type NormalizedDirectoryContact,
  type NormalizedPrivacyReceipt,
  normalizePrivacyReceiptPayload,
  type PrivacyActionKind,
  type PrivacyFlowStep,
} from './contacts-directory-model'
import type zhMessages from './messages.zh-CN.json'

export type PrivacyDialogCopy = typeof zhMessages.privacyDialog

export interface ContactPrivacyDialogProps {
  readonly open: boolean
  readonly activeTenantId: string
  readonly action: PrivacyActionKind
  readonly contact: NormalizedDirectoryContact | null
  readonly copy: PrivacyDialogCopy
  readonly onClose: () => void
  readonly onSuccess: (receipt: NormalizedPrivacyReceipt) => void
  readonly onForbidden?: () => void
}

export function ContactPrivacyDialog({ open, activeTenantId, action, contact, copy, onClose, onSuccess, onForbidden }: ContactPrivacyDialogProps) {
  const baseId = useId()
  const titleId = `crm-privacy-title-${baseId}`
  const descId = `crm-privacy-desc-${baseId}`
  const codeInputId = `crm-privacy-code-${baseId}`
  const codeHintId = `crm-privacy-hint-${baseId}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const [step, setStep] = useState<PrivacyFlowStep>('confirm')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<NormalizedPrivacyReceipt | null>(null)

  const busy = step === 'processing'
  const shouldOpen = open && contact !== null
  const dialogSessionKey = shouldOpen ? `${contact.id}:${action}` : ''

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'any')
  }, [busy])

  useEffect(() => {
    if (!dialogSessionKey) return
    setStep('confirm')
    setCode('')
    setError(null)
    setReceipt(null)
  }, [dialogSessionKey])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (shouldOpen) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [shouldOpen])

  const handleClose = () => {
    if (busy) return
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    }
    onClose()
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!contact || busy) return

    if (!isValidSixDigitCode(code)) {
      setError(copy.codeInvalidError)
      return
    }

    setError(null)
    setStep('processing')

    try {
      const response = await fetch(CRM_DIRECTORY_ENDPOINTS.privacyRequest(contact.id), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-tenant-id': activeTenantId,
          'x-step-up-code': code,
        },
        body: JSON.stringify({
          action,
          verificationCode: code,
        }),
      })

      if (response.status === 403) {
        setStep('step_up')
        onForbidden?.()
        onClose()
        return
      }

      if (!response.ok) {
        const failed = (await response.json().catch(() => null)) as { code?: unknown } | null
        setStep('step_up')
        setError(
          failed?.code === 'two_factor_required'
            ? copy.twoFactorRequiredError
            : response.status === 429
              ? copy.lockedError
              : response.status === 401
                ? copy.wrongCodeError
                : copy.requestFailedError,
        )
        return
      }

      let payload: unknown = {}
      try {
        payload = await response.json()
      } catch {
        payload = {}
      }

      const normalizedReceipt = normalizePrivacyReceiptPayload(payload, action, contact)
      setReceipt(normalizedReceipt)
      setStep('receipt')
      onSuccess(normalizedReceipt)
    } catch {
      setStep('step_up')
      setError(copy.requestFailedError)
    }
  }

  const dialogTitle = action === 'erase' ? copy.eraseTitle : copy.exportTitle
  const dialogDesc = action === 'erase' ? copy.eraseDescription : copy.exportDescription
  const codeValid = isValidSixDigitCode(code)

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="contact-privacy"
      data-privacy-action={action}
      data-privacy-step={step}
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) handleClose()
      }}
      className="m-auto w-full max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:bg-scrim open:flex open:flex-col max-sm:mb-0 max-sm:mt-auto max-sm:rounded-b-none motion-reduce:animate-none"
    >
      <div className="flex max-h-[85dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {dialogTitle}
            </h2>
            <p id={descId} className="text-sm text-ink-muted [overflow-wrap:anywhere]">
              {dialogDesc}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={copy.closeLabel}
            onClick={handleClose}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        {step === 'confirm' && contact ? (
          <div className="min-w-0 space-y-4 px-5 py-4">
            <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <p className="text-xs font-medium text-ink-muted">{copy.confirmHeading}</p>
              <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{contact.company}</p>
              <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                {contact.contactName} · {contact.email} · <span className="font-mono">{contact.shortRef}</span>
              </p>
            </div>
            <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{action === 'erase' ? copy.confirmEraseScope : copy.confirmExportScope}</p>
            <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={handleClose} className="ui-press-outline min-h-11">
                {copy.cancel}
              </Button>
              <Button
                type="button"
                variant={action === 'erase' ? 'danger' : 'default'}
                data-privacy-next="step-up"
                onClick={() => {
                  setError(null)
                  setStep('step_up')
                }}
                className="min-h-11"
              >
                {copy.continueToStepUp}
              </Button>
            </div>
          </div>
        ) : null}

        {(step === 'step_up' || step === 'processing') && contact ? (
          <form onSubmit={handleSubmit} noValidate className="min-w-0 space-y-4 px-5 py-4">
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
              <span className="font-semibold text-ink">{contact.company}</span> · <span className="font-mono">{contact.shortRef}</span>
            </div>

            {error ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger">
                {error}
              </p>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={codeInputId} className="block text-sm font-medium text-ink">
                {copy.codeLabel}
              </label>
              <input
                id={codeInputId}
                name="verificationCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                disabled={busy}
                placeholder={copy.codePlaceholder}
                value={code}
                aria-invalid={error ? 'true' : undefined}
                aria-describedby={codeHintId}
                onChange={(e) => {
                  setCode(e.target.value)
                  if (error) setError(null)
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono text-sm tracking-widest text-ink"
              />
              <p id={codeHintId} className="text-xs text-ink-muted">
                {copy.codeHint}
              </p>
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setError(null)
                  setStep('confirm')
                }}
                className="ui-press-outline min-h-11"
              >
                {copy.backToConfirm}
              </Button>
              <Button
                type="submit"
                variant={action === 'erase' ? 'danger' : 'default'}
                data-privacy-submit="true"
                disabled={busy || !codeValid}
                aria-busy={busy ? 'true' : undefined}
                className="min-h-11"
              >
                {busy ? copy.processingLabel : action === 'erase' ? copy.submitErase : copy.submitExport}
              </Button>
            </div>
          </form>
        ) : null}

        {step === 'receipt' && receipt ? (
          <div className="min-w-0 space-y-4 px-5 py-4">
            <div className="space-y-2.5 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
              <p className="text-sm font-semibold text-ok">{copy.receiptHeading}</p>
              <p className="text-xs text-ink">{copy.receiptNote}</p>
              <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-ink-muted">{copy.receiptIdLabel}</dt>
                  <dd className="font-mono font-semibold text-ink">{receipt.receiptShortRef}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receiptActionLabel}</dt>
                  <dd className="font-medium text-ink">{receipt.action === 'erase' ? copy.receiptActionErase : copy.receiptActionExport}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receiptStatusLabel}</dt>
                  <dd className="font-mono text-ink">{receipt.status}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receiptTimeLabel}</dt>
                  <dd className="font-mono text-ink">{receipt.requestedAtIso}</dd>
                </div>
                {receipt.byteLength !== null ? (
                  <div>
                    <dt className="text-ink-muted">{copy.receiptBytesLabel}</dt>
                    <dd className="font-mono text-ink">{receipt.byteLength} B</dd>
                  </div>
                ) : null}
              </dl>
            </div>

            <div className="flex justify-end border-t border-line pt-4">
              <Button type="button" onClick={handleClose} className="ui-press-primary min-h-11">
                {copy.done}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </dialog>
  )
}
