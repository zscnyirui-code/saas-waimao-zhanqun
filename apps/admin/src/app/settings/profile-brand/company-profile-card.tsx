'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { lockedPagesText, readLockedPages } from '@/lib/locked-pages'
import {
  type CompanyProfileDraft,
  type CompanyProfileFieldErrorCode,
  PROFILE_BRAND_ENDPOINTS,
  type ProfileBrandMessages,
  redactRawUuids,
  type SaveLifecycleState,
  toShortProfileRef,
  validateCompanyProfileDraft,
} from './profile-brand-model'

export interface CompanyProfileCardProps {
  readonly locale?: string
  readonly copy: ProfileBrandMessages
  readonly draft: CompanyProfileDraft
  readonly addressCopied?: boolean
  readonly onDraftChange: (next: CompanyProfileDraft) => void
  readonly onForbiddenDetected: () => void
  readonly onAnnounce: (text: string) => void
}

const INPUT_CLASS =
  'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2.5 type-body text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted'

export function CompanyProfileCard({
  locale = 'en',
  copy,
  draft,
  addressCopied = false,
  onDraftChange,
  onForbiddenDetected,
  onAnnounce,
}: CompanyProfileCardProps) {
  const t = copy.company
  const uid = useId()

  const headingId = `${uid}-company-heading`
  const nameId = `${uid}-company-name`
  const nameHintId = `${uid}-company-name-hint`
  const nameErrId = `${uid}-company-name-err`
  const enId = 'company-name-en'
  const enHintId = `${enId}-hint`
  const enErrId = `${enId}-err`
  const addrId = `${uid}-company-address`
  const addrHintId = `${uid}-company-address-hint`
  const addrErrId = `${uid}-company-address-err`
  const addrCopiedId = `${uid}-company-address-copied`
  const empId = `${uid}-company-employees`
  const empHintId = `${uid}-company-employees-hint`
  const empErrId = `${uid}-company-employees-err`
  const yearId = `${uid}-company-year`
  const yearHintId = `${uid}-company-year-hint`
  const yearErrId = `${uid}-company-year-err`

  const nameRef = useRef<HTMLInputElement>(null)
  const enRef = useRef<HTMLInputElement>(null)
  const addrRef = useRef<HTMLInputElement>(null)
  const empRef = useRef<HTMLInputElement>(null)
  const yearRef = useRef<HTMLInputElement>(null)
  const savingLockRef = useRef(false)

  const [saveState, setSaveState] = useState<SaveLifecycleState>('idle')
  const [unconnected, setUnconnected] = useState(false)
  const [lockedText, setLockedText] = useState('')
  const [receiptRef, setReceiptRef] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof CompanyProfileDraft, CompanyProfileFieldErrorCode>>>({})

  const resolveFieldErrorText = (field: keyof CompanyProfileDraft): string | null => {
    const code = fieldErrors[field]
    if (!code) return null
    if (field === 'companyName') return t.validation.companyNameRequired
    if (field === 'companyNameEn') return t.validation.companyNameEnTooLong
    if (field === 'registeredAddress') return t.validation.registeredAddressRequired
    if (field === 'employeeCount') return t.validation.employeeCountInvalid
    return t.validation.foundedYearInvalid
  }

  const handleFieldInput = (field: keyof CompanyProfileDraft, value: string) => {
    const nextDraft = { ...draft, [field]: value }
    onDraftChange(nextDraft)
    // 继续编辑任意输入框时立即退出 saved 提示与旧错误提示，避免误报当前修改已保存
    if (saveState === 'saved' || saveState === 'error') {
      setSaveState('idle')
    }
    if (unconnected) {
      setUnconnected(false)
    }
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const copyErrors = { ...prev }
        delete copyErrors[field]
        return copyErrors
      })
    }
  }

  const handleFieldBlur = (field: keyof CompanyProfileDraft) => {
    if (!draft[field]?.trim()) return
    const check = validateCompanyProfileDraft(draft)
    if (!check.ok && check.fieldErrors[field]) {
      setFieldErrors((prev) => ({ ...prev, [field]: check.fieldErrors[field] }))
    }
  }

  const focusFirstInvalid = (errors: Partial<Record<keyof CompanyProfileDraft, CompanyProfileFieldErrorCode>>) => {
    if (errors.companyName) nameRef.current?.focus()
    else if (errors.companyNameEn) enRef.current?.focus()
    else if (errors.registeredAddress) addrRef.current?.focus()
    else if (errors.employeeCount) empRef.current?.focus()
    else if (errors.foundedYear) yearRef.current?.focus()
  }

  const submitCompanyProfile = async () => {
    if (savingLockRef.current || saveState === 'saving') return

    const check = validateCompanyProfileDraft(draft)
    if (!check.ok) {
      setFieldErrors(check.fieldErrors)
      onAnnounce(t.validation.summaryError)
      focusFirstInvalid(check.fieldErrors)
      return
    }

    setFieldErrors({})
    setUnconnected(false)
    savingLockRef.current = true
    setSaveState('saving')

    try {
      const res = await fetch(PROFILE_BRAND_ENDPOINTS.companyProfile, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        cache: 'no-store',
        body: JSON.stringify(check.payload),
      })

      const bodyJson: unknown = await res.json().catch(() => null)

      if (res.status === 403) {
        onForbiddenDetected()
        return
      }

      if (res.status === 404 || res.status === 501) {
        setUnconnected(true)
        setSaveState('error')
        onAnnounce(t.feedback.unconnectedTitle)
        return
      }

      if (!res.ok) {
        setSaveState('error')
        onAnnounce(t.feedback.errorTitle)
        return
      }

      const rawReceipt =
        bodyJson && typeof bodyJson === 'object' && 'receiptId' in bodyJson && typeof (bodyJson as Record<string, unknown>).receiptId === 'string'
          ? String((bodyJson as Record<string, unknown>).receiptId)
          : null
      const safeRef = rawReceipt ? toShortProfileRef(rawReceipt, 'PRF') : null
      setReceiptRef(safeRef ? redactRawUuids(safeRef, 'PRF') : null)
      setLockedText(lockedPagesText(readLockedPages((bodyJson as { lockedPages?: unknown } | null)?.lockedPages), locale))
      const stored = (bodyJson as { profile?: { companyNameEn?: unknown; employeeCount?: unknown; foundedYear?: unknown } } | null)?.profile
      const asText = (value: unknown, typed: string) => (typeof value === 'number' ? String(value) : value === null ? '' : typed)
      if (stored) {
        const english = typeof stored.companyNameEn === 'string' ? { companyNameEn: stored.companyNameEn } : {}
        const next = {
          ...draft,
          ...english,
          employeeCount: asText(stored.employeeCount, draft.employeeCount),
          foundedYear: asText(stored.foundedYear, draft.foundedYear),
        }
        if (next.companyNameEn !== draft.companyNameEn || next.employeeCount !== draft.employeeCount || next.foundedYear !== draft.foundedYear)
          onDraftChange(next)
      }
      setSaveState('saved')
      onAnnounce(t.feedback.savedTitle)
    } catch {
      setSaveState('error')
      onAnnounce(t.feedback.errorTitle)
    } finally {
      savingLockRef.current = false
    }
  }

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submitCompanyProfile()
  }

  const nameErrorText = resolveFieldErrorText('companyName')
  const enErrorText = resolveFieldErrorText('companyNameEn')
  const addrErrorText = resolveFieldErrorText('registeredAddress')
  const empErrorText = resolveFieldErrorText('employeeCount')
  const yearErrorText = resolveFieldErrorText('foundedYear')

  const badgeToneClass =
    saveState === 'saved'
      ? 'border-ok/30 bg-ok-soft text-ok'
      : saveState === 'error'
        ? 'border-danger/30 bg-danger-soft text-danger'
        : saveState === 'saving'
          ? 'border-brand/30 bg-brand-soft text-brand'
          : 'border-line bg-surface-muted text-ink-muted'

  return (
    <section
      data-section="company-profile"
      data-company-save-state={saveState}
      data-company-unconnected={unconnected ? 'true' : undefined}
      aria-labelledby={headingId}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {t.heading}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
        </div>
        <span className={`inline-flex items-center rounded-full border px-3 py-1 type-caption font-medium ${badgeToneClass}`}>
          {unconnected ? copy.common.unconnectedBadge : t.badges[saveState]}
        </span>
      </div>

      <form
        aria-labelledby={headingId}
        action={PROFILE_BRAND_ENDPOINTS.companyProfile}
        method="POST"
        noValidate
        onSubmit={handleFormSubmit}
        className="space-y-4"
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={nameId} className="type-body-strong text-ink">
              {t.fields.companyNameLabel} <span aria-hidden="true">*</span>
            </label>
            <input
              ref={nameRef}
              id={nameId}
              name="companyName"
              type="text"
              required
              maxLength={160}
              autoComplete="organization"
              value={draft.companyName}
              placeholder={t.fields.companyNamePlaceholder}
              aria-invalid={nameErrorText ? 'true' : 'false'}
              aria-describedby={nameErrorText ? `${nameHintId} ${nameErrId}` : nameHintId}
              onChange={(event) => handleFieldInput('companyName', event.target.value)}
              onBlur={() => handleFieldBlur('companyName')}
              className={INPUT_CLASS}
            />
            <p id={nameHintId} className="type-caption text-ink-muted">
              {t.fields.companyNameHint}
            </p>
            {nameErrorText ? (
              <p id={nameErrId} role="alert" className="type-caption font-medium text-danger">
                {nameErrorText}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 scroll-mt-24 flex-col gap-1.5">
            <label htmlFor={enId} className="type-body-strong text-ink">
              {t.fields.companyNameEnLabel}
            </label>
            <input
              ref={enRef}
              id={enId}
              name="companyNameEn"
              type="text"
              lang="en"
              maxLength={160}
              autoComplete="off"
              value={draft.companyNameEn ?? ''}
              aria-invalid={enErrorText ? 'true' : 'false'}
              aria-describedby={enErrorText ? `${enHintId} ${enErrId}` : enHintId}
              onChange={(event) => handleFieldInput('companyNameEn', event.target.value)}
              onBlur={() => handleFieldBlur('companyNameEn')}
              className={`${INPUT_CLASS} scroll-mt-24`}
            />
            <p id={enHintId} className="type-caption text-ink-muted">
              {t.fields.companyNameEnHint}
            </p>
            {enErrorText ? (
              <p id={enErrId} role="alert" className="type-caption font-medium text-danger">
                {enErrorText}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={addrId} className="type-body-strong text-ink">
              {t.fields.registeredAddressLabel} <span aria-hidden="true">*</span>
            </label>
            <input
              ref={addrRef}
              id={addrId}
              name="registeredAddress"
              type="text"
              required
              maxLength={300}
              autoComplete="street-address"
              value={draft.registeredAddress}
              placeholder={t.fields.registeredAddressPlaceholder}
              aria-invalid={addrErrorText ? 'true' : 'false'}
              aria-describedby={[addrHintId, addressCopied ? addrCopiedId : null, addrErrorText ? addrErrId : null].filter(Boolean).join(' ')}
              onChange={(event) => handleFieldInput('registeredAddress', event.target.value)}
              onBlur={() => handleFieldBlur('registeredAddress')}
              className={INPUT_CLASS}
            />
            <p id={addrHintId} className="type-caption text-ink-muted">
              {t.fields.registeredAddressHint}
            </p>
            {addressCopied ? (
              <p id={addrCopiedId} data-address-copied="" className="type-caption text-ink">
                {t.fields.registeredAddressCopied}
              </p>
            ) : null}
            {addrErrorText ? (
              <p id={addrErrId} role="alert" className="type-caption font-medium text-danger">
                {addrErrorText}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={empId} className="type-body-strong text-ink">
              {t.fields.employeeCountLabel}
            </label>
            <input
              ref={empRef}
              id={empId}
              name="employeeCount"
              type="text"
              inputMode="numeric"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={draft.employeeCount}
              placeholder={t.fields.employeeCountPlaceholder}
              aria-invalid={empErrorText ? 'true' : 'false'}
              aria-describedby={empErrorText ? `${empHintId} ${empErrId}` : empHintId}
              onChange={(event) => handleFieldInput('employeeCount', event.target.value)}
              onBlur={() => handleFieldBlur('employeeCount')}
              className={`${INPUT_CLASS} tabular-nums`}
            />
            <p id={empHintId} className="type-caption text-ink-muted">
              {t.fields.employeeCountHint}
            </p>
            {empErrorText ? (
              <p id={empErrId} role="alert" className="type-caption font-medium text-danger">
                {empErrorText}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={yearId} className="type-body-strong text-ink">
              {t.fields.foundedYearLabel}
            </label>
            <input
              ref={yearRef}
              id={yearId}
              name="foundedYear"
              type="text"
              inputMode="numeric"
              maxLength={4}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={draft.foundedYear}
              placeholder={t.fields.foundedYearPlaceholder}
              aria-invalid={yearErrorText ? 'true' : 'false'}
              aria-describedby={yearErrorText ? `${yearHintId} ${yearErrId}` : yearHintId}
              onChange={(event) => handleFieldInput('foundedYear', event.target.value)}
              onBlur={() => handleFieldBlur('foundedYear')}
              className={`${INPUT_CLASS} tabular-nums`}
            />
            <p id={yearHintId} className="type-caption text-ink-muted">
              {t.fields.foundedYearHint}
            </p>
            {yearErrorText ? (
              <p id={yearErrId} role="alert" className="type-caption font-medium text-danger">
                {yearErrorText}
              </p>
            ) : null}
          </div>
        </div>

        {saveState === 'saved' ? (
          <div
            role="status"
            data-company-receipt="saved"
            className="space-y-1 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 type-body text-ink"
          >
            <p className="font-semibold text-ok">{t.feedback.savedTitle}</p>
            {receiptRef ? (
              <p className="type-caption font-mono text-ink-muted">
                {t.feedback.savedReceiptPrefix}
                {receiptRef}
              </p>
            ) : null}
            <p className="type-caption text-ink-muted">{t.feedback.savedDefaultNote}</p>
            {lockedText ? <p data-locked-pages="">{lockedText}</p> : null}
          </div>
        ) : null}

        {saveState === 'error' && unconnected ? (
          <div
            role="alert"
            data-company-error="unconnected"
            className="space-y-2 rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-4 py-3 type-body text-ink"
          >
            <p className="font-semibold text-warn">{t.feedback.unconnectedTitle}</p>
            <p className="type-caption text-ink-muted">{t.feedback.unconnectedDescription}</p>
          </div>
        ) : null}

        {saveState === 'error' && !unconnected ? (
          <div
            role="alert"
            data-company-error="failed"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 type-body text-ink"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-semibold text-danger">{t.feedback.errorTitle}</p>
              <p className="type-caption text-ink-muted">{t.feedback.errorDescription}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              data-action="retry-company-profile"
              className="min-h-11 shrink-0"
              onClick={() => void submitCompanyProfile()}
            >
              {copy.common.retryAction}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
          <Button
            type="submit"
            data-action="save-company-profile"
            disabled={saveState === 'saving'}
            aria-busy={saveState === 'saving' ? 'true' : undefined}
            className="ui-press-primary min-h-11 px-5"
          >
            {saveState === 'saving' ? t.actions.saving : t.actions.save}
          </Button>
        </div>
      </form>
    </section>
  )
}
