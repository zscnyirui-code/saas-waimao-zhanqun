'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import { certificateStatement } from '@/lib/certificate-service'
import {
  classifyKybHttpError,
  formatFileSize,
  formatUtcDateTime,
  isAllowedCountryCode,
  KYB_CANONICAL_PHASES,
  KYB_COUNTRY_CODES,
  KYB_DRAFT_STORAGE_KEY,
  KYB_ORDERED_FIELDS,
  KYB_TRUST_TIERS,
  type KybCanonicalPhase,
  type KybFieldErrorCode,
  type KybFieldName,
  type KybFormValues,
  type KybHttpErrorCode,
  type KybLicenseFileCandidate,
  type KybResolvedStatus,
  type KybServerContextInput,
  type KybStoredDraft,
  type KybSubmissionPayload,
  type KybSubmissionReceipt,
  type KybTrustTier,
  parseKybStatusPayload,
  validateKybField,
  validateKybForm,
} from './kyb-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

type KybCopy = typeof zhMessages

export interface KybWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly onSubmitMaterials?: (payload: KybSubmissionPayload) => Promise<KybSubmissionReceipt>
  readonly draftStorageKey?: string
  readonly serverContext?: KybServerContextInput | null
  /** certificateServiceConnected() of the server */
  readonly certificateService?: boolean
}

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly errorCode: KybHttpErrorCode }
  | { readonly kind: 'ready'; readonly status: KybResolvedStatus }

type SubmissionFeedback =
  | { readonly kind: 'idle' }
  | { readonly kind: 'draft'; readonly savedAt: string }
  | { readonly kind: 'submitted'; readonly receipt: KybSubmissionReceipt }
  | { readonly kind: 'error' }

const EMPTY_FORM_VALUES: KybFormValues = {
  legalName: '',
  countryRegion: '',
  registrationNumber: '',
  legalRepresentative: '',
  uboDeclaration: false,
  licenseFile: null,
  supplementRemark: '',
}

function readStoredDraft(storageKey: string): KybStoredDraft | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<KybStoredDraft>
    if (!parsed || typeof parsed !== 'object') return null
    const meta =
      parsed.licenseFileMeta &&
      typeof parsed.licenseFileMeta === 'object' &&
      typeof parsed.licenseFileMeta.name === 'string' &&
      typeof parsed.licenseFileMeta.size === 'number' &&
      typeof parsed.licenseFileMeta.type === 'string'
        ? {
            name: parsed.licenseFileMeta.name,
            size: parsed.licenseFileMeta.size,
            type: parsed.licenseFileMeta.type,
          }
        : null
    return {
      legalName: typeof parsed.legalName === 'string' ? parsed.legalName : '',
      countryRegion: typeof parsed.countryRegion === 'string' ? parsed.countryRegion : '',
      registrationNumber: typeof parsed.registrationNumber === 'string' ? parsed.registrationNumber : '',
      legalRepresentative: typeof parsed.legalRepresentative === 'string' ? parsed.legalRepresentative : '',
      uboDeclaration: Boolean(parsed.uboDeclaration),
      licenseFileMeta: meta,
      supplementRemark: typeof parsed.supplementRemark === 'string' ? parsed.supplementRemark : '',
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
    }
  } catch {
    return null
  }
}

function writeStoredDraft(storageKey: string, draft: KybStoredDraft): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(draft))
  } catch {
    // 无痕或存储配额受限时静默降级为内存态草稿回执
  }
}

function removeStoredDraft(storageKey: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(storageKey)
  } catch {
    // 忽略受限存储异常
  }
}

function computeTierStepState(currentTier: KybTrustTier, targetTier: KybTrustTier): 'completed' | 'current' | 'upcoming' {
  const rank: Record<KybTrustTier, number> = { T0: 0, T1: 1, T2: 2 }
  if (rank[targetTier] < rank[currentTier]) return 'completed'
  if (rank[targetTier] === rank[currentTier]) return 'current'
  return 'upcoming'
}

