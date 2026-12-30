'use client'

// 新建里程碑收款请求模态弹窗（复用原生 <dialog> 原语 Dialog，满足 mwg: dialog / forms 无障碍表单规范）。
import { type FormEvent, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { merchantMoney } from '@/lib/money'
import { getDepositCopy, splitDeposit } from './payment-deposit'
import type { PaymentCopy } from './payment-messages'
import {
  generatePaymentIdempotencyKey,
  isUuidText,
  type PaymentChannelsSnapshot,
  type PaymentMethodKey,
  type PaymentQuoteSummaryItem,
  type PaymentRequestViewItem,
} from './payment-model'

const TRANSFER_REFERENCE_RE = /^[A-Z0-9][A-Z0-9-]{5,34}$/

export interface PaymentCreateDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly copy: PaymentCopy
  readonly locale: string
  /** 已经发起过收款的报价：付款计划已定，不能再设定金比例 */
  readonly plannedQuoteIds: ReadonlySet<string>
  readonly quotes: readonly PaymentQuoteSummaryItem[]
  readonly channels: PaymentChannelsSnapshot
  readonly returnFocusRef?: RefObject<HTMLElement | null>
  readonly onCreated: (created: PaymentRequestViewItem, milestoneCount?: number, buyerMail?: string) => Promise<void> | void
}

