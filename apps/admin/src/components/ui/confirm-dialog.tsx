'use client'

import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react'
import { Button } from './button'
import enCopy from './confirm-dialog-messages.en.json'
import zhCopy from './confirm-dialog-messages.zh-CN.json'
import { Dialog } from './dialog'

export interface ConfirmSummaryItem {
  label: string
  value: string
}

export interface ConfirmDialogProps {
  role?: 'alertdialog'
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  tone?: 'default' | 'danger'
  summaryItems?: readonly ConfirmSummaryItem[]
  consequences?: readonly string[]
  confirmPhrase?: string
  confirmLabel?: string
  cancelLabel?: string
  confirmingLabel?: string
  confirmDisabled?: boolean
  unavailableNotice?: string
  locale?: string
  returnFocusRef?: RefObject<HTMLElement | null>
  onConfirm: () => void | Promise<void>
  onCancel?: () => void
  /** an extra field the action needs, shown above the error */
  children?: ReactNode
}

/** 精确校验高危确认词（大小写与首尾空白均严格一致）；未配置确认词时直接放行。 */
export function isConfirmPhraseMatched(input: string, requiredPhrase?: string): boolean {
  if (!requiredPhrase) return true
  return input === requiredPhrase
}

function getConfirmCopy(locale?: string) {
  return locale === 'en' ? enCopy : zhCopy
}

/**
 * 商户后台高危不可逆操作确认对话框（适配发布、回滚、删除工作区、离页确认等场景）：
 * - 未显式点击确认按钮绝不触发 `onConfirm`；
 * - 支持 `tone="default" | "danger"`、不可逆摘要键值清单与影响项、可选 `confirmPhrase` 精确输入校验；
 * - 异步执行期间自动防重入（`aria-busy` + `disabled` + 阻止 Esc 误关），异常通过 `role="alert"` 就地回显；
 * - 全控件 `>= 44px`（`min-h-11`），中英双语成对，Tokens v2 令牌，零硬编码色值。
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  tone = 'default',
  summaryItems,
  consequences,
  confirmPhrase,
  confirmLabel,
  cancelLabel,
  confirmingLabel,
  confirmDisabled = false,
  unavailableNotice,
  locale = 'zh-CN',
  returnFocusRef,
  onConfirm,
  onCancel,
  children,
  role,
}: ConfirmDialogProps) {
  const copy = getConfirmCopy(locale)
  const phraseInputId = useId()
  const phraseHintId = `${phraseInputId}-hint`
  const phraseErrorId = `${phraseInputId}-error`

  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const inFlightRef = useRef(false)

  const [typedPhrase, setTypedPhrase] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setTypedPhrase('')
      setErrorMessage(null)
      setSubmitting(false)
      inFlightRef.current = false
      return
    }
    if (tone === 'danger' && !confirmPhrase) {
      cancelBtnRef.current?.focus()
    }
  }, [open, tone, confirmPhrase])

  const phraseMatched = isConfirmPhraseMatched(typedPhrase, confirmPhrase)
  const phraseHasMismatch = Boolean(confirmPhrase && typedPhrase.length > 0 && !phraseMatched)
  const isConfirmDisabled = confirmDisabled || submitting || !phraseMatched

  const handleCancel = () => {
    if (submitting) return
    onCancel?.()
    onOpenChange(false)
  }

  const handleConfirm = async () => {
    if (inFlightRef.current || isConfirmDisabled) return
    inFlightRef.current = true
    setSubmitting(true)
    setErrorMessage(null)
    try {
      await onConfirm()
      onOpenChange(false)
    } catch (err) {
      const safeMsg = err instanceof Error && err.message.trim() ? (err.message.split('\n')[0]?.trim().slice(0, 200) ?? copy.errorFallback) : copy.errorFallback
      setErrorMessage(safeMsg)
    } finally {
      inFlightRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      role={role}
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && submitting) return
        onOpenChange(nextOpen)
      }}
      title={title}
      description={description}
      closeLabel={copy.closeLabel}
      dismissOnBackdrop={tone !== 'danger'}
      preventDismiss={submitting}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          <Button ref={cancelBtnRef} type="button" variant="outline" data-action="cancel" disabled={submitting} onClick={handleCancel} className="min-h-11">
            {cancelLabel ?? copy.cancelLabel}
          </Button>
          <Button
            type="button"
            variant={tone === 'danger' ? 'danger' : 'default'}
            data-action="confirm"
            disabled={isConfirmDisabled}
            aria-busy={submitting ? 'true' : undefined}
            onClick={handleConfirm}
            className="min-h-11"
          >
            {submitting ? (confirmingLabel ?? copy.confirmingLabel) : (confirmLabel ?? copy.confirmLabel)}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {tone === 'danger' ? (
          <div className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-danger-soft px-3 py-1 text-xs font-medium text-danger">
            {copy.dangerBadge}
          </div>
        ) : null}

        {summaryItems && summaryItems.length > 0 ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs font-medium text-ink-muted">{copy.irreversibleSummaryHeading}</p>
            <dl className="mt-2.5 divide-y divide-line text-sm">
              {summaryItems.map((item) => (
                <div key={`${item.label}:${item.value}`} className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <dt className="text-xs text-ink-muted">{item.label}</dt>
                  <dd className="min-w-0 break-words font-medium text-ink [overflow-wrap:anywhere]">{item.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}

        {consequences && consequences.length > 0 ? (
          <ul
            className={`space-y-1.5 rounded-[var(--radius-control)] border p-3.5 text-sm leading-5 ${
              tone === 'danger' ? 'border-danger/25 bg-danger-soft/60 text-ink' : 'border-warn/25 bg-warn-soft/50 text-ink'
            }`}
          >
            {consequences.map((line) => (
              <li key={line}>• {line}</li>
            ))}
          </ul>
        ) : null}

        {unavailableNotice ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-3.5 py-2.5 text-sm text-warn">
            {unavailableNotice}
          </p>
        ) : null}

        {confirmPhrase ? (
          <div className="space-y-1.5">
            <label htmlFor={phraseInputId} className="block text-sm font-medium text-ink">
              {copy.phraseLabel}
            </label>
            <p id={phraseHintId} className="text-xs text-ink-muted">
              {copy.phraseHintPrefix} <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs font-medium text-ink">{confirmPhrase}</code>
            </p>
            <input
              id={phraseInputId}
              data-field="confirm-phrase"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={submitting || confirmDisabled}
              value={typedPhrase}
              onChange={(event) => setTypedPhrase(event.target.value)}
              placeholder={copy.phrasePlaceholder}
              aria-invalid={phraseHasMismatch ? 'true' : 'false'}
              aria-describedby={phraseHasMismatch ? `${phraseHintId} ${phraseErrorId}` : phraseHintId}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle aria-invalid:border-danger"
            />
            {phraseHasMismatch ? (
              <p id={phraseErrorId} className="text-xs text-danger">
                {copy.phraseMismatch}
              </p>
            ) : null}
          </div>
        ) : null}

        {children}

        {errorMessage ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
            {errorMessage}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