export function KybWorkbench({
  locale,
  onSubmitMaterials,
  draftStorageKey = KYB_DRAFT_STORAGE_KEY,
  serverContext = null,
  certificateService = false,
}: KybWorkbenchProps) {
  const copy: KybCopy = locale === 'en' ? enMessages : zhMessages
  const rawId = useId()
  const idPrefix = `kyb-${rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'form'}`

  const [loadState, setLoadState] = useState<LoadState>({ kind: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [formExpandedInPassivePhase, setFormExpandedInPassivePhase] = useState(false)

  const [initialDraft] = useState<KybStoredDraft | null>(() => readStoredDraft(draftStorageKey))
  const [savedDraftFileMeta, setSavedDraftFileMeta] = useState<KybLicenseFileCandidate | null>(() => initialDraft?.licenseFileMeta ?? null)
  const [values, setValues] = useState<KybFormValues>(() =>
    initialDraft
      ? {
          legalName: initialDraft.legalName,
          countryRegion: initialDraft.countryRegion,
          registrationNumber: initialDraft.registrationNumber,
          legalRepresentative: initialDraft.legalRepresentative,
          uboDeclaration: initialDraft.uboDeclaration,
          licenseFile: null,
          supplementRemark: initialDraft.supplementRemark,
        }
      : EMPTY_FORM_VALUES,
  )

  const [touched, setTouched] = useState<Partial<Record<KybFieldName, boolean>>>({})
  const [errors, setErrors] = useState<Partial<Record<KybFieldName, KybFieldErrorCode>>>({})
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<SubmissionFeedback>({ kind: 'idle' })

  const activeAbortRef = useRef<AbortController | null>(null)
  const submitLockRef = useRef(false)
  const errorSummaryRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const fetchKybStatus = useCallback(async (isBackgroundRefresh: boolean) => {
    activeAbortRef.current?.abort()
    const controller = new AbortController()
    activeAbortRef.current = controller
    const { signal } = controller

    if (isBackgroundRefresh) {
      setRefreshing(true)
    } else {
      setLoadState({ kind: 'loading' })
    }

    try {
      const res = await fetch('/api/merchant/kyb/status', {
        method: 'GET',
        cache: 'no-store',
        signal,
      })
      if (signal.aborted) return

      if (!res.ok) {
        setLoadState({ kind: 'error', errorCode: classifyKybHttpError(res.status) })
        return
      }

      const json: unknown = await res.json()
      if (signal.aborted) return

      const parsed = parseKybStatusPayload(json)
      if (!parsed.ok) {
        setLoadState({ kind: 'error', errorCode: 'external_unavailable' })
        return
      }

      setLoadState({ kind: 'ready', status: parsed.value })
    } catch {
      if (signal.aborted) return
      setLoadState({ kind: 'error', errorCode: 'external_unavailable' })
    } finally {
      if (!signal.aborted) {
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    void fetchKybStatus(false)
    return () => {
      activeAbortRef.current?.abort()
    }
  }, [fetchKybStatus])

  useEffect(() => {
    const stored = readStoredDraft(draftStorageKey)
    if (!stored) return
    setSavedDraftFileMeta(stored.licenseFileMeta)
    setValues((prev) => ({
      legalName: prev.legalName || stored.legalName,
      countryRegion: prev.countryRegion || stored.countryRegion,
      registrationNumber: prev.registrationNumber || stored.registrationNumber,
      legalRepresentative: prev.legalRepresentative || stored.legalRepresentative,
      uboDeclaration: prev.uboDeclaration || stored.uboDeclaration,
      licenseFile: prev.licenseFile,
      supplementRemark: prev.supplementRemark || stored.supplementRemark,
    }))
  }, [draftStorageKey])

  function fieldId(field: KybFieldName): string {
    return `${idPrefix}-field-${field}`
  }

  function fieldHintId(field: KybFieldName): string {
    return `${idPrefix}-hint-${field}`
  }

  function fieldErrorId(field: KybFieldName): string {
    return `${idPrefix}-error-${field}`
  }

  function buildDescribedBy(field: KybFieldName, hasHint: boolean, hasError: boolean): string | undefined {
    const ids: string[] = []
    if (hasHint) ids.push(fieldHintId(field))
    if (hasError) ids.push(fieldErrorId(field))
    return ids.length > 0 ? ids.join(' ') : undefined
  }

  function updateFieldAndRevalidate(nextValues: KybFormValues, changedField: KybFieldName) {
    setValues(nextValues)
    setErrors((prev) => {
      const next = { ...prev }
      if (submitAttempted || touched[changedField] || prev[changedField]) {
        const err = validateKybField(changedField, nextValues)
        if (err) next[changedField] = err
        else delete next[changedField]
      }
      if (changedField === 'countryRegion' && (submitAttempted || touched.registrationNumber || prev.registrationNumber)) {
        const regErr = validateKybField('registrationNumber', nextValues)
        if (regErr) next.registrationNumber = regErr
        else delete next.registrationNumber
      }
      return next
    })
  }

  function handleFieldBlur(field: KybFieldName, hadInteraction: boolean) {
    if (!hadInteraction && !submitAttempted) return
    setTouched((prev) => ({ ...prev, [field]: true }))
    const err = validateKybField(field, values)
    setErrors((prev) => {
      const next = { ...prev }
      if (err) {
        next[field] = err
      } else {
        delete next[field]
      }
      return next
    })
    if (err) {
      const label = copy.form.fields[field].label
      setLiveAnnouncement(`${label}: ${copy.form.validation[err]}`)
    } else {
      setLiveAnnouncement('')
    }
  }

  async function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitLockRef.current) return

    setSubmitAttempted(true)
    const validation = validateKybForm(values)
    setErrors(validation.errors)

    if (!validation.valid) {
      queueMicrotask(() => {
        errorSummaryRef.current?.focus()
      })
      return
    }

    const licenseFile = values.licenseFile
    const countryRegion = values.countryRegion.trim()
    if (!licenseFile || !isAllowedCountryCode(countryRegion)) {
      return
    }

    const nowIso = new Date().toISOString()
    const draftPayload: KybStoredDraft = {
      legalName: values.legalName.trim(),
      countryRegion,
      registrationNumber: values.registrationNumber.trim().toUpperCase(),
      legalRepresentative: values.legalRepresentative.trim(),
      uboDeclaration: true,
      licenseFileMeta: licenseFile,
      supplementRemark: values.supplementRemark.trim(),
      savedAt: nowIso,
    }

    if (!onSubmitMaterials) {
      writeStoredDraft(draftStorageKey, draftPayload)
      setSavedDraftFileMeta(licenseFile)
      setFeedback({ kind: 'draft', savedAt: nowIso })
      return
    }

    submitLockRef.current = true
    setSubmitting(true)
    setFeedback({ kind: 'idle' })

    const activePhase = loadState.kind === 'ready' ? loadState.status.phase : 'NOT_SUBMITTED'
    const submissionPayload: KybSubmissionPayload = {
      legalName: draftPayload.legalName,
      registrationNumber: draftPayload.registrationNumber,
      countryRegion,
      legalRepresentative: draftPayload.legalRepresentative,
      uboDeclaration: true,
      licenseFile,
      supplementRemark: draftPayload.supplementRemark,
      isSupplement: activePhase === 'NEEDS_INFO',
    }

    try {
      const receipt = await onSubmitMaterials(submissionPayload)
      writeStoredDraft(draftStorageKey, draftPayload)
      setSavedDraftFileMeta(licenseFile)
      setFeedback({ kind: 'submitted', receipt })
      setLoadState((prev) => {
        if (prev.kind !== 'ready') return prev
        const nextPhase: KybCanonicalPhase = receipt.nextPhase ?? 'IN_REVIEW'
        return {
          kind: 'ready',
          status: {
            ...prev.status,
            hasCaseRecord: true,
            phase: nextPhase,
          },
        }
      })
    } catch {
      setFeedback({ kind: 'error' })
    } finally {
      submitLockRef.current = false
      setSubmitting(false)
    }
  }

  function handleClearDraft() {
    removeStoredDraft(draftStorageKey)
    setSavedDraftFileMeta(null)
    setValues(EMPTY_FORM_VALUES)
    setTouched({})
    setErrors({})
    setSubmitAttempted(false)
    setFeedback({ kind: 'idle' })
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  function handleClearLicenseFile() {
    const nextValues: KybFormValues = { ...values, licenseFile: null }
    setValues(nextValues)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
    if (submitAttempted || touched.licenseFile) {
      const err = validateKybField('licenseFile', nextValues)
      setErrors((prev) => (err ? { ...prev, licenseFile: err } : prev))
    }
  }

  if (loadState.kind === 'loading') {
    return (
      <section
        data-kyb-state="loading"
        aria-busy="true"
        role="status"
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-2">
          <p className="type-h3 text-ink">{copy.loading.title}</p>
          <p className="type-caption text-ink-muted">{copy.loading.subtitle}</p>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <SkeletonCard lines={3} label={copy.loading.title} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.loading.title} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.loading.title} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <div className="space-y-3">
          <SkeletonLine className="h-5 w-52 max-w-full motion-reduce:animate-none" />
          <SkeletonCard lines={5} label={copy.loading.title} className="min-w-0 motion-reduce:animate-none" />
        </div>
      </section>
    )
  }

  if (loadState.kind === 'error') {
    const { errorCode } = loadState
    const errTitle =
      errorCode === 'unauthenticated' ? copy.errors.unauthenticatedTitle : errorCode === 'forbidden' ? copy.errors.forbiddenTitle : copy.errors.unavailableTitle
    const errDesc =
      errorCode === 'unauthenticated' ? copy.errors.unauthenticatedDesc : errorCode === 'forbidden' ? copy.errors.forbiddenDesc : copy.errors.unavailableDesc

    return (
      <section
        role="alert"
        data-kyb-state="error"
        data-error-code={errorCode}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/40 bg-danger-soft p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1.5">
          <h2 className="type-h2 text-danger [overflow-wrap:anywhere]">{errTitle}</h2>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{errDesc}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button type="button" data-action="retry-load" className="min-h-11" onClick={() => void fetchKybStatus(false)}>
            {copy.errors.retryCta}
          </Button>
          {errorCode === 'unauthenticated' ? (
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/login">{copy.errors.signInCta}</Link>
            </Button>
          ) : null}
        </div>
      </section>
    )
  }

  const rawResolved = loadState.status
  const itemLabels: Readonly<Record<string, string>> = copy.supplementItemLabels
  const serverRequestedItems = (serverContext?.merchantRequest?.items ?? []).map((code) =>
    Object.hasOwn(itemLabels, code) ? (itemLabels[code] as string) : code,
  )
  const resolved: KybResolvedStatus = serverContext
    ? {
        ...rawResolved,
        trustTier: serverContext.trustTier,
        supplementNote: rawResolved.supplementNote ?? (rawResolved.phase === 'NEEDS_INFO' ? (serverContext.merchantRequest?.note ?? null) : null),
        requiredItems: rawResolved.requiredItems.length > 0 ? rawResolved.requiredItems : rawResolved.phase === 'NEEDS_INFO' ? serverRequestedItems : [],
        submittedSnapshot: rawResolved.submittedSnapshot ?? serverContext.submittedSnapshot,
      }
    : rawResolved
  const rejectionReviewerNote = resolved.phase === 'REJECTED' ? (serverContext?.merchantRequest?.note ?? null) : null
  const activeErrorFields = KYB_ORDERED_FIELDS.filter((field) => Boolean(errors[field]))
  const showErrorSummary = submitAttempted && activeErrorFields.length > 0
  const isPassivePhase = resolved.phase === 'APPROVED' || resolved.phase === 'IN_REVIEW'
  const showMaterialsForm = !isPassivePhase || formExpandedInPassivePhase || feedback.kind !== 'idle'
  const formattedNextReview = formatUtcDateTime(resolved.nextReviewAt)
  const hasAnyDraftContent =
    Boolean(savedDraftFileMeta) ||
    Boolean(values.legalName.trim()) ||
    Boolean(values.registrationNumber.trim()) ||
    Boolean(values.countryRegion) ||
    Boolean(values.legalRepresentative.trim()) ||
    Boolean(values.supplementRemark.trim())

  const countryDisplay = values.countryRegion && isAllowedCountryCode(values.countryRegion) ? copy.form.countries[values.countryRegion] : ''
  const draftCountryAndRep = [countryDisplay, values.legalRepresentative.trim()].filter(Boolean).join(' · ')
  const draftLicenseSummary = values.licenseFile
    ? `${values.licenseFile.name} (${formatFileSize(values.licenseFile.size)})`
    : savedDraftFileMeta
      ? `${savedDraftFileMeta.name} (${formatFileSize(savedDraftFileMeta.size)})`
      : ''

  const serverCountryAndRep = [resolved.submittedSnapshot?.countryRegion, resolved.submittedSnapshot?.legalRepresentative].filter(Boolean).join(' · ')

  const primaryActionLabel = submitting
    ? copy.form.actions.submittingBtn
    : !onSubmitMaterials
      ? copy.form.actions.preflightSaveBtn
      : resolved.phase === 'NEEDS_INFO'
        ? copy.form.actions.submitSupplementBtn
        : copy.form.actions.submitBtn

  return (
    <div data-kyb-state="ready" data-trust-tier={resolved.trustTier} data-active-phase={resolved.phase} className="min-w-0 space-y-6">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      {/* 1. 企业信任等级进阶进度（T0 -> T1 -> T2） */}
      <section
        data-section="trust-tiers"
        aria-labelledby={`${idPrefix}-tiers-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={`${idPrefix}-tiers-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
                {copy.tiers.sectionTitle}
              </h2>
              <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-semibold text-brand">
                {copy.tiers.currentBadgeLabel}: {resolved.trustTier}
              </span>
            </div>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.tiers.sectionSubtitle}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-action="refresh-status"
            className="min-h-11"
            disabled={refreshing}
            aria-busy={refreshing ? 'true' : undefined}
            onClick={() => void fetchKybStatus(true)}
          >
            {refreshing ? copy.tiers.refreshingBtn : copy.tiers.refreshBtn}
          </Button>
        </div>

        <ol className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {KYB_TRUST_TIERS.map((tierCode) => {
            const tierItem = copy.tiers.items[tierCode]
            const stepState = computeTierStepState(resolved.trustTier, tierCode)
            const cardTone =
              stepState === 'current' ? 'border-brand bg-brand-soft/40' : stepState === 'completed' ? 'border-ok/40 bg-ok-soft/40' : 'border-line bg-canvas'
            const badgeTone =
              stepState === 'current' ? 'bg-brand text-on-brand' : stepState === 'completed' ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'
            const stateLabel =
              stepState === 'current' ? copy.tiers.stateCurrent : stepState === 'completed' ? copy.tiers.stateCompleted : copy.tiers.stateUpcoming

            return (
              <li
                key={tierCode}
                data-tier-step={tierCode}
                data-tier-state={stepState}
                aria-current={stepState === 'current' ? 'step' : undefined}
                className={`min-w-0 space-y-2 rounded-[var(--radius-control)] border p-4 ${cardTone}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold tracking-wide text-ink">{tierItem.code}</span>
                  <span className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${badgeTone}`}>{stateLabel}</span>
                </div>
                <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{tierItem.name}</h3>
                <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{tierItem.desc}</p>
              </li>
            )
          })}
        </ol>
      </section>

      {/* 2. 当前审核状态矩阵与阶段专属提示 */}
      <section
        data-section="status-matrix"
        aria-labelledby={`${idPrefix}-matrix-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 id={`${idPrefix}-matrix-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.matrix.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.matrix.sectionSubtitle}</p>
          {!resolved.hasCaseRecord ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.matrix.noRecordHint}</p> : null}
        </div>

        <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {KYB_CANONICAL_PHASES.map((phaseKey) => {
            const isActive = resolved.phase === phaseKey
            const phaseCopy = copy.matrix.phases[phaseKey]
            const activeStyle =
              phaseKey === 'APPROVED'
                ? 'border-ok/40 bg-ok-soft'
                : phaseKey === 'NEEDS_INFO'
                  ? 'border-warn/40 bg-warn-soft'
                  : phaseKey === 'REJECTED'
                    ? 'border-danger/40 bg-danger-soft'
                    : phaseKey === 'IN_REVIEW'
                      ? 'border-info/40 bg-info-soft'
                      : 'border-brand bg-brand-soft/50'

            return (
              <li
                key={phaseKey}
                data-phase-item={phaseKey}
                data-phase-active={isActive ? 'true' : 'false'}
                aria-current={isActive ? 'step' : undefined}
                className={`min-w-0 space-y-1.5 rounded-[var(--radius-control)] border p-3.5 ${isActive ? activeStyle : 'border-line bg-canvas'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{phaseCopy.label}</span>
                  <span
                    className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                      isActive ? 'bg-surface text-ink' : 'bg-surface-muted text-ink-subtle'
                    }`}
                  >
                    {isActive ? copy.matrix.activeTag : copy.matrix.inactiveTag}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{phaseCopy.summary}</p>
              </li>
            )
          })}
        </ol>

        {resolved.reviewRound !== null || formattedNextReview ? (
          <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
            {resolved.reviewRound !== null ? (
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.matrix.reviewRoundLabel}</dt>
                <dd className="mt-0.5 text-sm font-semibold tabular-nums text-ink">{resolved.reviewRound}</dd>
              </div>
            ) : null}
            {formattedNextReview ? (
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.matrix.nextReviewAtLabel}</dt>
                <dd className="mt-0.5 text-sm font-semibold tabular-nums text-ink [overflow-wrap:anywhere]">
                  <ReaderTime value={formattedNextReview} />
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        {/* 已通过态（APPROVED / T1）：深链引导前往 /site/domains 绑定自定义域名 */}
        {resolved.phase === 'APPROVED' ? (
          <div data-kyb-approved-callout="true" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-ok/40 bg-ok-soft p-4">
            <div className="min-w-0 space-y-1">
              <h3 className="text-base font-semibold text-ok [overflow-wrap:anywhere]">{copy.callouts.approvedTitle}</h3>
              <p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
                {`${copy.callouts.approvedDesc}${locale === 'en' ? ' ' : ''}${certificateStatement(certificateService, locale)}`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button asChild className="min-h-11">
                <Link href="/site/domains" data-action="go-custom-domains">
                  {copy.callouts.goCustomDomainsCta}
                </Link>
              </Button>
              <Button
                type="button"
                variant="outline"
                data-action="toggle-preflight-form"
                className="min-h-11"
                aria-expanded={showMaterialsForm}
                onClick={() => setFormExpandedInPassivePhase((prev) => !prev)}
              >
                {showMaterialsForm ? copy.callouts.toggleFormClose : copy.callouts.toggleFormOpen}
              </Button>
            </div>
          </div>
        ) : null}

        {/* 审核中态（IN_REVIEW） */}
        {resolved.phase === 'IN_REVIEW' ? (
          <div data-kyb-in-review-callout="true" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-info/40 bg-info-soft p-4">
            <div className="min-w-0 space-y-1">
              <h3 className="text-base font-semibold text-info [overflow-wrap:anywhere]">{copy.callouts.inReviewTitle}</h3>
              <p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.callouts.inReviewDesc}</p>
              {resolved.appealUsed ? (
                <p data-kyb-appeal-in-review="true" className="text-xs font-semibold text-info [overflow-wrap:anywhere]">
                  {copy.callouts.appealInReviewNotice}
                </p>
              ) : null}
              {resolved.reviewRound !== null ? (
                <p className="text-xs font-medium text-ink-muted">
                  {copy.matrix.reviewRoundLabel}: <span className="tabular-nums">{resolved.reviewRound}</span>
                  <ReaderTime value={formattedNextReview ? ` · ${copy.matrix.nextReviewAtLabel}: ${formattedNextReview}` : ''} />
                </p>
              ) : null}
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                data-action="toggle-preflight-form"
                className="min-h-11"
                aria-expanded={showMaterialsForm}
                onClick={() => setFormExpandedInPassivePhase((prev) => !prev)}
              >
                {showMaterialsForm ? copy.callouts.toggleFormClose : copy.callouts.toggleFormOpen}
              </Button>
            </div>
          </div>
        ) : null}

        {/* 补件态（NEEDS_INFO / NEEDS_MORE_INFO / ACTION_REQUIRED）：高亮补件说明与已提交项对照 */}
        {resolved.phase === 'NEEDS_INFO' ? (
          <div data-kyb-supplement-callout="true" className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4">
            <div className="min-w-0 space-y-1.5">
              <h3 className="text-base font-semibold text-warn [overflow-wrap:anywhere]">{copy.callouts.supplementTitle}</h3>
              {resolved.supplementNote ? (
                <div className="min-w-0 rounded-[var(--radius-control)] border border-warn/40 bg-surface p-3">
                  <p className="text-xs font-semibold text-warn">{copy.callouts.supplementOperatorLabel}</p>
                  <p className="mt-1 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{resolved.supplementNote}</p>
                </div>
              ) : (
                <p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.callouts.supplementDefaultNote}</p>
              )}

              {resolved.requiredItems.length > 0 ? (
                <div className="min-w-0 space-y-1 pt-1">
                  <p className="text-xs font-semibold text-warn">{copy.callouts.supplementItemsLabel}</p>
                  <ul className="list-inside list-disc space-y-1 text-xs text-ink">
                    {resolved.requiredItems.map((item) => (
                      <li key={item} className="[overflow-wrap:anywhere]">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>

            <div data-kyb-submitted-comparison="true" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
              <div className="min-w-0 space-y-0.5">
                <h4 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{copy.comparison.title}</h4>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.comparison.subtitle}</p>
              </div>
              <div className="min-w-0 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <caption className="sr-only">{copy.comparison.title}</caption>
                  <thead>
                    <tr className="border-b border-line bg-surface-muted">
                      <th scope="col" className="px-3 py-2 font-semibold text-ink-muted">
                        {copy.comparison.colItem}
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold text-ink-muted">
                        {copy.comparison.colServer}
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold text-ink-muted">
                        {copy.comparison.colDraft}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    <tr>
                      <th scope="row" className="px-3 py-2.5 font-medium text-ink [overflow-wrap:anywhere]">
                        {copy.comparison.rows.legalName}
                      </th>
                      <td className="px-3 py-2.5 text-ink-muted [overflow-wrap:anywhere]">
                        {resolved.submittedSnapshot?.legalName ?? copy.comparison.serverNotProvided}
                      </td>
                      <td className="px-3 py-2.5 text-ink [overflow-wrap:anywhere]">{values.legalName.trim() || copy.comparison.draftEmpty}</td>
                    </tr>
                    <tr>
                      <th scope="row" className="px-3 py-2.5 font-medium text-ink [overflow-wrap:anywhere]">
                        {copy.comparison.rows.registrationNumber}
                      </th>
                      <td className="px-3 py-2.5 text-ink-muted [overflow-wrap:anywhere]">
                        {resolved.submittedSnapshot?.registrationNumber ?? copy.comparison.serverNotProvided}
                      </td>
                      <td className="px-3 py-2.5 text-ink [overflow-wrap:anywhere]">
                        {values.registrationNumber.trim().toUpperCase() || copy.comparison.draftEmpty}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row" className="px-3 py-2.5 font-medium text-ink [overflow-wrap:anywhere]">
                        {copy.comparison.rows.countryAndRep}
                      </th>
                      <td className="px-3 py-2.5 text-ink-muted [overflow-wrap:anywhere]">{serverCountryAndRep || copy.comparison.serverNotProvided}</td>
                      <td className="px-3 py-2.5 text-ink [overflow-wrap:anywhere]">
                        {draftCountryAndRep
                          ? `${draftCountryAndRep} (${values.uboDeclaration ? copy.comparison.uboConfirmed : copy.comparison.uboUnconfirmed})`
                          : copy.comparison.draftEmpty}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row" className="px-3 py-2.5 font-medium text-ink [overflow-wrap:anywhere]">
                        {copy.comparison.rows.licenseFile}
                      </th>
                      <td className="px-3 py-2.5 text-ink-muted [overflow-wrap:anywhere]">
                        {resolved.submittedSnapshot?.licenseFileName ?? copy.comparison.serverNotProvided}
                      </td>
                      <td className="px-3 py-2.5 text-ink [overflow-wrap:anywhere]">{draftLicenseSummary || copy.comparison.draftEmpty}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}

        {/* 已驳回态（REJECTED） */}
        {resolved.phase === 'REJECTED' ? (
          <div data-kyb-rejected-callout="true" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-4">
            <div className="min-w-0 space-y-1.5">
              <h3 className="text-base font-semibold text-danger [overflow-wrap:anywhere]">{copy.callouts.rejectedTitle}</h3>
              {rejectionReviewerNote ? (
                <div className="min-w-0 rounded-[var(--radius-control)] border border-danger/40 bg-surface p-3">
                  <p className="text-xs font-semibold text-danger">{copy.callouts.rejectedNoteLabel}</p>
                  <p className="mt-1 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{rejectionReviewerNote}</p>
                </div>
              ) : null}
              <p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
                {resolved.appealUsed ? copy.callouts.rejectedAppealExhausted : copy.callouts.rejectedAppealAvailable}
              </p>
            </div>
            {!resolved.appealUsed ? (
              <div>
                <Button asChild variant="outline" className="min-h-11">
                  <Link href="/settings/verification">{copy.callouts.openVerificationAppealCta}</Link>
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* 3. 企业材料预检与提交 / 补件表单 */}
      {serverContext && !onSubmitMaterials ? (
        // one form only: the one that files the case. This page shows its state.
        showMaterialsForm ? (
          <Link href="/settings/verification" className="inline-flex min-h-11 items-center text-sm font-semibold text-ink underline underline-offset-2">
            {copy.degraded.submitLink}
          </Link>
        ) : null
      ) : showMaterialsForm ? (
        <section
          data-section="materials-form"
          aria-labelledby={`${idPrefix}-form-heading`}
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 space-y-1">
            <h2 id={`${idPrefix}-form-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {resolved.phase === 'NEEDS_INFO' ? copy.form.supplementSectionTitle : copy.form.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.form.sectionSubtitle}</p>
          </div>

          {/* 外部筛查服务未接入时诚实展示降级说明 */}
          {!onSubmitMaterials ? (
            <div data-b011-degraded="true" className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4">
              <h3 className="text-sm font-semibold text-warn [overflow-wrap:anywhere]">{copy.degraded.title}</h3>
              <p className="text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.degraded.desc}</p>
              <Link href="/settings/verification" className="inline-flex min-h-11 items-center text-sm font-semibold text-ink underline underline-offset-2">
                {copy.degraded.submitLink}
              </Link>
            </div>
          ) : null}

          {/* 可访问错误汇总（role="alert"） */}
          {showErrorSummary ? (
            <div
              ref={errorSummaryRef}
              role="alert"
              tabIndex={-1}
              data-kyb-error-summary="true"
              className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-4"
            >
              <p className="text-sm font-semibold text-danger [overflow-wrap:anywhere]">{copy.form.errorSummaryTitle}</p>
              <ul className="list-inside list-disc space-y-1 text-xs text-danger">
                {activeErrorFields.map((field) => {
                  const errCode = errors[field]
                  if (!errCode) return null
                  return (
                    <li key={field} className="[overflow-wrap:anywhere]">
                      <a
                        href={`#${fieldId(field)}`}
                        className="underline underline-offset-2 hover:text-ink"
                        onClick={(e) => {
                          e.preventDefault()
                          document.getElementById(fieldId(field))?.focus()
                        }}
                      >
                        {copy.form.fields[field].label}: {copy.form.validation[errCode]}
                      </a>
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}

          {/* 提交回执与诚实本地预检草稿回执 */}
          {feedback.kind === 'draft' ? (
            <div
              role="status"
              data-submission-mode="local-preflight-draft"
              className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-info/40 bg-info-soft p-4"
            >
              <h3 className="text-sm font-semibold text-info [overflow-wrap:anywhere]">{copy.form.receipts.draftSavedTitle}</h3>
              <p className="text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.form.receipts.draftSavedDesc}</p>
              <p className="text-xs text-ink-muted">
                {copy.form.receipts.draftSavedTimeLabel}: <ReaderTime value={formatUtcDateTime(feedback.savedAt) ?? feedback.savedAt} />
              </p>
            </div>
          ) : null}

          {feedback.kind === 'submitted' ? (
            <div
              role="status"
              data-submission-mode="submitted"
              className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-ok/40 bg-ok-soft p-4"
            >
              <h3 className="text-sm font-semibold text-ok [overflow-wrap:anywhere]">{copy.form.receipts.submittedTitle}</h3>
              <p className="text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.form.receipts.submittedDesc}</p>
              <p className="text-xs font-medium text-ink [overflow-wrap:anywhere]">
                {copy.form.receipts.submissionIdLabel}: <span className="tabular-nums">{feedback.receipt.submissionId}</span>
                {' · '}
                {copy.form.receipts.submittedAtLabel}:{' '}
                <span className="tabular-nums">
                  <ReaderTime value={formatUtcDateTime(feedback.receipt.submittedAt) ?? feedback.receipt.submittedAt} />
                </span>
              </p>
            </div>
          ) : null}

          {feedback.kind === 'error' ? (
            <div
              role="alert"
              data-submission-error="true"
              className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-4"
            >
              <h3 className="text-sm font-semibold text-danger [overflow-wrap:anywhere]">{copy.form.receipts.submitFailedTitle}</h3>
              <p className="text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.form.receipts.submitFailedDesc}</p>
            </div>
          ) : null}

          <form method="post" noValidate aria-labelledby={`${idPrefix}-form-heading`} className="min-w-0 space-y-5" onSubmit={handleFormSubmit}>
            {/* 企业法定全称 */}
            <div className="min-w-0 space-y-1.5">
              <label htmlFor={fieldId('legalName')} className="block text-sm font-medium text-ink">
                {copy.form.fields.legalName.label}{' '}
                <span aria-hidden="true" className="text-danger">
                  *
                </span>
              </label>
              <p id={fieldHintId('legalName')} className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                {copy.form.fields.legalName.hint}
              </p>
              <input
                id={fieldId('legalName')}
                name="legalName"
                type="text"
                required
                maxLength={200}
                autoComplete="organization"
                value={values.legalName}
                placeholder={copy.form.fields.legalName.placeholder}
                aria-invalid={errors.legalName ? 'true' : 'false'}
                aria-describedby={buildDescribedBy('legalName', true, Boolean(errors.legalName))}
                className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3.5 py-2.5 text-base text-ink placeholder:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                  errors.legalName ? 'border-danger' : 'border-line-strong'
                }`}
                onChange={(e) => updateFieldAndRevalidate({ ...values, legalName: e.currentTarget.value }, 'legalName')}
                onBlur={() => handleFieldBlur('legalName', values.legalName.length > 0)}
              />
              {errors.legalName ? (
                <p id={fieldErrorId('legalName')} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {copy.form.validation[errors.legalName]}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* 注册国家 / 地区 */}
              <div className="min-w-0 space-y-1.5">
                <label htmlFor={fieldId('countryRegion')} className="block text-sm font-medium text-ink">
                  {copy.form.fields.countryRegion.label}{' '}
                  <span aria-hidden="true" className="text-danger">
                    *
                  </span>
                </label>
                <p id={fieldHintId('countryRegion')} className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.form.fields.countryRegion.hint}
                </p>
                <select
                  id={fieldId('countryRegion')}
                  name="countryRegion"
                  required
                  autoComplete="country"
                  value={values.countryRegion}
                  aria-invalid={errors.countryRegion ? 'true' : 'false'}
                  aria-describedby={buildDescribedBy('countryRegion', true, Boolean(errors.countryRegion))}
                  className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3.5 py-2.5 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                    errors.countryRegion ? 'border-danger' : 'border-line-strong'
                  }`}
                  onChange={(e) => updateFieldAndRevalidate({ ...values, countryRegion: e.currentTarget.value }, 'countryRegion')}
                  onBlur={() => handleFieldBlur('countryRegion', values.countryRegion.length > 0)}
                >
                  <option value="">{copy.form.fields.countryRegion.placeholder}</option>
                  {KYB_COUNTRY_CODES.map((code) => (
                    <option key={code} value={code}>
                      {copy.form.countries[code]}
                    </option>
                  ))}
                </select>
                {errors.countryRegion ? (
                  <p id={fieldErrorId('countryRegion')} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                    {copy.form.validation[errors.countryRegion]}
                  </p>
                ) : null}
              </div>

              {/* 统一社会信用代码 / 注册号 */}
              <div className="min-w-0 space-y-1.5">
                <label htmlFor={fieldId('registrationNumber')} className="block text-sm font-medium text-ink">
                  {copy.form.fields.registrationNumber.label}{' '}
                  <span aria-hidden="true" className="text-danger">
                    *
                  </span>
                </label>
                <p id={fieldHintId('registrationNumber')} className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.form.fields.registrationNumber.hint}
                </p>
                <input
                  id={fieldId('registrationNumber')}
                  name="registrationNumber"
                  type="text"
                  required
                  maxLength={32}
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={values.registrationNumber}
                  placeholder={copy.form.fields.registrationNumber.placeholder}
                  aria-invalid={errors.registrationNumber ? 'true' : 'false'}
                  aria-describedby={buildDescribedBy('registrationNumber', true, Boolean(errors.registrationNumber))}
                  className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3.5 py-2.5 font-mono text-base text-ink placeholder:font-sans placeholder:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                    errors.registrationNumber ? 'border-danger' : 'border-line-strong'
                  }`}
                  onChange={(e) => updateFieldAndRevalidate({ ...values, registrationNumber: e.currentTarget.value }, 'registrationNumber')}
                  onBlur={() => handleFieldBlur('registrationNumber', values.registrationNumber.length > 0)}
                />
                {errors.registrationNumber ? (
                  <p id={fieldErrorId('registrationNumber')} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                    {copy.form.validation[errors.registrationNumber]}
                  </p>
                ) : null}
              </div>
            </div>

            {/* 法定代表人 / 授权董事姓名 */}
            <div className="min-w-0 space-y-1.5">
              <label htmlFor={fieldId('legalRepresentative')} className="block text-sm font-medium text-ink">
                {copy.form.fields.legalRepresentative.label}{' '}
                <span aria-hidden="true" className="text-danger">
                  *
                </span>
              </label>
              <p id={fieldHintId('legalRepresentative')} className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                {copy.form.fields.legalRepresentative.hint}
              </p>
              <input
                id={fieldId('legalRepresentative')}
                name="legalRepresentative"
                type="text"
                required
                maxLength={100}
                autoComplete="name"
                value={values.legalRepresentative}
                placeholder={copy.form.fields.legalRepresentative.placeholder}
                aria-invalid={errors.legalRepresentative ? 'true' : 'false'}
                aria-describedby={buildDescribedBy('legalRepresentative', true, Boolean(errors.legalRepresentative))}
                className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3.5 py-2.5 text-base text-ink placeholder:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                  errors.legalRepresentative ? 'border-danger' : 'border-line-strong'
                }`}
                onChange={(e) => updateFieldAndRevalidate({ ...values, legalRepresentative: e.currentTarget.value }, 'legalRepresentative')}
                onBlur={() => handleFieldBlur('legalRepresentative', values.legalRepresentative.length > 0)}
              />
              {errors.legalRepresentative ? (
                <p id={fieldErrorId('legalRepresentative')} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {copy.form.validation[errors.legalRepresentative]}
                </p>
              ) : null}
            </div>

            {/* 营业执照附件上传与校验（PDF/JPG/PNG，<=10MB） */}
            <div className="min-w-0 space-y-1.5">
              <label htmlFor={fieldId('licenseFile')} className="block text-sm font-medium text-ink">
                {copy.form.fields.licenseFile.label}{' '}
                <span aria-hidden="true" className="text-danger">
                  *
                </span>
              </label>
              <p id={fieldHintId('licenseFile')} className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                {copy.form.fields.licenseFile.hint}
              </p>
              <input
                ref={fileInputRef}
                id={fieldId('licenseFile')}
                name="licenseFile"
                type="file"
                required
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                aria-invalid={errors.licenseFile ? 'true' : 'false'}
                aria-describedby={buildDescribedBy('licenseFile', true, Boolean(errors.licenseFile))}
                className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-canvas px-3 py-2 text-sm text-ink file:mr-3 file:rounded-[var(--radius-control)] file:border-0 file:bg-brand-soft file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                  errors.licenseFile ? 'border-danger' : 'border-line-strong'
                }`}
                onChange={(e) => {
                  const chosen = e.currentTarget.files?.[0] ?? null
                  const candidate: KybLicenseFileCandidate | null = chosen ? { name: chosen.name, size: chosen.size, type: chosen.type } : null
                  const nextValues: KybFormValues = { ...values, licenseFile: candidate }
                  setTouched((prev) => ({ ...prev, licenseFile: true }))
                  setValues(nextValues)
                  const err = validateKybField('licenseFile', nextValues)
                  setErrors((prev) => {
                    const next = { ...prev }
                    if (err) next.licenseFile = err
                    else delete next.licenseFile
                    return next
                  })
                }}
              />
              {values.licenseFile ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
                  <p className="min-w-0 flex-1 text-xs text-ink [overflow-wrap:anywhere]">
                    {copy.form.fields.licenseFile.selectedPrefix}
                    <span className="font-medium">{values.licenseFile.name}</span> ({formatFileSize(values.licenseFile.size)})
                  </p>
                  <Button type="button" variant="outline" size="sm" data-action="clear-license-file" className="min-h-11" onClick={handleClearLicenseFile}>
                    {copy.form.fields.licenseFile.clearFileBtn}
                  </Button>
                </div>
              ) : savedDraftFileMeta ? (
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.form.fields.licenseFile.savedDraftFileHint}
                  <span className="font-medium text-ink">{savedDraftFileMeta.name}</span> ({formatFileSize(savedDraftFileMeta.size)})
                </p>
              ) : null}
              {errors.licenseFile ? (
                <p id={fieldErrorId('licenseFile')} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {copy.form.validation[errors.licenseFile]}
                </p>
              ) : null}
            </div>

            {/* 法定代表人与受益人合规声明 */}
            <fieldset className="min-w-0 space-y-1.5">
              <legend className="text-sm font-medium text-ink">
                {copy.form.fields.uboDeclaration.label}{' '}
                <span aria-hidden="true" className="text-danger">
                  *
                </span>
              </legend>
              <label
                htmlFor={fieldId('uboDeclaration')}
                className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border bg-canvas p-3.5 ${
                  errors.uboDeclaration ? 'border-danger' : 'border-line'
                }`}
              >
                <input
                  id={fieldId('uboDeclaration')}
                  name="uboDeclaration"
                  type="checkbox"
                  required
                  checked={values.uboDeclaration}
                  aria-invalid={errors.uboDeclaration ? 'true' : 'false'}
                  aria-describedby={buildDescribedBy('uboDeclaration', false, Boolean(errors.uboDeclaration))}
                  className="mt-0.5 size-5 shrink-0 rounded border-line-strong accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  onChange={(e) => {
                    const checked = e.currentTarget.checked
                    setTouched((prev) => ({ ...prev, uboDeclaration: true }))
                    updateFieldAndRevalidate({ ...values, uboDeclaration: checked }, 'uboDeclaration')
                  }}
                />
                <span className="min-w-0 text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.form.fields.uboDeclaration.statement}</span>
              </label>
              {errors.uboDeclaration ? (
                <p id={fieldErrorId('uboDeclaration')} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {copy.form.validation[errors.uboDeclaration]}
                </p>
              ) : null}
            </fieldset>

            {/* 补件或材料说明备注（选填） */}
            <div className="min-w-0 space-y-1.5">
              <label htmlFor={`${idPrefix}-supplement-remark`} className="block text-sm font-medium text-ink">
                {copy.form.fields.supplementRemark.label}
              </label>
              <p id={`${idPrefix}-hint-supplement-remark`} className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                {copy.form.fields.supplementRemark.hint}
              </p>
              <textarea
                id={`${idPrefix}-supplement-remark`}
                name="supplementRemark"
                rows={3}
                maxLength={500}
                value={values.supplementRemark}
                placeholder={copy.form.fields.supplementRemark.placeholder}
                aria-invalid="false"
                aria-describedby={`${idPrefix}-hint-supplement-remark`}
                className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2.5 text-base text-ink placeholder:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                onChange={(e) => setValues({ ...values, supplementRemark: e.currentTarget.value })}
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button type="submit" data-action="submit-kyb" className="min-h-11" disabled={submitting} aria-busy={submitting ? 'true' : undefined}>
                {primaryActionLabel}
              </Button>
              {hasAnyDraftContent ? (
                <Button type="button" variant="outline" data-action="clear-draft" className="min-h-11" disabled={submitting} onClick={handleClearDraft}>
                  {copy.form.actions.clearDraftBtn}
                </Button>
              ) : null}
            </div>
          </form>
        </section>
      ) : null}
    </div>
  )
}
