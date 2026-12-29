'use client'

import { type FormEvent, type PointerEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
// 遵循 MWG: dialog / forms / accessibility / form-factor-adaptation：
// 使用原生 <dialog> + showModal() 顶层模态渲染，不写冗余 role="dialog" 或 aria-modal；
// 全部交互控件 min-h-11（>=44px），390px 移动视口 min-w-0 + [overflow-wrap:anywhere] 防溢出，Tokens v2 零硬编码色值。
import { SellerNameNotice } from '@/components/seller-name-notice'
import { Button } from '@/components/ui/button'
import type zhCN from './messages/zh-CN.json'
import {
  formatIsoDateShort,
  formatMinorCurrency,
  formatRecipientDisplay,
  formatTradeTerms,
  type MobileQuoteLineItem,
  type MobileQuoteSummaryItem,
  REVISION_REASON_KEYS,
  type RevisionReasonKey,
} from './quote-send-model'

type QuotesCopy = typeof zhCN

function isOutsideDialog(clientX: number, clientY: number, rect: DOMRect): boolean {
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom
}

function useModalDialogLifecycle(dialogRef: React.RefObject<HTMLDialogElement | null>, open: boolean, initialFocusRef: React.RefObject<HTMLElement | null>) {
  const invokerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    const dlg = dialogRef.current
    if (!dlg) return

    if (open && !wasOpenRef.current) {
      invokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      wasOpenRef.current = true
      if (!dlg.open) {
        if (typeof dlg.showModal === 'function') {
          try {
            dlg.showModal()
          } catch {
            dlg.setAttribute('open', '')
          }
        } else {
          dlg.setAttribute('open', '')
        }
      }
      initialFocusRef.current?.focus()
      return
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false
      if (dlg.open) {
        if (typeof dlg.close === 'function') {
          try {
            dlg.close()
          } catch {
            dlg.removeAttribute('open')
          }
        } else {
          dlg.removeAttribute('open')
        }
      } else {
        dlg.removeAttribute('open')
      }
      const invoker = invokerRef.current
      invokerRef.current = null
      if (invoker?.isConnected) {
        invoker.focus()
      }
    }
  }, [dialogRef, initialFocusRef, open])
}

export interface QuoteSendConfirmDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly locale: string
  readonly copy: QuotesCopy
  readonly quote: MobileQuoteSummaryItem | null
  readonly lines: readonly MobileQuoteLineItem[]
  readonly priceExpiryMessage: string | null
  readonly sending: boolean
  /** The quote is being read again: nothing may be sent until what is on screen is current */
  readonly reloading?: boolean
  readonly sendError: string | null
  readonly onConfirmSend: () => void
}

