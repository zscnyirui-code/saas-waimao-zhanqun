'use client'

import { type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject, useCallback, useEffect, useId, useRef } from 'react'
import { useDropzone } from 'react-dropzone'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type zhMessages from './messages.zh-CN.json'
import { SUPPORTED_WALLET_CURRENCIES, type TransferSlipFieldKey, type TransferSlipFileCandidate, type WalletCurrency } from './transfer-slip-model'

export type TransferSlipCopy = typeof zhMessages

export interface TransferSlipDrawerDialogProps {
  readonly open: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly copy: TransferSlipCopy['dialog']
  readonly returnFocusRef?: RefObject<HTMLButtonElement | null>
  readonly amountMajor: string
  readonly currency: WalletCurrency
  /** worded for the chosen currency */
  readonly belowMinimumText: string
  /** replaces the plain currency field while there is no wallet */
  readonly currencyChoice?: ReactNode
  readonly submitBlocked?: boolean
  readonly payerAccountName: string
  readonly slipReferenceNo: string
  readonly voucherFile: TransferSlipFileCandidate | null
  readonly voucherCode: string
  readonly touchedFields: Partial<Record<TransferSlipFieldKey, boolean>>
  readonly validationAttempted: boolean
  readonly fieldErrors: Partial<Record<TransferSlipFieldKey, string>>
  readonly submitErrorCode: string | null
  readonly isSubmitting: boolean
  readonly onAmountChange: (value: string) => void
  readonly onCurrencyChange: (currency: WalletCurrency) => void
  readonly onPayerAccountChange: (value: string) => void
  readonly onSlipReferenceChange: (value: string) => void
  readonly onVoucherFileChange: (file: TransferSlipFileCandidate | null) => void
  readonly onVoucherCodeChange: (value: string) => void
  readonly onFieldBlur: (field: TransferSlipFieldKey) => void
  readonly onClose: () => void
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void
}

function resolveErrorMessage(errorsCopy: TransferSlipCopy['dialog']['errors'], code: string | undefined | null): string | null {
  if (!code) return null
  if (Object.hasOwn(errorsCopy, code)) {
    return errorsCopy[code as keyof TransferSlipCopy['dialog']['errors']]
  }
  return errorsCopy.SUBMIT_SERVER_ERROR
}

/**
 * 原生 <dialog> 对公转账凭证提交抽屉（MWG: dialog / forms / accessible-error-announcement）：
 * - 使用原生 showModal() 打开，仅设置 aria-labelledby 与 aria-describedby，零冗余角色或模态属性；
 * - 桌面 1440 右侧停靠模态抽屉，手机 390 全屏零横向溢出；
 * - 关闭后自动将键盘焦点精确归还给触发按钮，异步提交飞行中锁定防误关与防重连点。
 */
