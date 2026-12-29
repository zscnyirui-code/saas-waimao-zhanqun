'use client'

import Link from 'next/link'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import type { KybFiled } from '@/server/kyb-filed'
import { clearKybDraft, loadKybDraft, nextRowSeq, saveKybDraft } from './kyb-draft'
import {
  formatFileSize,
  formatUtcDateTime,
  KYB_MAX_LICENSE_FILE_BYTES,
  type LicenseFileCandidate,
  makeShortCode,
  parsePercentageToBasisPoints,
  redactRawUuid,
  type SubmissionFieldName,
  type SubmissionFormValues,
  type SubmissionValidationCode,
  summarizeUboShareholdings,
  TOTAL_UBO_BASIS_POINTS,
  type UboShareholderInput,
  VERIFICATION_COUNTRY_CODES,
  type VerificationMessages,
  validateSubmissionField,
  validateSubmissionForm,
} from './verification-model'

export interface VerificationSubmissionPanelProps {
  readonly copy: VerificationMessages['submission']
  readonly mode: 'initial' | 'supplement' | 'recheck'
  /** called when the server answers that the case is now under review */
  readonly onFiled?: () => void
  /** No top-up has been credited yet, so filing would be refused */
  readonly needsTopup?: boolean
  /** Where this member's typed entries are kept in this browser */
  readonly draftKey?: string
  /** What this workspace filed before; the form starts from it */
  readonly filed?: KybFiled | null
}

type SubmissionFeedbackState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'endpoint_unready' }
  | { readonly kind: 'submit_failed' }
  | { readonly kind: 'topup_required' }
  | { readonly kind: 'controller_required' }
  | { readonly kind: 'encryption_not_configured' }
  | { readonly kind: 'manual_queue'; readonly submissionRef: string; readonly submittedAt: string }

function createEmptyUboRow(seq: number): UboShareholderInput {
  return {
    id: `ubo-row-${seq}`,
    fullName: '',
    nationality: 'CN',
    residenceCountry: 'CN',
    sharePct: '',
    isController: seq === 1,
  }
}

async function readBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