export function PaymentCreateDialog({
  open,
  onOpenChange,
  copy,
  locale,
  plannedQuoteIds,
  quotes,
  channels,
  returnFocusRef,
  onCreated,
}: PaymentCreateDialogProps) {
  const formUid = useId()
  const issuedQuotes = useMemo(
    () => quotes.filter((q) => ['SENT', 'VIEWED', 'ACCEPTED'].includes(q.status.toUpperCase()) && !q.paidInFull && !q.notRequestable),
    [quotes],
  )

  const defaultMethod: PaymentMethodKey =
    channels.pspConnections.length > 0
      ? 'PSP'
      : channels.payoutAccounts.length > 0
        ? 'BANK_TRANSFER'
        : channels.paymentLinks.length > 0
          ? 'PAYMENT_LINK'
          : 'PSP'

  // With no allowed domain a new link cannot be stored; only links already stored can still be used
  const canAddLink = channels.enabledLinkDomains.length > 0
  const linksAvailable = canAddLink || channels.paymentLinks.length > 0

  const [selectedQuoteId, setSelectedQuoteId] = useState('')
  const [manualQuoteId, setManualQuoteId] = useState('')
  const [method, setMethod] = useState<PaymentMethodKey>(defaultMethod)
  const [pspConnectionId, setPspConnectionId] = useState('')
  const [payoutAccountId, setPayoutAccountId] = useState('')
  const [transferReference, setTransferReference] = useState('')
  const [paymentLinkSelection, setPaymentLinkSelection] = useState('__custom__')
  const [paymentLinkUrl, setPaymentLinkUrl] = useState('')
  const [paymentLinkLabel, setPaymentLinkLabel] = useState('')
  const [milestoneSeq, setMilestoneSeq] = useState('1')
  const [depositPercent, setDepositPercent] = useState('')
  const [expiryDays, setExpiryDays] = useState('7')
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setSelectedQuoteId(issuedQuotes[0]?.id ?? '')
    setManualQuoteId('')
    setMethod(
      channels.pspConnections.length > 0
        ? 'PSP'
        : channels.payoutAccounts.length > 0
          ? 'BANK_TRANSFER'
          : channels.paymentLinks.length > 0
            ? 'PAYMENT_LINK'
            : 'PSP',
    )
    setPspConnectionId(channels.pspConnections[0]?.id ?? '')
    setPayoutAccountId('')
    setTransferReference('')
    setPaymentLinkSelection(channels.paymentLinks[0]?.id ?? '__custom__')
    setPaymentLinkUrl('')
    setPaymentLinkLabel('')
    setMilestoneSeq('1')
    setDepositPercent('')
    setExpiryDays('7')
    setNote('')
    setSubmitting(false)
    setErrorMessage(null)
  }, [open, issuedQuotes, channels])

  const depositCopy = getDepositCopy(locale)
  const selectedQuote = issuedQuotes.find((q) => q.id === selectedQuoteId)
  // A transfer can only go to the account on the quote, so no other one is offered
  const quoteAccountId = selectedQuote?.payoutAccountId
  // an accepted quote with none may take one of its currency now; the merchant sees which before the buyer does
  const adding = quoteAccountId === null && selectedQuote?.payoutAddable === true
  const offeredAccounts = adding
    ? channels.payoutAccounts.filter((a) => a.currency === selectedQuote.currency)
    : quoteAccountId === undefined
      ? channels.payoutAccounts
      : channels.payoutAccounts.filter((a) => a.id === quoteAccountId)
  // the choice is permanent for an accepted quote, so with more than one account the merchant makes it
  const pickedAccountId = offeredAccounts.find((a) => a.id === payoutAccountId)?.id ?? (offeredAccounts.length === 1 ? (offeredAccounts[0]?.id ?? '') : '')
  const accountProblem = adding
    ? offeredAccounts.length === 0
      ? copy.createDialog.noAccountToAdd.replace('{currency}', selectedQuote.currency)
      : null
    : quoteAccountId === null
      ? copy.createDialog.submitFailedPayoutMissing
      : quoteAccountId !== undefined && offeredAccounts.length === 0
        ? copy.createDialog.submitFailedPayoutInactive
        : null
  const canSplit = selectedQuote !== undefined && (selectedQuote.milestoneCount ?? 1) <= 1 && !plannedQuoteIds.has(selectedQuote.id)
  const split = canSplit ? splitDeposit(selectedQuote.totalMinor, depositPercent.trim()) : null

  // the stored plan's instalments; before there is one, the whole amount or the two halves being typed
  const instalments = selectedQuote?.milestones
  // the same default as the server's: the lowest instalment not yet paid, even while its request waits
  const seqValue = instalments
    ? String(instalments.find((m) => m.state === 'open' && String(m.seq) === milestoneSeq)?.seq ?? instalments.find((m) => m.state !== 'paid')?.seq ?? '')
    : milestoneSeq
  const seqTaken = instalments !== undefined && instalments.find((m) => String(m.seq) === seqValue)?.state !== 'open'
  const seqOptions = instalments
    ? instalments.map((m) => ({
        ...m,
        label: `#${m.seq} · ${merchantMoney(m.amountMinor, selectedQuote.currency)} · ${copy.createDialog.instalmentStates[m.state]}`,
      }))
    : Array.from({ length: selectedQuote?.milestoneCount ?? 1 }, (_, i) => ({ seq: i + 1, state: 'open', label: `#${i + 1}` }))

  // shown beside the submit button, which stays on screen while the form scrolls
  const blockedReason = seqTaken
    ? instalments?.some((m) => m.state === 'open')
      ? copy.createDialog.instalmentRequested
      : copy.createDialog.noOpenInstalment
    : method === 'BANK_TRANSFER'
      ? (accountProblem ?? (channels.payoutAccounts.length === 0 ? copy.createDialog.noPayoutHint : null))
      : null
  const blockedId = `${formUid}-blocked`
  const errorRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (!errorMessage) return
    errorRef.current?.scrollIntoView({ block: 'nearest' })
    errorRef.current?.focus()
  }, [errorMessage])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || blockedReason) return

    const effectiveQuoteId = (issuedQuotes.length > 0 ? selectedQuoteId : manualQuoteId).trim()
    if (!isUuidText(effectiveQuoteId)) {
      setErrorMessage(copy.createDialog.validationMissingQuote)
      return
    }

    const trimmedRef = transferReference.trim()
    if (method === 'BANK_TRANSFER' && trimmedRef && !TRANSFER_REFERENCE_RE.test(trimmedRef)) {
      setErrorMessage(copy.createDialog.validationInvalidTransferRef)
      return
    }

    if (method === 'PAYMENT_LINK') {
      const usingExisting = paymentLinkSelection !== '__custom__' && isUuidText(paymentLinkSelection)
      if (!usingExisting && !/^https:\/\/.+/i.test(paymentLinkUrl.trim())) {
        setErrorMessage(copy.createDialog.validationMissingLink)
        return
      }
    }

    if (canSplit && depositPercent.trim() && !split) {
      setErrorMessage(depositCopy.invalid)
      return
    }

    const parsedSeq = Math.min(10, Math.max(1, Number.parseInt(seqValue, 10) || 1))
    const parsedDays = Math.max(1, Number.parseInt(expiryDays, 10) || 7)
    const expiresAt = new Date(Date.now() + parsedDays * 86_400_000).toISOString()

    const payload: Record<string, unknown> = {
      quoteId: effectiveQuoteId,
      milestoneSeq: parsedSeq,
      method,
      expiresAt,
      idempotencyKey: generatePaymentIdempotencyKey(),
    }

    if (method === 'PSP' && isUuidText(pspConnectionId)) {
      payload.pspConnectionId = pspConnectionId
    } else if (method === 'BANK_TRANSFER') {
      const chosen = quoteAccountId ?? pickedAccountId
      if (!chosen && offeredAccounts.length > 1) {
        setErrorMessage(copy.createDialog.validationChooseAccount)
        return
      }
      if (isUuidText(chosen)) payload.payoutAccountId = chosen
      if (trimmedRef) payload.transferReference = trimmedRef
    } else if (method === 'PAYMENT_LINK') {
      if (paymentLinkSelection !== '__custom__' && isUuidText(paymentLinkSelection)) {
        payload.paymentLinkId = paymentLinkSelection
      } else {
        payload.paymentLinkUrl = paymentLinkUrl.trim()
        if (paymentLinkLabel.trim()) payload.paymentLinkLabel = paymentLinkLabel.trim()
      }
    }

    if (split) payload.planMilestones = split
    // an empty field means the whole amount: say so, or a split stored since this page was loaded would be used without notice
    else if (canSplit) {
      payload.planMilestones = [{ seq: 1, kind: 'DEPOSIT', label: '100% Order Settlement', amountMinor: selectedQuote.totalMinor }]
    }

    if (note.trim()) {
      payload.note = note.trim()
    }

    setSubmitting(true)
    setErrorMessage(null)

    try {
      const res = await fetch('/api/payment-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      })

      const data = (await res.json().catch(() => ({}))) as {
        code?: string
        error?: string
        reason?: string
        allowedDomains?: string[]
        paymentRequest?: PaymentRequestViewItem
        buyerMail?: string
      }

      if (!res.ok || !data.paymentRequest) {
        const errCode = data.code ?? data.error ?? ''
        const allowedHosts = (Array.isArray(data.allowedDomains) && data.allowedDomains.length > 0 ? data.allowedDomains : channels.enabledLinkDomains).join(
          ', ',
        )
        if (data.reason === 'payment_plan_changed') {
          setErrorMessage(depositCopy.planChanged)
        } else if (data.reason === 'payment_link_host_not_allowed') {
          const host = /^https:\/\/([^/?#]+)/i.exec(paymentLinkUrl.trim())?.[1]?.toLowerCase() ?? ''
          setErrorMessage(copy.createDialog.paymentLinkHostRefused.replace('{host}', host))
        } else if (data.reason === 'payment_link_domain_not_allowlisted') {
          setErrorMessage(
            allowedHosts ? `${copy.createDialog.submitFailedLinkNotAllowlisted} ${allowedHosts}` : copy.createDialog.submitFailedNoAllowlistedDomains,
          )
        } else if (data.reason === 'no_payment_link_domains_configured') {
          setErrorMessage(copy.createDialog.submitFailedNoAllowlistedDomains)
        } else if (data.reason === 'payment_link_not_https' || data.reason === 'payment_link_missing') {
          setErrorMessage(copy.createDialog.submitFailedLinkNotHttps)
        } else if (data.reason === 'payment_link_inactive') {
          setErrorMessage(copy.createDialog.submitFailedLinkInactive)
        } else if (data.reason === 'quote_not_issued' || data.reason === 'quote_not_active') {
          setErrorMessage(copy.createDialog.submitFailedQuoteNotIssued)
        } else if (data.reason === 'quote_paid_in_full') {
          setErrorMessage(copy.createDialog.submitFailedPaidInFull)
        } else if (data.reason === 'quote_expired') {
          setErrorMessage(copy.createDialog.submitFailedQuoteExpired)
        } else if (data.reason === 'quote_withdrawn') {
          setErrorMessage(copy.createDialog.submitFailedQuoteWithdrawn)
        } else if (data.reason === 'psp_not_connected') {
          setErrorMessage(copy.createDialog.submitFailedPspNotConnected)
        } else if (data.reason === 'payout_account_missing') {
          setErrorMessage(copy.createDialog.submitFailedPayoutMissing)
        } else if (data.reason === 'payout_account_inactive') {
          setErrorMessage(copy.createDialog.submitFailedPayoutInactive)
        } else if (data.reason === 'payout_account_mismatch') {
          setErrorMessage(copy.createDialog.submitFailedPayoutMismatch)
        } else if (data.reason === 'duplicate_active_request' || data.reason === 'payment_request_exists') {
          setErrorMessage(copy.createDialog.submitFailedDuplicateRequest)
        } else if (data.reason === 'invalid_milestone_plan') {
          setErrorMessage(copy.createDialog.submitFailedInvalidMilestones)
        } else if (data.reason === 'forbidden' || errCode === 'forbidden') {
          setErrorMessage(copy.createDialog.submitFailedForbidden)
        } else if (errCode === 'conflict') {
          setErrorMessage(copy.createDialog.submitFailedConflict)
        } else if (errCode === 'precondition_failed') {
          setErrorMessage(copy.createDialog.submitFailedPrecondition)
        } else {
          setErrorMessage(copy.createDialog.submitFailedGeneric)
        }
        return
      }

      await onCreated(data.paymentRequest, split?.length, data.buyerMail)
      onOpenChange(false)
    } catch {
      setErrorMessage(copy.createDialog.submitFailedGeneric)
    } finally {
      setSubmitting(false)
    }
  }

  const formId = `create-payment-form-${formUid}`
  const quoteSelectId = `${formUid}-quote-select`
  const quoteInputId = `${formUid}-quote-input`
  const pspSelectId = `${formUid}-psp-select`
  const payoutSelectId = `${formUid}-payout-select`
  const transferRefId = `${formUid}-transfer-ref`
  const linkSelectId = `${formUid}-link-select`
  const linkUrlId = `${formUid}-link-url`
  const linkLabelId = `${formUid}-link-label`
  const seqSelectId = `${formUid}-milestone-seq`
  const expirySelectId = `${formUid}-expiry-days`
  const noteInputId = `${formUid}-note`
  const depositId = `${formUid}-deposit`

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={copy.createDialog.title}
      description={copy.createDialog.description}
      closeLabel={copy.actions.cancelCreate}
      preventDismiss={submitting}
      returnFocusRef={returnFocusRef}
      footer={
        <div data-payment-footer="" className="flex w-full flex-col gap-2">
          {blockedReason ? (
            <p id={blockedId} data-payout-problem="" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
              {blockedReason}
            </p>
          ) : null}
          {errorMessage ? (
            <p
              ref={errorRef}
              role="alert"
              tabIndex={-1}
              className="max-h-32 overflow-y-auto rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger"
            >
              {errorMessage}
            </p>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)} className="ui-press-outline min-h-11">
              {copy.actions.cancelCreate}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="default"
              data-payments-action="submit-create"
              aria-busy={submitting || undefined}
              aria-describedby={blockedReason ? blockedId : undefined}
              disabled={submitting || blockedReason !== null}
              className="ui-press-primary min-h-11"
            >
              {submitting ? copy.actions.submittingCreate : copy.actions.submitCreate}
            </Button>
          </div>
        </div>
      }
    >
      <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        {issuedQuotes.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={quoteSelectId} className="type-body-strong text-ink">
              {copy.createDialog.quoteSelectLabel}
            </label>
            <select
              id={quoteSelectId}
              name="quoteId"
              value={selectedQuoteId}
              onChange={(e) => {
                setSelectedQuoteId(e.target.value)
                setPayoutAccountId('')
                setMilestoneSeq('1')
                setDepositPercent('')
                setErrorMessage(null)
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
            >
              {issuedQuotes.map((q) => (
                <option key={q.id} value={q.id}>
                  {(q.number ?? q.id.slice(0, 8)) + ' · ' + merchantMoney(q.totalMinor, q.currency)}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <p className="type-caption text-ink-muted">
              {quotes.some((q) => q.notRequestable)
                ? copy.createDialog.noRequestableHint
                : quotes.some((q) => q.paidInFull)
                  ? copy.createDialog.allQuotesPaidHint
                  : copy.createDialog.noIssuedQuotesHint}
            </p>
            <label htmlFor={quoteInputId} className="type-body-strong text-ink">
              {copy.createDialog.quoteIdInputLabel}
            </label>
            <input
              id={quoteInputId}
              name="quoteId"
              type="text"
              value={manualQuoteId}
              onChange={(e) => {
                setManualQuoteId(e.target.value)
                setErrorMessage(null)
              }}
              placeholder={copy.createDialog.quoteIdPlaceholder}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 font-mono text-sm text-ink"
            />
          </div>
        )}

        {canSplit ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={depositId} className="type-body-strong text-ink">
              {depositCopy.label}
            </label>
            <span id={`${depositId}-hint`} className="type-caption text-ink-muted">
              {depositCopy.hint}
            </span>
            <input
              id={depositId}
              name="depositPercent"
              type="text"
              inputMode="numeric"
              value={depositPercent}
              aria-describedby={`${depositId}-hint`}
              onChange={(e) => {
                setDepositPercent(e.target.value)
                setErrorMessage(null)
              }}
              autoComplete="off"
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
            />
            {split ? (
              <output htmlFor={depositId} className="type-caption text-ink">
                {depositCopy.preview
                  .replace('{deposit}', merchantMoney(split[0].amountMinor, selectedQuote.currency))
                  .replace('{balance}', merchantMoney(split[1].amountMinor, selectedQuote.currency))}
              </output>
            ) : null}
          </div>
        ) : null}

        <fieldset className="space-y-2">
          <legend className="type-body-strong text-ink">{copy.createDialog.methodLegend}</legend>
          <div className="grid grid-cols-1 gap-2">
            {(['PSP', 'BANK_TRANSFER', 'PAYMENT_LINK'] as const).map((option) => {
              const radioId = `${formUid}-method-${option}`
              const unavailable = option === 'PAYMENT_LINK' && !linksAvailable
              const reasonId = `${radioId}-reason`
              return (
                <div key={option} className="flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
                  <input
                    id={radioId}
                    type="radio"
                    name="paymentMethod"
                    value={option}
                    checked={method === option}
                    disabled={unavailable}
                    aria-describedby={unavailable ? reasonId : undefined}
                    onChange={() => {
                      setMethod(option)
                      setErrorMessage(null)
                    }}
                    className="size-4 shrink-0"
                  />
                  <div className="flex-1">
                    <label htmlFor={radioId} className={`block text-sm font-medium ${unavailable ? 'text-ink-muted' : 'cursor-pointer text-ink'}`}>
                      {copy.methods[option]}
                    </label>
                    {unavailable ? (
                      <span id={reasonId} className="type-caption text-ink-muted">
                        {copy.createDialog.paymentLinkUnavailable}
                      </span>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        </fieldset>

        {method === 'PSP' ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={pspSelectId} className="type-body-strong text-ink">
              {copy.createDialog.pspConnectionLabel}
            </label>
            {channels.pspConnections.length > 0 ? (
              <select
                id={pspSelectId}
                name="pspConnectionId"
                value={pspConnectionId}
                onChange={(e) => setPspConnectionId(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              >
                {channels.pspConnections.map((conn) => (
                  <option key={conn.id} value={conn.id}>
                    {`${conn.provider} · ${conn.mode}${conn.credentialLast4 ? ` (${conn.credentialLast4})` : ''}`}
                  </option>
                ))}
              </select>
            ) : (
              <p className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
                {linksAvailable ? copy.createDialog.noPspHint : copy.createDialog.noPspHintNoLinks}
              </p>
            )}
          </div>
        ) : null}

        {method === 'BANK_TRANSFER' ? (
          <div className="space-y-3">
            {accountProblem || channels.payoutAccounts.length === 0 ? null : (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={payoutSelectId} className="type-body-strong text-ink">
                  {copy.createDialog.payoutAccountLabel}
                </label>
                <select
                  id={payoutSelectId}
                  name="payoutAccountId"
                  value={quoteAccountId ?? pickedAccountId}
                  required
                  onChange={(e) => setPayoutAccountId(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  {offeredAccounts.length > 1 ? <option value="">{copy.createDialog.validationChooseAccount}</option> : null}
                  {offeredAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {`${acc.bankName} · ${acc.currency} (•••• ${acc.accountLast4})`}
                    </option>
                  ))}
                </select>
                {adding && !accountProblem ? (
                  <p data-payout-adding="" className="rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-xs text-ink">
                    {copy.createDialog.accountAddedNotice}
                  </p>
                ) : null}
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={transferRefId} className="type-body-strong text-ink">
                {copy.createDialog.transferRefLabel}
              </label>
              <span id={`${transferRefId}-hint`} className="type-caption text-ink-muted">
                {copy.createDialog.transferRefHint}
              </span>
              <input
                id={transferRefId}
                name="transferReference"
                type="text"
                value={transferReference}
                aria-describedby={`${transferRefId}-hint`}
                onChange={(e) => {
                  setTransferReference(e.target.value.toUpperCase())
                  setErrorMessage(null)
                }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 font-mono text-sm text-ink"
              />
            </div>
          </div>
        ) : null}

        {method === 'PAYMENT_LINK' ? (
          <div className="space-y-3">
            {channels.paymentLinks.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={linkSelectId} className="type-body-strong text-ink">
                  {copy.createDialog.paymentLinkSelectLabel}
                </label>
                <select
                  id={linkSelectId}
                  name="paymentLinkId"
                  value={paymentLinkSelection}
                  onChange={(e) => setPaymentLinkSelection(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  {channels.paymentLinks.map((lnk) => (
                    <option key={lnk.id} value={lnk.id}>
                      {`${lnk.label} (${lnk.url})`}
                    </option>
                  ))}
                  {canAddLink ? <option value="__custom__">{copy.createDialog.paymentLinkCustomOption}</option> : null}
                </select>
              </div>
            ) : null}

            {canAddLink && (channels.paymentLinks.length === 0 || paymentLinkSelection === '__custom__') ? (
              <div className="space-y-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={linkUrlId} className="type-body-strong text-ink">
                    {copy.createDialog.paymentLinkUrlLabel}
                  </label>
                  <span className="type-caption text-ink-muted">
                    {copy.createDialog.allowedDomainsPrefix}
                    {channels.enabledLinkDomains.join(', ')}
                  </span>
                  <input
                    id={linkUrlId}
                    name="paymentLinkUrl"
                    type="url"
                    value={paymentLinkUrl}
                    onChange={(e) => {
                      setPaymentLinkUrl(e.target.value)
                      setErrorMessage(null)
                    }}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={linkLabelId} className="type-body-strong text-ink">
                    {copy.createDialog.paymentLinkLabelField}
                  </label>
                  <input
                    id={linkLabelId}
                    name="paymentLinkLabel"
                    type="text"
                    value={paymentLinkLabel}
                    onChange={(e) => setPaymentLinkLabel(e.target.value)}
                    maxLength={100}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={seqSelectId} className="type-body-strong text-ink">
              {copy.createDialog.milestoneSeqLabel}
            </label>
            <select
              id={seqSelectId}
              name="milestoneSeq"
              value={seqValue}
              onChange={(e) => setMilestoneSeq(e.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
            >
              {seqOptions.map((m) => (
                <option key={m.seq} value={String(m.seq)} disabled={m.state !== 'open'}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={expirySelectId} className="type-body-strong text-ink">
              {copy.createDialog.expiryDaysLabel}
            </label>
            <select
              id={expirySelectId}
              name="expiryDays"
              value={expiryDays}
              onChange={(e) => setExpiryDays(e.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
            >
              <option value="3">{copy.createDialog.expiryDaysOptions.d3}</option>
              <option value="7">{copy.createDialog.expiryDaysOptions.d7}</option>
              <option value="14">{copy.createDialog.expiryDaysOptions.d14}</option>
              <option value="30">{copy.createDialog.expiryDaysOptions.d30}</option>
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={noteInputId} className="type-body-strong text-ink">
            {copy.createDialog.noteLabel}
          </label>
          <textarea
            id={noteInputId}
            name="note"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={copy.createDialog.notePlaceholder}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
          />
        </div>
      </form>
    </Dialog>
  )
}