export function TransferSlipDrawerDialog({
  open,
  viewportMode = 'auto',
  copy,
  returnFocusRef,
  amountMajor,
  currency,
  belowMinimumText,
  currencyChoice = null,
  submitBlocked = false,
  payerAccountName,
  slipReferenceNo,
  voucherFile,
  voucherCode,
  touchedFields,
  validationAttempted,
  fieldErrors,
  submitErrorCode,
  isSubmitting,
  onAmountChange,
  onCurrencyChange,
  onPayerAccountChange,
  onSlipReferenceChange,
  onVoucherFileChange,
  onVoucherCodeChange,
  onFieldBlur,
  onClose,
  onSubmit,
}: TransferSlipDrawerDialogProps) {
  const uid = useId()
  const titleId = `transfer-slip-title-${uid}`
  const descId = `transfer-slip-desc-${uid}`
  const amountId = `transfer-slip-amount-${uid}`
  const amountHintId = `transfer-slip-amount-hint-${uid}`
  const amountErrId = `transfer-slip-amount-err-${uid}`
  const currencyId = `transfer-slip-currency-${uid}`
  const payerId = `transfer-slip-payer-${uid}`
  const payerHintId = `transfer-slip-payer-hint-${uid}`
  const payerErrId = `transfer-slip-payer-err-${uid}`
  const slipRefId = `transfer-slip-ref-${uid}`
  const slipRefHintId = `transfer-slip-ref-hint-${uid}`
  const slipRefErrId = `transfer-slip-ref-err-${uid}`
  const fileId = `transfer-slip-file-${uid}`
  const fileHintId = `transfer-slip-file-hint-${uid}`
  const fileErrId = `transfer-slip-file-err-${uid}`
  const voucherCodeId = `transfer-slip-vcode-${uid}`
  const voucherCodeHintId = `transfer-slip-vcode-hint-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const amountInputRef = useRef<HTMLInputElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const openPropRef = useRef(open)
  const isSubmittingRef = useRef(isSubmitting)
  const onCloseRef = useRef(onClose)

  openPropRef.current = open
  isSubmittingRef.current = isSubmitting
  onCloseRef.current = onClose

  const restoreTriggerFocus = useCallback(() => {
    const target = returnFocusRef?.current ?? previousFocusRef.current
    if (!target?.isConnected || target.hidden) return
    if (target instanceof HTMLButtonElement && target.disabled) return
    if (document.activeElement !== target) {
      target.focus()
    }
  }, [returnFocusRef])

  const requestCloseDialog = useCallback(() => {
    if (isSubmittingRef.current) return
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    } else if (openPropRef.current) {
      onCloseRef.current()
    }
    restoreTriggerFocus()
  }, [restoreTriggerFocus])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', isSubmitting ? 'none' : 'any')
  }, [isSubmitting])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      if (!dialog.contains(document.activeElement)) {
        amountInputRef.current?.focus()
      }
    } else if (dialog.open) {
      dialog.close()
      restoreTriggerFocus()
    }
  }, [open, restoreTriggerFocus])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (isSubmittingRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      dialog.returnValue = ''
      if (openPropRef.current) {
        onCloseRef.current()
      }
      restoreTriggerFocus()
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !isSubmittingRef.current && isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !isSubmittingRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [restoreTriggerFocus])

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      if (isSubmittingRef.current) {
        event.preventDefault()
        return
      }
      event.preventDefault()
      requestCloseDialog()
    }
  }

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.currentTarget.files?.[0]
    if (!selected) {
      onVoucherFileChange(null)
      return
    }
    onVoucherFileChange({
      name: selected.name,
      size: selected.size,
      type: selected.type,
      rawFile: selected,
    })
  }

  const {
    getRootProps,
    isDragActive: dropzoneDragActive,
    isDragReject: dropzoneDragReject,
  } = useDropzone({
    noClick: true,
    noKeyboard: true,
    multiple: false,
    disabled: isSubmitting,
    accept: {
      'application/pdf': ['.pdf'],
      'image/png': ['.png'],
      'image/jpeg': ['.jpg', '.jpeg'],
    },
    onDrop: (accepted, rejected) => {
      const candidate = accepted[0] ?? rejected[0]?.file ?? null
      if (!candidate) return
      onVoucherFileChange({
        name: candidate.name,
        size: candidate.size,
        type: candidate.type,
        rawFile: candidate,
      })
      onFieldBlur('voucherFile')
    },
  })

  const showAmountError = (validationAttempted || Boolean(touchedFields.amountMajor)) && Boolean(fieldErrors.amountMajor)
  const showPayerError = (validationAttempted || Boolean(touchedFields.payerAccountName)) && Boolean(fieldErrors.payerAccountName)
  const showSlipRefError = (validationAttempted || Boolean(touchedFields.slipReferenceNo)) && Boolean(fieldErrors.slipReferenceNo)
  const showFileError = (validationAttempted || Boolean(touchedFields.voucherFile)) && Boolean(fieldErrors.voucherFile)

  const amountErrorText = !showAmountError
    ? null
    : fieldErrors.amountMajor === 'AMOUNT_BELOW_MINIMUM'
      ? belowMinimumText
      : resolveErrorMessage(copy.errors, fieldErrors.amountMajor)
  const payerErrorText = showPayerError ? resolveErrorMessage(copy.errors, fieldErrors.payerAccountName) : null
  const slipRefErrorText = showSlipRefError ? resolveErrorMessage(copy.errors, fieldErrors.slipReferenceNo) : null
  const fileErrorText = showFileError ? resolveErrorMessage(copy.errors, fieldErrors.voucherFile) : null
  const submitErrorText = resolveErrorMessage(copy.errors, submitErrorCode)

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  return (
    <dialog
      ref={dialogRef}
      data-dialog="transfer-slip-drawer"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onKeyDown={handleDialogKeyDown}
      className={cn(
        'max-w-none overflow-x-hidden border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-0 m-0 h-dvh max-h-dvh w-full rounded-none border-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          : isForcedDesktop
            ? 'my-0 ml-auto mr-0 h-dvh max-h-dvh w-[min(30rem,100%)] rounded-l-[var(--radius-card)] rounded-r-none border-r-0'
            : 'my-0 ml-auto mr-0 h-dvh max-h-dvh w-[min(30rem,100%)] rounded-l-[var(--radius-card)] rounded-r-none border-r-0 max-sm:fixed max-sm:inset-0 max-sm:m-0 max-sm:w-full max-sm:rounded-none max-sm:border-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
      )}
    >
      {open ? (
        <div ref={panelRef} className="flex h-full min-h-0 w-full min-w-0 flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div className="min-w-0 space-y-1">
              <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
                {copy.title}
              </h2>
              <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
                {copy.description}
              </p>
            </div>
            <button
              type="button"
              data-action="close-transfer-slip"
              disabled={isSubmitting}
              aria-label={copy.closeAriaLabel}
              onClick={requestCloseDialog}
              className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <form data-form="transfer-slip" noValidate onSubmit={onSubmit} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="min-w-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-5 py-4">
              {submitErrorText ? (
                <div
                  role="alert"
                  data-submit-error={submitErrorCode ?? 'ERROR'}
                  className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-3"
                >
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                    <Icon name="alertTriangle" size={16} />
                  </span>
                  <p className="min-w-0 flex-1 type-body-strong text-danger [overflow-wrap:anywhere]">{submitErrorText}</p>
                </div>
              ) : null}

              <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="min-w-0 space-y-1.5 sm:col-span-2">
                  <label htmlFor={amountId} className="block type-body-strong text-ink">
                    {copy.fields.amountMajor.label}
                  </label>
                  <input
                    id={amountId}
                    ref={amountInputRef}
                    name="amountMajor"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={amountMajor}
                    disabled={isSubmitting}
                    aria-invalid={amountErrorText ? 'true' : undefined}
                    aria-describedby={amountErrorText ? `${amountHintId} ${amountErrId}` : amountHintId}
                    onChange={(e) => onAmountChange(e.currentTarget.value)}
                    onBlur={() => onFieldBlur('amountMajor')}
                    className={cn(
                      'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3 py-2 type-body text-ink tabular-nums disabled:opacity-55',
                      amountErrorText ? 'border-danger' : 'border-line',
                    )}
                  />
                  <p id={amountHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.fields.amountMajor.hint}
                  </p>
                  {amountErrorText ? (
                    <p id={amountErrId} className="type-caption text-danger [overflow-wrap:anywhere]">
                      {amountErrorText}
                    </p>
                  ) : null}
                </div>

                {currencyChoice ?? (
                  <div className="min-w-0 space-y-1.5">
                    <label htmlFor={currencyId} className="block type-body-strong text-ink">
                      {copy.fields.currency.label}
                    </label>
                    <select
                      id={currencyId}
                      name="currency"
                      value={currency}
                      disabled={isSubmitting}
                      onChange={(e) => onCurrencyChange(e.currentTarget.value as WalletCurrency)}
                      className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-body text-ink disabled:opacity-55"
                    >
                      {SUPPORTED_WALLET_CURRENCIES.map((cur) => (
                        <option key={cur} value={cur}>
                          {copy.fields.currency.options[cur]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={payerId} className="block type-body-strong text-ink">
                  {copy.fields.payerAccountName.label}
                </label>
                <input
                  id={payerId}
                  name="payerAccountName"
                  type="text"
                  autoComplete="organization"
                  value={payerAccountName}
                  disabled={isSubmitting}
                  aria-invalid={payerErrorText ? 'true' : undefined}
                  aria-describedby={payerErrorText ? `${payerHintId} ${payerErrId}` : payerHintId}
                  onChange={(e) => onPayerAccountChange(e.currentTarget.value)}
                  onBlur={() => onFieldBlur('payerAccountName')}
                  className={cn(
                    'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3 py-2 type-body text-ink disabled:opacity-55',
                    payerErrorText ? 'border-danger' : 'border-line',
                  )}
                />
                <p id={payerHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.fields.payerAccountName.hint}
                </p>
                {payerErrorText ? (
                  <p id={payerErrId} className="type-caption text-danger [overflow-wrap:anywhere]">
                    {payerErrorText}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={slipRefId} className="block type-body-strong text-ink">
                  {copy.fields.slipReferenceNo.label}
                </label>
                <input
                  id={slipRefId}
                  name="slipReferenceNo"
                  type="text"
                  autoComplete="off"
                  value={slipReferenceNo}
                  disabled={isSubmitting}
                  aria-invalid={slipRefErrorText ? 'true' : undefined}
                  aria-describedby={slipRefErrorText ? `${slipRefHintId} ${slipRefErrId}` : slipRefHintId}
                  onChange={(e) => onSlipReferenceChange(e.currentTarget.value)}
                  onBlur={() => onFieldBlur('slipReferenceNo')}
                  className={cn(
                    'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3 py-2 type-body text-ink disabled:opacity-55',
                    slipRefErrorText ? 'border-danger' : 'border-line',
                  )}
                />
                <p id={slipRefHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.fields.slipReferenceNo.hint}
                </p>
                {slipRefErrorText ? (
                  <p id={slipRefErrId} className="type-caption text-danger [overflow-wrap:anywhere]">
                    {slipRefErrorText}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={fileId} className="block type-body-strong text-ink">
                  {copy.fields.voucherFile.label}
                </label>
                <div
                  {...getRootProps()}
                  data-dropzone="transfer-slip"
                  data-dropzone-active={dropzoneDragActive ? 'true' : undefined}
                  className={cn(
                    'rounded-[var(--radius-control)] border border-dashed p-2 transition-colors motion-reduce:transition-none',
                    dropzoneDragReject || fileErrorText
                      ? 'border-danger bg-danger-soft'
                      : dropzoneDragActive
                        ? 'border-brand bg-surface-hover'
                        : 'border-line bg-canvas',
                  )}
                >
                  <input
                    id={fileId}
                    name="voucherFile"
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                    disabled={isSubmitting}
                    aria-invalid={fileErrorText ? 'true' : undefined}
                    aria-describedby={fileErrorText ? `${fileHintId} ${fileErrId}` : fileHintId}
                    onChange={handleFileInputChange}
                    onBlur={() => onFieldBlur('voucherFile')}
                    className={cn(
                      'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3 py-2 type-caption text-ink file:mr-3 file:rounded-[var(--radius-control)] file:border-0 file:bg-surface-muted file:px-3 file:py-1.5 file:text-ink disabled:opacity-55',
                      fileErrorText ? 'border-danger' : 'border-line',
                    )}
                  />
                </div>
                <p id={fileHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.fields.voucherFile.hint}
                </p>
                {voucherFile ? (
                  <p className="type-caption text-ink [overflow-wrap:anywhere]">
                    {copy.fields.voucherFile.selectedPrefix}
                    <span className="font-medium">{voucherFile.name}</span>
                  </p>
                ) : null}
                {fileErrorText ? (
                  <p id={fileErrId} className="type-caption text-danger [overflow-wrap:anywhere]">
                    {fileErrorText}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={voucherCodeId} className="block type-body-strong text-ink">
                  {copy.fields.voucherCode.label}
                </label>
                <input
                  id={voucherCodeId}
                  name="voucherCode"
                  type="text"
                  autoComplete="off"
                  value={voucherCode}
                  disabled={isSubmitting}
                  aria-describedby={voucherCodeHintId}
                  onChange={(e) => onVoucherCodeChange(e.currentTarget.value)}
                  className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-body text-ink disabled:opacity-55"
                />
                <p id={voucherCodeHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.fields.voucherCode.hint}
                </p>
              </div>
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
              <Button
                type="button"
                variant="outline"
                data-action="cancel-transfer-slip"
                disabled={isSubmitting}
                onClick={requestCloseDialog}
                className="ui-press-outline min-h-11"
              >
                {copy.actions.cancel}
              </Button>
              <Button
                type="submit"
                data-action="submit-transfer-slip"
                disabled={isSubmitting || submitBlocked}
                aria-busy={isSubmitting || undefined}
                className="ui-press-primary min-h-11"
              >
                {isSubmitting ? copy.actions.submitting : copy.actions.submit}
              </Button>
            </div>
          </form>
        </div>
      ) : null}
    </dialog>
  )
}