export function QuoteSendConfirmDialog({
  open,
  onOpenChange,
  locale,
  copy,
  quote,
  lines,
  priceExpiryMessage,
  sending,
  reloading = false,
  sendError,
  onConfirmSend,
}: QuoteSendConfirmDialogProps) {
  const titleId = useId()
  const descId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const pressedOutsideRef = useRef(false)

  useModalDialogLifecycle(dialogRef, open, cancelBtnRef)

  function requestClose() {
    if (!sending && open) {
      onOpenChange(false)
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLDialogElement>) {
    const dlg = dialogRef.current
    if (!dlg) return
    const rect = dlg.getBoundingClientRect()
    pressedOutsideRef.current = rect.width > 0 && isOutsideDialog(event.clientX, event.clientY, rect)
  }

  function handlePointerUp(event: PointerEvent<HTMLDialogElement>) {
    const dlg = dialogRef.current
    if (!dlg || !pressedOutsideRef.current) return
    pressedOutsideRef.current = false
    const rect = dlg.getBoundingClientRect()
    if (rect.width > 0 && isOutsideDialog(event.clientX, event.clientY, rect)) {
      requestClose()
    }
  }

  const targetLang = (quote?.locale ?? locale).toLowerCase().startsWith('zh') ? copy.fields.languageZh : copy.fields.languageEn
  const recipientText = quote ? formatRecipientDisplay(quote, copy.fields.recipientFallback) : copy.fields.recipientFallback
  const validUntilText = quote ? (formatIsoDateShort(quote.validUntilIso) ?? copy.fields.validUntilUnset) : copy.fields.validUntilUnset
  const incotermText = quote ? formatTradeTerms(quote.incoterm, quote.incotermPlace, copy.fields.incotermUnset) : copy.fields.incotermUnset
  const totalText = quote ? formatMinorCurrency(quote.currency, quote.totalMinor) : '—'

  return (
    <dialog
      ref={dialogRef}
      data-quotes-send-dialog=""
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        requestClose()
      }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-[var(--radius-card)] border border-b-0 border-line bg-surface px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim backdrop:overscroll-contain motion-reduce:animate-none motion-reduce:transition-none"
    >
      <div aria-hidden="true" className="mx-auto mb-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong" />

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={titleId} className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
            {copy.sendDialog.title}
          </h2>
          <p id={descId} className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">
            {copy.sendDialog.description}
          </p>
        </div>
        <button
          type="button"
          aria-label={copy.sendDialog.closeLabel}
          disabled={sending}
          onClick={requestClose}
          className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-45"
        >
          <Icon name="x" size={18} />
        </button>
      </div>

      {priceExpiryMessage ? (
        <p
          data-quotes-risk="price-expiry"
          className="mt-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2.5 text-xs leading-relaxed text-warn [overflow-wrap:anywhere]"
        >
          {priceExpiryMessage}
        </p>
      ) : null}

      {quote?.sellerNameMissing ? <SellerNameNotice locale={locale} name={quote?.sellerNameSeen} /> : null}

      <div className="mt-3 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs">
        <p className="font-semibold text-ink">{copy.sendDialog.summaryHeading}</p>
        <dl className="space-y-1.5">
          <div data-send-summary="recipient" className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-2">
            <dt className="text-ink-muted">{copy.fields.recipient}</dt>
            <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{recipientText}</dd>
          </div>
          <div data-send-summary="language" className="flex items-center justify-between gap-2">
            <dt className="text-ink-muted">{copy.fields.sendLanguage}</dt>
            <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{targetLang}</dd>
          </div>
          <div data-send-summary="valid-until" className="flex items-center justify-between gap-2">
            <dt className="text-ink-muted">{copy.fields.validUntil}</dt>
            <dd className="min-w-0 font-medium tabular-nums text-ink [overflow-wrap:anywhere]">{validUntilText}</dd>
          </div>
          <div data-send-summary="incoterm" className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-2">
            <dt className="text-ink-muted">{copy.fields.incoterm}</dt>
            <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{incotermText}</dd>
          </div>
          <div data-send-summary="total" className="flex items-center justify-between gap-2 border-t border-line pt-1.5 text-sm">
            <dt className="font-medium text-ink">{copy.fields.totalAmount}</dt>
            <dd className="font-semibold tabular-nums text-ink">{totalText}</dd>
          </div>
        </dl>
      </div>

      <div data-send-summary="lines" className="mt-3 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs">
        <p className="font-semibold text-ink">{copy.sendDialog.linesHeading}</p>
        {lines.length > 0 ? (
          <ul className="space-y-1.5">
            {lines.map((line) => (
              <li key={line.id} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line/60 pb-1.5 last:border-b-0 last:pb-0">
                <span className="min-w-0 flex-1 font-medium text-ink [overflow-wrap:anywhere]">{line.description}</span>
                <span className="shrink-0 tabular-nums text-ink-muted">
                  {line.quantity}
                  {line.unit ? ` ${line.unit}` : ''} × {quote ? formatMinorCurrency(quote.currency, line.unitPriceMinor) : '—'}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-muted">{copy.fields.linesEmpty}</p>
        )}
      </div>

      {sendError ? (
        <p role="alert" className="mt-3 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]">
          {sendError}
        </p>
      ) : null}

      <div className="mt-4 grid grid-cols-1 gap-2 border-t border-line pt-3 sm:grid-cols-2">
        <Button
          ref={cancelBtnRef}
          type="button"
          variant="outline"
          data-quotes-send-action="cancel"
          disabled={sending}
          className="min-h-11 w-full"
          onClick={requestClose}
        >
          {copy.sendDialog.cancelAction}
        </Button>
        <Button type="button" data-quotes-send-action="confirm" disabled={sending || reloading} className="min-h-11 w-full" onClick={onConfirmSend}>
          {sending ? copy.sendDialog.confirmingAction : copy.sendDialog.confirmAction}
        </Button>
      </div>
    </dialog>
  )
}

export interface StoredNote {
  readonly note: string
  readonly version: string | undefined
}

export interface QuoteRevisionDraftDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly copy: QuotesCopy
  readonly quote: MobileQuoteSummaryItem | null
  readonly lines: readonly MobileQuoteLineItem[]
  readonly saving: boolean
  readonly actionError: string | null
  /** A request waits: the text is the reason it goes back with, not a note on the draft */
  readonly sendBack?: boolean
  /** the note stored now, after a save was refused because the quote had changed */
  readonly stored?: StoredNote | null
  /** `read` is what the box was filled from: the save must not replace anything newer than that */
  readonly onSaveRevision: (combinedNotes: string, read: StoredNote) => void
}

export function QuoteRevisionDraftDialog({
  open,
  onOpenChange,
  copy,
  quote,
  lines,
  saving,
  actionError,
  sendBack = false,
  stored = null,
  onSaveRevision,
}: QuoteRevisionDraftDialogProps) {
  const words = sendBack ? { ...copy.revisionDialog, ...copy.sendBackDialog } : copy.revisionDialog
  const titleId = useId()
  const descId = useId()
  const notesInputId = useId()
  const notesErrorId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const pressedOutsideRef = useRef(false)

  const [selectedReason, setSelectedReason] = useState<RevisionReasonKey | null>(null)
  const [notesText, setNotesText] = useState('')
  const [notesError, setNotesError] = useState<string | null>(null)

  useModalDialogLifecycle(dialogRef, open, textareaRef)

  const initialQuoteNotes = sendBack ? '' : (quote?.notes ?? '')

  // filled when the dialog opens only: a quote read again meanwhile must not replace what was typed. One exception:
  // if the request stopped waiting, the box turns into the printed note, and a typed reason must not stay in it.
  const wasRef = useRef({ open: false, sendBack })
  const readRef = useRef<StoredNote>({ note: '', version: undefined })
  const version = quote?.updatedAtIso ?? undefined
  useEffect(() => {
    const was = wasRef.current
    if (open && (!was.open || (was.sendBack && !sendBack))) {
      setNotesText(initialQuoteNotes)
      setSelectedReason(null)
      setNotesError(null)
      readRef.current = { note: initialQuoteNotes, version }
    }
    wasRef.current = { open, sendBack }
  }, [initialQuoteNotes, open, sendBack, version])

  function requestClose() {
    if (!saving && open) {
      onOpenChange(false)
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLDialogElement>) {
    const dlg = dialogRef.current
    if (!dlg) return
    const rect = dlg.getBoundingClientRect()
    pressedOutsideRef.current = rect.width > 0 && isOutsideDialog(event.clientX, event.clientY, rect)
  }

  function handlePointerUp(event: PointerEvent<HTMLDialogElement>) {
    const dlg = dialogRef.current
    if (!dlg || !pressedOutsideRef.current) return
    pressedOutsideRef.current = false
    const rect = dlg.getBoundingClientRect()
    if (rect.width > 0 && isOutsideDialog(event.clientX, event.clientY, rect)) {
      requestClose()
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = notesText.trim()
    // an emptied box takes the printed note off the quote; a reason to send back is always needed
    if (!trimmed && (sendBack || !quote?.notes)) {
      setNotesError(words.notesRequiredError)
      textareaRef.current?.focus()
      return
    }
    setNotesError(null)
    const reasonPrefix = sendBack && selectedReason ? `[${words.reasons[selectedReason]}] ` : ''
    onSaveRevision(`${reasonPrefix}${trimmed}`, stored ?? readRef.current)
  }

  const totalText = quote ? formatMinorCurrency(quote.currency, quote.totalMinor) : '—'
  const incotermText = quote ? formatTradeTerms(quote.incoterm, quote.incotermPlace, copy.fields.incotermUnset) : copy.fields.incotermUnset

  return (
    <dialog
      ref={dialogRef}
      data-quotes-revision-dialog=""
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        requestClose()
      }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-[var(--radius-card)] border border-b-0 border-line bg-surface px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim backdrop:overscroll-contain motion-reduce:animate-none motion-reduce:transition-none"
    >
      <div aria-hidden="true" className="mx-auto mb-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong" />

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={titleId} className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
            {words.title}
          </h2>
          <p id={descId} className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">
            {words.description}
          </p>
        </div>
        <button
          type="button"
          aria-label={words.closeLabel}
          disabled={saving}
          onClick={requestClose}
          className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-45"
        >
          <Icon name="x" size={18} />
        </button>
      </div>

      <div data-revision-original="" className="mt-3 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs">
        <p className="font-semibold text-ink">{words.originalHeading}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 text-ink-muted [overflow-wrap:anywhere]">{quote?.number ?? copy.draftUnassignedCode}</span>
          <span className="font-semibold tabular-nums text-ink">{totalText}</span>
        </div>
        <p className="text-ink-muted [overflow-wrap:anywhere]">
          {copy.fields.incoterm}: {incotermText}
          {quote?.paymentTerms ? ` · ${quote.paymentTerms}` : ''}
        </p>
        {lines.length > 0 ? (
          <ul className="space-y-1 pt-1 text-ink">
            {lines.map((line) => (
              <li key={line.id} className="min-w-0 [overflow-wrap:anywhere]">
                • {line.description} ({line.quantity}
                {line.unit ? ` ${line.unit}` : ''})
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <form noValidate onSubmit={handleSubmit} className="mt-3 space-y-3">
        {/* tags are internal words: they go back to the author, never into the note the buyer reads */}
        {sendBack ? (
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium text-ink-muted">{words.reasonLegend}</legend>
            <div className="flex flex-wrap gap-2">
              {REVISION_REASON_KEYS.map((reasonKey) => {
                const active = selectedReason === reasonKey
                return (
                  <button
                    key={reasonKey}
                    type="button"
                    data-revision-reason={reasonKey}
                    aria-pressed={active}
                    onClick={() => setSelectedReason((prev) => (prev === reasonKey ? null : reasonKey))}
                    className={`ui-interactive min-h-11 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                      active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                    }`}
                  >
                    {words.reasons[reasonKey]}
                  </button>
                )
              })}
            </div>
          </fieldset>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor={notesInputId} className="block text-xs font-medium text-ink">
            {words.notesLabel}
          </label>
          <textarea
            ref={textareaRef}
            id={notesInputId}
            name="revisionNotes"
            data-quotes-field="revision-notes"
            rows={3}
            required={sendBack}
            maxLength={sendBack ? 500 : 5000}
            placeholder={words.notesPlaceholder}
            value={notesText}
            onChange={(event) => {
              setNotesText(event.target.value)
              if (notesError) setNotesError(null)
            }}
            aria-invalid={notesError ? 'true' : 'false'}
            aria-describedby={notesError ? notesErrorId : undefined}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2.5 text-sm text-ink aria-invalid:border-danger"
          />
          {notesError ? (
            <p id={notesErrorId} data-quotes-error="revision-notes" role="alert" className="text-xs text-danger">
              {notesError}
            </p>
          ) : null}
        </div>

        {stored && !sendBack ? (
          <div data-note-stored="" className="space-y-1 rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-3 py-2 text-xs text-ink">
            <p className="font-semibold">{copy.revisionDialog.storedLabel}</p>
            <p className="whitespace-pre-line [overflow-wrap:anywhere]">{stored.note || copy.revisionDialog.storedEmpty}</p>
          </div>
        ) : null}

        {actionError ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]">
            {actionError}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-2 border-t border-line pt-3 sm:grid-cols-2">
          <Button type="button" variant="outline" data-quotes-revision-action="cancel" disabled={saving} className="min-h-11 w-full" onClick={requestClose}>
            {words.cancelAction}
          </Button>
          <Button type="submit" data-quotes-revision-action="save" disabled={saving} className="min-h-11 w-full">
            {saving ? words.savingAction : words.saveAction}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