export function VerificationSubmissionPanel({ copy, mode, onFiled, needsTopup = false, draftKey, filed = null }: VerificationSubmissionPanelProps) {
  const rawId = useId()
  const idPrefix = `kyb-sub-${rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'f'}`
  const headingId = `${idPrefix}-heading`

  const nextUboSeqRef = useRef((filed?.ubos.length ?? 1) + 1)
  const submitLockRef = useRef(false)
  const errorSummaryRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const licenseContentRef = useRef<Promise<string> | null>(null)

  const [values, setValues] = useState<SubmissionFormValues>(() => ({
    legalName: filed?.legalName ?? '',
    countryRegion: filed?.countryRegion ?? '',
    registrationNumber: filed?.registrationNumber ?? '',
    legalRepresentative: filed?.legalRepresentative ?? '',
    registeredAddress: filed?.registeredAddress ?? '',
    licenseFile: null,
    uboRows: filed?.ubos.length ? filed.ubos.map((owner, i) => ({ id: `ubo-row-${i + 1}`, ...owner })) : [createEmptyUboRow(1)],
    uboDeclaration: false,
    supplementRemark: '',
  }))

  const [touched, setTouched] = useState<Partial<Record<SubmissionFieldName, boolean>>>({})
  const [errors, setErrors] = useState<Partial<Record<SubmissionFieldName, SubmissionValidationCode>>>({})
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [liveMessage, setLiveMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<SubmissionFeedbackState>({ kind: 'idle' })

  const uboSummary = summarizeUboShareholdings(values.uboRows)

  // What was typed survives a visit to the wallet; see kyb-draft.ts for where and how long
  const restoredRef = useRef(false)
  useEffect(() => {
    if (!draftKey) return
    const kept = loadKybDraft(draftKey)
    if (Object.keys(kept).length > 0) {
      setValues((prev) => ({ ...prev, ...kept, uboRows: kept.uboRows?.length ? kept.uboRows : prev.uboRows }))
      if (kept.uboRows?.length) nextUboSeqRef.current = nextRowSeq(kept.uboRows)
    }
    restoredRef.current = true
  }, [draftKey])

  function keep(next: SubmissionFormValues) {
    if (draftKey && restoredRef.current) saveKybDraft(draftKey, next)
  }

  const sectionHeading = mode === 'supplement' ? copy.supplementTitle : mode === 'recheck' ? copy.recheckTitle : copy.sectionTitle

  function fieldId(field: string): string {
    return `${idPrefix}-${field}`
  }

  function hintId(field: string): string {
    return `${idPrefix}-hint-${field}`
  }

  function errorId(field: string): string {
    return `${idPrefix}-err-${field}`
  }

  function describedBy(field: string, hasHint: boolean, hasError: boolean): string | undefined {
    const ids: string[] = []
    if (hasHint) ids.push(hintId(field))
    if (hasError) ids.push(errorId(field))
    return ids.length > 0 ? ids.join(' ') : undefined
  }

  function updateField<K extends keyof SubmissionFormValues>(key: K, value: SubmissionFormValues[K], validatedField?: SubmissionFieldName) {
    const nextValues: SubmissionFormValues = { ...values, [key]: value }
    setValues(nextValues)
    keep(nextValues)
    if (validatedField) {
      setErrors((prev) => {
        if (!submitAttempted && !touched[validatedField] && !prev[validatedField]) return prev
        const next = { ...prev }
        const code = validateSubmissionField(validatedField, nextValues)
        if (code) next[validatedField] = code
        else delete next[validatedField]
        if (validatedField === 'countryRegion' && (submitAttempted || touched.registrationNumber || prev.registrationNumber)) {
          const regCode = validateSubmissionField('registrationNumber', nextValues)
          if (regCode) next.registrationNumber = regCode
          else delete next.registrationNumber
        }
        return next
      })
    }
  }

  function handleBlur(field: SubmissionFieldName, interacted: boolean) {
    if (!interacted && !submitAttempted) return
    setTouched((prev) => ({ ...prev, [field]: true }))
    const code = validateSubmissionField(field, values)
    setErrors((prev) => {
      const next = { ...prev }
      if (code) next[field] = code
      else delete next[field]
      return next
    })
    if (code) {
      setLiveMessage(copy.validation[code])
    }
  }

  function handleAddUboRow() {
    const seq = nextUboSeqRef.current
    nextUboSeqRef.current += 1
    const nextRows = [...values.uboRows, createEmptyUboRow(seq)]
    updateField('uboRows', nextRows, 'uboRows')
  }

  function handleRemoveUboRow(rowId: string) {
    if (values.uboRows.length <= 1) return
    const nextRows = values.uboRows.filter((row) => row.id !== rowId)
    updateField('uboRows', nextRows, 'uboRows')
  }

  function handleUpdateUboRow(rowId: string, patch: Partial<Omit<UboShareholderInput, 'id'>>) {
    const nextRows = values.uboRows.map((row) => (row.id === rowId ? { ...row, ...patch } : row))
    updateField('uboRows', nextRows, 'uboRows')
  }

  function formatUboAlertText(): string {
    if (uboSummary.status === 'UNDER_100') {
      return copy.ubo.underAlert.replace('{total}', uboSummary.formattedTotal).replace('{delta}', uboSummary.formattedAbsDelta)
    }
    if (uboSummary.status === 'OVER_100') {
      return copy.ubo.overAlert.replace('{total}', uboSummary.formattedTotal).replace('{delta}', uboSummary.formattedAbsDelta)
    }
    return copy.ubo.invalidAlert
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitLockRef.current || submitting) return

    setSubmitAttempted(true)
    const validation = validateSubmissionForm(values)
    setErrors(validation.errors)

    // 合计 !== 10000 基点（100.00%）或任一必填字段不通过时严格阻断提交，零网络请求
    if (!uboSummary.isExactHundredPercent || !validation.valid || !values.licenseFile) {
      queueMicrotask(() => {
        errorSummaryRef.current?.focus()
      })
      return
    }

    submitLockRef.current = true
    setSubmitting(true)
    setFeedback({ kind: 'idle' })

    try {
      const contentBase64 = await licenseContentRef.current
      const uboPayload = values.uboRows.map((row) => {
        const parsed = parsePercentageToBasisPoints(row.sharePct)
        const bps = parsed.ok ? parsed.basisPoints : 0
        return {
          fullName: row.fullName.trim(),
          nationality: row.nationality.trim(),
          residenceCountry: row.residenceCountry.trim(),
          ownershipBasisPoints: bps,
          ownershipPct: Number((bps / 100).toFixed(2)),
          isUbo: bps >= 2500,
          isController: row.isController,
        }
      })

      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (typeof window !== 'undefined' && window.location?.origin) {
        headers.Origin = window.location.origin
      }

      const res = await fetch('/api/merchant/kyb/submissions', {
        method: 'POST',
        headers,
        cache: 'no-store',
        body: JSON.stringify({
          legalName: values.legalName.trim(),
          countryRegion: values.countryRegion.trim(),
          registrationNumber: values.registrationNumber.trim().toUpperCase(),
          legalRepresentative: values.legalRepresentative.trim(),
          registeredAddress: values.registeredAddress.trim(),
          licenseFile: {
            name: values.licenseFile.name,
            size: values.licenseFile.size,
            type: values.licenseFile.type,
            contentBase64,
          },
          ubos: uboPayload,
          totalBasisPoints: TOTAL_UBO_BASIS_POINTS,
          uboDeclaration: true,
          supplementRemark: values.supplementRemark.trim(),
          isSupplement: mode === 'supplement',
          isRecheck: mode === 'recheck',
        }),
      })

      if (res.status === 404 || res.status === 501) {
        setFeedback({ kind: 'endpoint_unready' })
        return
      }

      if (!res.ok) {
        const reason = ((await res.json().catch(() => null)) as { reason?: unknown } | null)?.reason
        setFeedback({
          kind: reason === 'topup_required' || reason === 'controller_required' || reason === 'encryption_not_configured' ? reason : 'submit_failed',
        })
        return
      }

      let rawJson: unknown = null
      try {
        rawJson = await res.json()
      } catch {
        rawJson = null
      }

      const rec = rawJson && typeof rawJson === 'object' ? (rawJson as Record<string, unknown>) : {}
      const rawSubId =
        typeof rec.submissionId === 'string' && rec.submissionId.trim()
          ? rec.submissionId.trim()
          : typeof rec.id === 'string' && rec.id.trim()
            ? rec.id.trim()
            : ''
      const nowIso = new Date().toISOString()
      const rawSubmittedAt = typeof rec.submittedAt === 'string' && rec.submittedAt.trim() ? rec.submittedAt.trim() : nowIso
      const submissionRef = rawSubId ? redactRawUuid(rawSubId, 'SUB') : makeShortCode(rawSubmittedAt, 'SUB')

      if (draftKey) clearKybDraft(draftKey)
      if (rec.status === 'IN_REVIEW') onFiled?.()
      setFeedback({
        kind: 'manual_queue',
        submissionRef,
        submittedAt: formatUtcDateTime(rawSubmittedAt) ?? formatUtcDateTime(nowIso) ?? nowIso,
      })
    } catch {
      setFeedback({ kind: 'submit_failed' })
    } finally {
      submitLockRef.current = false
      setSubmitting(false)
    }
  }

  const errorEntries = Object.entries(errors) as Array<[SubmissionFieldName, SubmissionValidationCode]>

  return (
    <section className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <div className="min-w-0 space-y-1">
        <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {sectionHeading}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.sectionSubtitle}</p>
      </div>

      {needsTopup && feedback.kind !== 'topup_required' ? (
        <div data-kyb-topup-first="" className="space-y-1 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4">
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.receipts.topupFirst}</p>
          <Link href="/wallet" className="inline-flex min-h-11 items-center underline">
            {copy.receipts.goWallet}
          </Link>
        </div>
      ) : null}

      {draftKey ? (
        <p data-kyb-draft-note="" className="type-caption text-ink-muted [overflow-wrap:anywhere]">
          {copy.draftNote}
        </p>
      ) : null}

      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {liveMessage}
      </div>

      {feedback.kind === 'manual_queue' ? (
        <div data-slot="kyb-manual-queue-receipt" role="status" className="space-y-2 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4">
          <p className="type-body-strong text-info [overflow-wrap:anywhere]">{copy.receipts.manualQueueTitle}</p>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.receipts.manualQueueDesc}</p>
          <dl className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="type-caption text-ink-muted">{copy.receipts.submissionRefLabel}</dt>
              <dd className="font-mono type-body-strong text-ink">{feedback.submissionRef}</dd>
            </div>
            <div className="min-w-0">
              <dt className="type-caption text-ink-muted">{copy.receipts.submittedAtLabel}</dt>
              <dd className="type-body text-ink">
                <ReaderTime value={feedback.submittedAt} />
              </dd>
            </div>
          </dl>
        </div>
      ) : null}

      {feedback.kind === 'endpoint_unready' ? (
        <div data-slot="kyb-endpoint-unready" role="alert" className="space-y-1.5 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4">
          <p className="type-body-strong text-warn [overflow-wrap:anywhere]">{copy.receipts.endpointUnreadyTitle}</p>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.receipts.endpointUnreadyDesc}</p>
        </div>
      ) : null}

      {feedback.kind === 'topup_required' || feedback.kind === 'controller_required' ? (
        <div role="alert" className="space-y-1.5 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4">
          <p className="type-body-strong text-warn [overflow-wrap:anywhere]">{copy.receipts.submitFailedTitle}</p>
          <p className="type-body text-ink [overflow-wrap:anywhere]">
            {feedback.kind === 'topup_required' ? copy.receipts.topupRequired : copy.receipts.controllerRequired}
          </p>
          {feedback.kind === 'topup_required' ? (
            <Link href="/wallet" className="inline-flex min-h-11 items-center underline">
              {copy.receipts.goWallet}
            </Link>
          ) : null}
        </div>
      ) : null}

      {feedback.kind === 'encryption_not_configured' ? (
        <div role="alert" className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <p className="type-body-strong text-danger [overflow-wrap:anywhere]">{copy.receipts.submitFailedTitle}</p>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.receipts.encryptionNotConfigured}</p>
        </div>
      ) : null}

      {feedback.kind === 'submit_failed' ? (
        <div data-slot="kyb-submit-error" role="alert" className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <p className="type-body-strong text-danger [overflow-wrap:anywhere]">{copy.receipts.submitFailedTitle}</p>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.receipts.submitFailedDesc}</p>
        </div>
      ) : null}

      {submitAttempted && errorEntries.length > 0 ? (
        <div ref={errorSummaryRef} tabIndex={-1} role="alert" className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <p className="type-body-strong text-danger">{copy.errorSummaryTitle}</p>
          <ul className="list-disc space-y-1 pl-5 type-body text-ink">
            {errorEntries.map(([field, code]) => (
              <li key={field} className="[overflow-wrap:anywhere]">
                {copy.validation[code]}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <form
        data-slot="kyb-submission-form"
        aria-labelledby={headingId}
        method="POST"
        action="/api/merchant/kyb/submissions"
        noValidate
        onSubmit={handleSubmit}
        className="space-y-5"
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* 企业法定全称 */}
          <div className="min-w-0 space-y-1.5">
            <label htmlFor={fieldId('legalName')} className="block type-body-strong text-ink">
              {copy.fields.legalName.label} <span aria-hidden="true">*</span>
            </label>
            <p id={hintId('legalName')} className="type-caption text-ink-muted">
              {copy.fields.legalName.hint}
            </p>
            <input
              id={fieldId('legalName')}
              name="legalName"
              type="text"
              required
              autoComplete="organization"
              value={values.legalName}
              placeholder={copy.fields.legalName.placeholder}
              aria-invalid={errors.legalName ? 'true' : 'false'}
              aria-describedby={describedBy('legalName', true, Boolean(errors.legalName))}
              onChange={(e) => updateField('legalName', e.target.value, 'legalName')}
              onBlur={() => handleBlur('legalName', values.legalName.length > 0)}
              className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
            />
            {errors.legalName ? (
              <p id={errorId('legalName')} className="type-caption font-medium text-danger">
                {copy.validation[errors.legalName]}
              </p>
            ) : null}
          </div>

          {/* 注册国家或地区 */}
          <div className="min-w-0 space-y-1.5">
            <label htmlFor={fieldId('countryRegion')} className="block type-body-strong text-ink">
              {copy.fields.countryRegion.label} <span aria-hidden="true">*</span>
            </label>
            <p id={hintId('countryRegion')} className="type-caption text-ink-muted">
              {copy.fields.countryRegion.hint}
            </p>
            <select
              id={fieldId('countryRegion')}
              name="countryRegion"
              required
              autoComplete="country"
              value={values.countryRegion}
              aria-invalid={errors.countryRegion ? 'true' : 'false'}
              aria-describedby={describedBy('countryRegion', true, Boolean(errors.countryRegion))}
              onChange={(e) => updateField('countryRegion', e.target.value, 'countryRegion')}
              onBlur={() => handleBlur('countryRegion', values.countryRegion.length > 0)}
              className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
            >
              <option value="">{copy.fields.countryRegion.placeholder}</option>
              {VERIFICATION_COUNTRY_CODES.map((code) => (
                <option key={code} value={code}>
                  {copy.countries[code]}
                </option>
              ))}
            </select>
            {errors.countryRegion ? (
              <p id={errorId('countryRegion')} className="type-caption font-medium text-danger">
                {copy.validation[errors.countryRegion]}
              </p>
            ) : null}
          </div>

          {/* 统一社会信用代码 / 商业注册号 */}
          <div className="min-w-0 space-y-1.5">
            <label htmlFor={fieldId('registrationNumber')} className="block type-body-strong text-ink">
              {copy.fields.registrationNumber.label} <span aria-hidden="true">*</span>
            </label>
            <p id={hintId('registrationNumber')} className="type-caption text-ink-muted">
              {copy.fields.registrationNumber.hint}
            </p>
            <input
              id={fieldId('registrationNumber')}
              name="registrationNumber"
              type="text"
              required
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={values.registrationNumber}
              placeholder={copy.fields.registrationNumber.placeholder}
              aria-invalid={errors.registrationNumber ? 'true' : 'false'}
              aria-describedby={describedBy('registrationNumber', true, Boolean(errors.registrationNumber))}
              onChange={(e) => updateField('registrationNumber', e.target.value, 'registrationNumber')}
              onBlur={() => handleBlur('registrationNumber', values.registrationNumber.length > 0)}
              className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-base text-ink"
            />
            {errors.registrationNumber ? (
              <p id={errorId('registrationNumber')} className="type-caption font-medium text-danger">
                {copy.validation[errors.registrationNumber]}
              </p>
            ) : null}
          </div>

          {/* 法定代表人 / 授权董事姓名 */}
          <div className="min-w-0 space-y-1.5">
            <label htmlFor={fieldId('legalRepresentative')} className="block type-body-strong text-ink">
              {copy.fields.legalRepresentative.label} <span aria-hidden="true">*</span>
            </label>
            <p id={hintId('legalRepresentative')} className="type-caption text-ink-muted">
              {copy.fields.legalRepresentative.hint}
            </p>
            <input
              id={fieldId('legalRepresentative')}
              name="legalRepresentative"
              type="text"
              required
              autoComplete="name"
              value={values.legalRepresentative}
              placeholder={copy.fields.legalRepresentative.placeholder}
              aria-invalid={errors.legalRepresentative ? 'true' : 'false'}
              aria-describedby={describedBy('legalRepresentative', true, Boolean(errors.legalRepresentative))}
              onChange={(e) => updateField('legalRepresentative', e.target.value, 'legalRepresentative')}
              onBlur={() => handleBlur('legalRepresentative', values.legalRepresentative.length > 0)}
              className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
            />
            {errors.legalRepresentative ? (
              <p id={errorId('legalRepresentative')} className="type-caption font-medium text-danger">
                {copy.validation[errors.legalRepresentative]}
              </p>
            ) : null}
          </div>
        </div>

        {/* 企业注册地址 */}
        <div className="min-w-0 space-y-1.5">
          <label htmlFor={fieldId('registeredAddress')} className="block type-body-strong text-ink">
            {copy.fields.registeredAddress.label} <span aria-hidden="true">*</span>
          </label>
          <p id={hintId('registeredAddress')} className="type-caption text-ink-muted">
            {copy.fields.registeredAddress.hint}
          </p>
          <textarea
            id={fieldId('registeredAddress')}
            name="registeredAddress"
            rows={2}
            required
            autoComplete="street-address"
            value={values.registeredAddress}
            placeholder={copy.fields.registeredAddress.placeholder}
            aria-invalid={errors.registeredAddress ? 'true' : 'false'}
            aria-describedby={describedBy('registeredAddress', true, Boolean(errors.registeredAddress))}
            onChange={(e) => updateField('registeredAddress', e.target.value, 'registeredAddress')}
            onBlur={() => handleBlur('registeredAddress', values.registeredAddress.length > 0)}
            className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
          />
          {errors.registeredAddress ? (
            <p id={errorId('registeredAddress')} className="type-caption font-medium text-danger">
              {copy.validation[errors.registeredAddress]}
            </p>
          ) : null}
        </div>

        {/* 登记证明文件附件 */}
        <div className="min-w-0 space-y-1.5">
          <label htmlFor={fieldId('licenseFile')} className="block type-body-strong text-ink">
            {copy.fields.licenseFile.label} <span aria-hidden="true">*</span>
          </label>
          <p id={hintId('licenseFile')} className="type-caption text-ink-muted">
            {copy.fields.licenseFile.hint}
          </p>
          <input
            ref={fileInputRef}
            id={fieldId('licenseFile')}
            name="licenseFile"
            type="file"
            required
            accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
            aria-invalid={errors.licenseFile ? 'true' : 'false'}
            aria-describedby={describedBy('licenseFile', true, Boolean(errors.licenseFile))}
            onChange={(e) => {
              const selected = e.target.files?.[0] ?? null
              // 超限的文件过不了下面的校验，不用读
              licenseContentRef.current = selected && selected.size <= KYB_MAX_LICENSE_FILE_BYTES ? readBase64(selected) : null
              const candidate: LicenseFileCandidate | null = selected ? { name: selected.name, size: selected.size, type: selected.type } : null
              setTouched((prev) => ({ ...prev, licenseFile: true }))
              updateField('licenseFile', candidate, 'licenseFile')
            }}
            className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
          />
          {values.licenseFile ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-surface-muted px-3 py-2">
              <span className="min-w-0 flex-1 type-caption text-ink [overflow-wrap:anywhere]">
                {copy.fields.licenseFile.selectedPrefix}
                {values.licenseFile.name} ({formatFileSize(values.licenseFile.size)})
              </span>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (fileInputRef.current) fileInputRef.current.value = ''
                  updateField('licenseFile', null, 'licenseFile')
                }}
                className="min-h-11"
              >
                {copy.fields.licenseFile.clearBtn}
              </Button>
            </div>
          ) : null}
          {errors.licenseFile ? (
            <p id={errorId('licenseFile')} className="type-caption font-medium text-danger">
              {copy.validation[errors.licenseFile]}
            </p>
          ) : null}
        </div>

        {/* 最终受益人（UBO）十进制基点（10000 = 100.00%）精确求和面板 */}
        <fieldset data-slot="ubo-fieldset" className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line p-4">
          <legend className="px-1 type-body-strong text-ink">{copy.ubo.legend}</legend>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.ubo.helper}</p>

          <div className="space-y-4">
            {values.uboRows.map((row, idx) => {
              const rowKey = row.id
              const nameInputId = `${idPrefix}-${rowKey}-name`
              const natSelectId = `${idPrefix}-${rowKey}-nat`
              const resSelectId = `${idPrefix}-${rowKey}-res`
              const pctInputId = `${idPrefix}-${rowKey}-pct`
              const ctrlCheckId = `${idPrefix}-${rowKey}-ctrl`
              const pctParsed = parsePercentageToBasisPoints(row.sharePct)
              const pctHasMalformedInput = row.sharePct.trim().length > 0 && !pctParsed.ok

              return (
                <div
                  key={rowKey}
                  data-slot="ubo-row"
                  className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="type-body-strong text-ink">{copy.ubo.rowTitle.replace('{index}', String(idx + 1))}</h3>
                    {values.uboRows.length > 1 ? (
                      <Button type="button" variant="outline" data-slot="ubo-remove-btn" onClick={() => handleRemoveUboRow(rowKey)} className="min-h-11">
                        {copy.ubo.removeBtn}
                      </Button>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="min-w-0 space-y-1">
                      <label htmlFor={nameInputId} className="block type-caption font-medium text-ink">
                        {copy.ubo.fullNameLabel} <span aria-hidden="true">*</span>
                      </label>
                      <input
                        id={nameInputId}
                        name={`uboFullName_${idx}`}
                        data-ubo-field="fullName"
                        type="text"
                        required
                        value={row.fullName}
                        placeholder={copy.ubo.fullNamePlaceholder}
                        aria-invalid={submitAttempted && row.fullName.trim().length < 2 ? 'true' : 'false'}
                        onChange={(e) => handleUpdateUboRow(rowKey, { fullName: e.target.value })}
                        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
                      />
                    </div>

                    <div className="min-w-0 space-y-1">
                      <label htmlFor={natSelectId} className="block type-caption font-medium text-ink">
                        {copy.ubo.nationalityLabel} <span aria-hidden="true">*</span>
                      </label>
                      <select
                        id={natSelectId}
                        name={`uboNationality_${idx}`}
                        data-ubo-field="nationality"
                        value={row.nationality}
                        aria-invalid="false"
                        onChange={(e) => handleUpdateUboRow(rowKey, { nationality: e.target.value })}
                        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
                      >
                        {VERIFICATION_COUNTRY_CODES.map((code) => (
                          <option key={code} value={code}>
                            {copy.countries[code]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="min-w-0 space-y-1">
                      <label htmlFor={resSelectId} className="block type-caption font-medium text-ink">
                        {copy.ubo.residenceLabel} <span aria-hidden="true">*</span>
                      </label>
                      <select
                        id={resSelectId}
                        name={`uboResidence_${idx}`}
                        data-ubo-field="residenceCountry"
                        value={row.residenceCountry}
                        aria-invalid="false"
                        onChange={(e) => handleUpdateUboRow(rowKey, { residenceCountry: e.target.value })}
                        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
                      >
                        {VERIFICATION_COUNTRY_CODES.map((code) => (
                          <option key={code} value={code}>
                            {copy.countries[code]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="min-w-0 space-y-1">
                      <label htmlFor={pctInputId} className="block type-caption font-medium text-ink">
                        {copy.ubo.sharePctLabel} <span aria-hidden="true">*</span>
                      </label>
                      <input
                        id={pctInputId}
                        name={`uboSharePct_${idx}`}
                        data-ubo-field="sharePct"
                        type="text"
                        inputMode="decimal"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        required
                        value={row.sharePct}
                        placeholder={copy.ubo.sharePctPlaceholder}
                        aria-invalid={pctHasMalformedInput || (submitAttempted && !pctParsed.ok) ? 'true' : 'false'}
                        onChange={(e) => handleUpdateUboRow(rowKey, { sharePct: e.target.value })}
                        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-base text-ink"
                      />
                    </div>
                  </div>

                  <div className="flex min-h-11 items-center gap-2.5">
                    <input
                      id={ctrlCheckId}
                      name={`uboIsController_${idx}`}
                      data-ubo-field="isController"
                      type="checkbox"
                      checked={row.isController}
                      aria-invalid="false"
                      onChange={(e) => handleUpdateUboRow(rowKey, { isController: e.target.checked })}
                      className="size-5 shrink-0 rounded border-line-strong"
                    />
                    <label htmlFor={ctrlCheckId} className="type-body text-ink">
                      {copy.ubo.isControllerLabel}
                    </label>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <Button type="button" variant="outline" data-slot="ubo-add-btn" onClick={handleAddUboRow} className="min-h-11">
              {copy.ubo.addBtn}
            </Button>

            <div data-slot="ubo-sum-summary" className="min-w-0 text-right">
              <p className="type-caption text-ink-muted">{copy.ubo.targetLabel}</p>
              <p className="type-body-strong text-ink">
                {copy.ubo.totalLabel}: <span className="font-mono">{uboSummary.formattedTotal}</span>
                {uboSummary.isExactHundredPercent ? (
                  <span className="ml-2 inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok">
                    {copy.ubo.exactBadge}
                  </span>
                ) : null}
              </p>
            </div>
          </div>

          {!uboSummary.isExactHundredPercent ? (
            <div
              data-slot="ubo-sum-alert"
              role="alert"
              className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-3.5 py-2.5 type-body font-medium text-warn [overflow-wrap:anywhere]"
            >
              {formatUboAlertText()}
            </div>
          ) : null}
        </fieldset>

        {/* 补充说明备注 */}
        <div className="min-w-0 space-y-1.5">
          <label htmlFor={fieldId('supplementRemark')} className="block type-body-strong text-ink">
            {copy.fields.supplementRemark.label}
          </label>
          <p id={hintId('supplementRemark')} className="type-caption text-ink-muted">
            {copy.fields.supplementRemark.hint}
          </p>
          <textarea
            id={fieldId('supplementRemark')}
            name="supplementRemark"
            rows={2}
            maxLength={500}
            value={values.supplementRemark}
            placeholder={copy.fields.supplementRemark.placeholder}
            aria-invalid="false"
            aria-describedby={hintId('supplementRemark')}
            onChange={(e) => updateField('supplementRemark', e.target.value)}
            className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
          />
        </div>

        {/* 合规真实性声明勾选（MWG accessibility：绝不用 <ul> 包裹 checkbox，<label> 紧跟 <input> 之后） */}
        <div className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-3.5">
          <div className="flex min-h-11 items-start gap-3">
            <input
              id={fieldId('uboDeclaration')}
              name="uboDeclaration"
              type="checkbox"
              required
              checked={values.uboDeclaration}
              aria-invalid={errors.uboDeclaration ? 'true' : 'false'}
              aria-describedby={errors.uboDeclaration ? errorId('uboDeclaration') : undefined}
              onChange={(e) => {
                setTouched((prev) => ({ ...prev, uboDeclaration: true }))
                updateField('uboDeclaration', e.target.checked, 'uboDeclaration')
              }}
              className="mt-1 size-5 shrink-0 rounded border-line-strong"
            />
            <label htmlFor={fieldId('uboDeclaration')} className="min-w-0 flex-1 type-body text-ink [overflow-wrap:anywhere]">
              <span className="font-semibold">{copy.fields.uboDeclaration.label}: </span>
              {copy.fields.uboDeclaration.statement}
            </label>
          </div>
          {errors.uboDeclaration ? (
            <p id={errorId('uboDeclaration')} className="type-caption font-medium text-danger">
              {copy.validation[errors.uboDeclaration]}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button type="submit" data-slot="kyb-submit-btn" disabled={!uboSummary.isExactHundredPercent || submitting} className="ui-press-primary min-h-11">
            {submitting ? copy.actions.submittingBtn : mode === 'supplement' ? copy.actions.submitSupplementBtn : copy.actions.submitBtn}
          </Button>
        </div>
      </form>
    </section>
  )
}
