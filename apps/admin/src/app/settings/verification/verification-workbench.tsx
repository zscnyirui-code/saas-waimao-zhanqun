'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import { certificateStatement } from '@/lib/certificate-service'
import type { KybFiled } from '@/server/kyb-filed'
import { type KybItemSlot, type KybItemState, kybItemRows } from './kyb-items'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { SupplementDocumentPanel } from './supplement-document-panel'
import {
  type AppealFieldName,
  type AppealFormValues,
  type AppealValidationCode,
  buildDefaultVerificationContext,
  classifyVerificationHttpError,
  formatUtcDateTime,
  makeShortCode,
  parseVerificationStatusPayload,
  type ResolvedVerificationCase,
  redactRawUuid,
  VERIFICATION_MATERIAL_SLOTS,
  type VerificationHttpErrorCode,
  type VerificationMessages,
  type VerificationPrerequisite,
  type VerificationScreenBranch,
  type VerificationServerContextInput,
  type VerificationWorkspaceContext,
  validateAppealForm,
} from './verification-model'
import { VerificationSubmissionPanel } from './verification-submission-panel'
import { VerificationTiersTable } from './verification-tiers-table'

export interface VerificationWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: VerificationWorkspaceContext
  readonly nowMs?: number
  /** What the reviewer asked for, read on the server for the owner; the progress endpoint does not carry review text. */
  readonly merchantRequest?: { readonly items: readonly string[]; readonly note: string | null } | null
  readonly serverContext?: VerificationServerContextInput | null
  readonly needsTopup?: boolean
  readonly draftKey?: string
  /** certificateServiceConnected() of the server */
  readonly certificateService?: boolean
  /** What was filed before, read on the server for the owner */
  readonly filed?: KybFiled | null
}

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly errorCode: VerificationHttpErrorCode }
  | { readonly kind: 'ready'; readonly data: ResolvedVerificationCase }

type AppealSubmitFeedback = { readonly kind: 'idle' } | { readonly kind: 'endpoint_unready' } | { readonly kind: 'failed' }

function activeStepperIndex(branch: VerificationScreenBranch): number {
  switch (branch) {
    case 'kyb':
    case 'kybwait':
      return 0
    case 'kybpending':
    case 'appealed':
      return 1
    case 'kybmore':
    case 'kybdeny':
      return 2
    case 'trust':
    case 'recheck':
      return 3
  }
}

function buildKeyedPrerequisites(
  items: readonly VerificationPrerequisite[],
  copy: VerificationMessages['prerequisites'],
): ReadonlyArray<{ readonly key: string; readonly code: VerificationPrerequisite['code']; readonly text: string }> {
  const seen = new Map<string, number>()
  const out: Array<{ readonly key: string; readonly code: VerificationPrerequisite['code']; readonly text: string }> = []
  for (const item of items) {
    const text = item.customNote ?? copy[item.code]
    const base = `${item.code}:${text}`
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    out.push({ key: makeShortCode(`${base}#${count}`, 'PRQ'), code: item.code, text })
  }
  return out
}

function buildKeyedStrings(items: readonly string[]): ReadonlyArray<{ readonly key: string; readonly text: string }> {
  const seen = new Map<string, number>()
  const out: Array<{ readonly key: string; readonly text: string }> = []
  for (const text of items) {
    const count = (seen.get(text) ?? 0) + 1
    seen.set(text, count)
    out.push({ key: makeShortCode(`${text}#${count}`, 'ITM'), text })
  }
  return out
}

/** The custom-domain cell ends with what the certificate setting of this server allows */
export function tiersWithCertificate(tiers: VerificationMessages['tiers'], connected: boolean, locale: 'zh-CN' | 'en') {
  const row = tiers.rows.customDomain
  const T1 = `${row.T1}${locale === 'en' ? ' ' : ''}${certificateStatement(connected, locale)}`
  return { ...tiers, rows: { ...tiers.rows, customDomain: { ...row, T1 } } }
}

const ITEM_BADGE: Readonly<Record<KybItemState, string>> = {
  NOT_SENT: 'bg-surface-muted text-ink-muted',
  SENT: 'bg-info-soft text-info',
  ASKED: 'bg-danger-soft text-danger',
  ASKED_AGAIN: 'bg-danger-soft text-danger',
  ACCEPTED: 'bg-ok-soft text-ok',
}

export function VerificationWorkbench({
  locale,
  initialContext,
  nowMs,
  merchantRequest = null,
  serverContext = null,
  needsTopup = false,
  draftKey,
  certificateService = false,
  filed,
}: VerificationWorkbenchProps) {
  const copy: VerificationMessages = locale === 'en' ? enMessages : zhMessages
  const context = initialContext ?? buildDefaultVerificationContext()
  const rawId = useId()
  const idPrefix = `ver-${rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'wb'}`

  const [loadState, setLoadState] = useState<LoadState>({ kind: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [recheckFormOpen, setRecheckFormOpen] = useState(false)
  // files sent since the page was read, so the list does not wait for a reload
  const [sentNow, setSentNow] = useState<KybFiled['documents']>([])

  // 申诉表单状态（仅在 kybdeny 且 appealUsed === false 时渲染与提交）
  const [appealValues, setAppealValues] = useState<AppealFormValues>({
    appealReason: '',
    evidenceSummary: '',
    truthfulnessConfirmed: false,
  })
  const [appealErrors, setAppealErrors] = useState<Partial<Record<AppealFieldName, AppealValidationCode>>>({})
  const [appealAttempted, setAppealAttempted] = useState(false)
  const [appealSubmitting, setAppealSubmitting] = useState(false)
  const [appealFeedback, setAppealFeedback] = useState<AppealSubmitFeedback>({ kind: 'idle' })
  const [appealReceiptCode, setAppealReceiptCode] = useState<string | null>(null)
  // the form that just filed stays on screen with its receipt while the status above moves on
  const [filedAs, setFiledAs] = useState<'initial' | 'supplement' | 'recheck' | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const appealLockRef = useRef(false)
  const nowAnchorRef = useRef(nowMs)
  nowAnchorRef.current = nowMs

  const fetchStatus = useCallback(async (isBackgroundRefresh: boolean) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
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
        setLoadState({ kind: 'error', errorCode: classifyVerificationHttpError(res.status) })
        return
      }

      const json: unknown = await res.json()
      if (signal.aborted) return

      const parsed = parseVerificationStatusPayload(json, nowAnchorRef.current ?? Date.now())
      if (!parsed.ok) {
        setLoadState({ kind: 'error', errorCode: 'external_unavailable' })
        return
      }

      setLoadState({ kind: 'ready', data: parsed.value })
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
    void fetchStatus(false)
    return () => {
      abortRef.current?.abort()
    }
  }, [fetchStatus])

  async function handleAppealSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (loadState.kind !== 'ready' || !loadState.data.canSubmitAppeal) return
    if (appealLockRef.current || appealSubmitting) return

    setAppealAttempted(true)
    const validation = validateAppealForm(appealValues)
    setAppealErrors(validation.errors)
    if (!validation.valid) {
      return
    }

    appealLockRef.current = true
    setAppealSubmitting(true)
    setAppealFeedback({ kind: 'idle' })

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (typeof window !== 'undefined' && window.location?.origin) {
        headers.Origin = window.location.origin
      }

      const res = await fetch('/api/merchant/kyb/appeals', {
        method: 'POST',
        headers,
        cache: 'no-store',
        body: JSON.stringify({
          appealReason: appealValues.appealReason.trim(),
          evidenceSummary: appealValues.evidenceSummary.trim(),
          truthfulnessConfirmed: true,
        }),
      })

      if (res.status === 404 || res.status === 501) {
        setAppealFeedback({ kind: 'endpoint_unready' })
        return
      }

      if (!res.ok) {
        setAppealFeedback({ kind: 'failed' })
        return
      }

      let rawBody: unknown = null
      try {
        rawBody = await res.json()
      } catch {
        rawBody = null
      }
      const rec = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {}
      const rawAppealId =
        typeof rec.appealId === 'string' && rec.appealId.trim() ? rec.appealId.trim() : typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : ''
      const receiptCode = rawAppealId ? redactRawUuid(rawAppealId, 'APL') : makeShortCode(new Date().toISOString(), 'APL')

      setAppealReceiptCode(receiptCode)
      setLoadState((prev) => {
        if (prev.kind !== 'ready') return prev
        return {
          kind: 'ready',
          data: {
            ...prev.data,
            branch: 'appealed',
            appealUsed: true,
            canSubmitAppeal: false,
          },
        }
      })
    } catch {
      setAppealFeedback({ kind: 'failed' })
    } finally {
      appealLockRef.current = false
      setAppealSubmitting(false)
    }
  }

  if (loadState.kind === 'loading') {
    return (
      <section aria-busy="true" aria-label={copy.loading.ariaLabel} className="min-w-0 space-y-4">
        <progress aria-label={copy.loading.ariaLabel} className="sr-only" />
        <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <p className="type-body-strong text-ink">{copy.loading.title}</p>
          <p className="type-caption text-ink-muted">{copy.loading.subtitle}</p>
          <SkeletonLine className="h-5 w-56 max-w-full motion-reduce:animate-none" />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <SkeletonCard lines={3} label={copy.loading.ariaLabel} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={3} label={copy.loading.ariaLabel} className="min-w-0 motion-reduce:animate-none" />
          </div>
        </div>
      </section>
    )
  }

  if (loadState.kind === 'error') {
    const { errorCode } = loadState
    const title =
      errorCode === 'unauthenticated' ? copy.errors.unauthenticatedTitle : errorCode === 'forbidden' ? copy.errors.forbiddenTitle : copy.errors.unavailableTitle
    const desc =
      errorCode === 'unauthenticated' ? copy.errors.unauthenticatedDesc : errorCode === 'forbidden' ? copy.errors.forbiddenDesc : copy.errors.unavailableDesc

    return (
      <div
        role="alert"
        data-slot="verification-error-alert"
        data-error-code={errorCode}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
          <h2 className="type-h2 text-danger">{title}</h2>
          <p className="type-body text-ink-muted">{desc}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {errorCode === 'unauthenticated' ? (
            <Button asChild className="ui-press-primary min-h-11">
              <Link href="/login">{copy.errors.signInCta}</Link>
            </Button>
          ) : errorCode === 'external_unavailable' ? (
            <Button type="button" variant="outline" data-slot="kyb-retry-btn" onClick={() => void fetchStatus(false)} className="ui-press-outline min-h-11">
              {copy.errors.retryCta}
            </Button>
          ) : null}
        </div>
      </div>
    )
  }

  const caseData = loadState.data
  const effectiveTrustTier = serverContext?.trustTier ?? caseData.trustTier
  const effectiveCaseRef = caseData.caseRef ?? serverContext?.caseRef ?? null
  const effectiveMerchantRequest = merchantRequest ?? serverContext?.merchantRequest ?? null
  const submittedSnapshot = serverContext?.submittedSnapshot ?? null
  const submittedCountryAndRep = [submittedSnapshot?.countryRegion, submittedSnapshot?.legalRepresentative].filter(Boolean).join(' · ')
  const itemLabels: Readonly<Record<string, string>> = copy.branches.kybmore.items
  const requestedItems = (effectiveMerchantRequest?.items ?? []).flatMap((code) => (Object.hasOwn(itemLabels, code) ? [itemLabels[code] as string] : []))
  // only the text written for the merchant; without one, a neutral sentence
  const writtenNote = effectiveMerchantRequest?.note ? redactRawUuid(effectiveMerchantRequest.note, 'KYB') : null
  const supplementNote = caseData.supplementNote ?? writtenNote
  const rejectionNote = caseData.rejectionNote ?? writtenNote
  const stepIdx = activeStepperIndex(caseData.branch)
  const stepItems = [copy.overview.steps.prepare, copy.overview.steps.review, copy.overview.steps.supplement, copy.overview.steps.verified] as const

  const showSubmissionPanel =
    filedAs !== null || caseData.branch === 'kyb' || caseData.branch === 'kybmore' || (caseData.branch === 'recheck' && recheckFormOpen)

  const keyedPrerequisites = buildKeyedPrerequisites(caseData.missingPrerequisites, copy.prerequisites)
  const supplementItems = caseData.supplementItems.length > 0 ? caseData.supplementItems : requestedItems
  const keyedSupplements = buildKeyedStrings(supplementItems.length > 0 ? supplementItems : [copy.branches.kybmore.defaultItem])

  const panelMode = caseData.branch === 'kybmore' ? 'supplement' : caseData.branch === 'recheck' ? 'recheck' : 'initial'

  const uploaded = [...sentNow, ...(filed?.documents ?? [])]

  // what the stored case says per item; without a readable case nothing is claimed
  const itemRows =
    filed === undefined
      ? null
      : kybItemRows({
          filed,
          documents: uploaded,
          asked: filedAs === null ? (effectiveMerchantRequest?.items ?? []) : [],
          justSentForm: filedAs === 'initial' || filedAs === 'recheck',
        })

  const markFiled = () => {
    setFiledAs(panelMode)
    setLoadState({
      kind: 'ready',
      data: { ...caseData, hasCaseRecord: true, rawStatus: 'IN_REVIEW', branch: 'kybpending', reviewRound: caseData.reviewRound ?? 1 },
    })
  }

  const appealHeadingId = `${idPrefix}-appeal-heading`
  const appealReasonId = `${idPrefix}-appeal-reason`
  const appealReasonHintId = `${idPrefix}-appeal-reason-hint`
  const appealReasonErrId = `${idPrefix}-appeal-reason-err`
  const appealEvidenceId = `${idPrefix}-appeal-evidence`
  const appealEvidenceHintId = `${idPrefix}-appeal-evidence-hint`
  const appealEvidenceErrId = `${idPrefix}-appeal-evidence-err`
  const appealTruthId = `${idPrefix}-appeal-truth`
  const appealTruthErrId = `${idPrefix}-appeal-truth-err`

  return (
    <div className="min-w-0 space-y-6">
      {/* 顶部工作区摘要与四段流程指示条 */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <dl className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <div className="min-w-0">
              <dt className="type-caption text-ink-muted">{copy.overview.workspaceLabel}</dt>
              <dd className="font-mono type-body-strong text-ink">{context.workspaceRef}</dd>
            </div>
            {effectiveCaseRef ? (
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.overview.caseRefLabel}</dt>
                <dd className="font-mono type-body-strong text-ink">{effectiveCaseRef}</dd>
              </div>
            ) : null}
            <div className="min-w-0">
              <dt className="type-caption text-ink-muted">{copy.overview.currentTierLabel}</dt>
              <dd
                data-slot="current-trust-tier"
                data-trust-tier={effectiveTrustTier}
                className="inline-flex items-center rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 type-caption font-semibold text-brand"
              >
                {copy.tiers.tierHeaders[effectiveTrustTier]}
              </dd>
            </div>
          </dl>

          <Button type="button" variant="outline" disabled={refreshing} onClick={() => void fetchStatus(true)} className="ui-press-outline min-h-11">
            {refreshing ? copy.overview.refreshingBtn : copy.overview.refreshBtn}
          </Button>
        </div>

        <nav aria-label={copy.overview.phaseStepperAria}>
          <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stepItems.map((label, idx) => {
              const isCurrent = idx === stepIdx
              const isDone = idx < stepIdx
              return (
                <li
                  key={label}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`min-w-0 rounded-[var(--radius-control)] border px-3 py-2.5 type-caption font-medium [overflow-wrap:anywhere] ${
                    isCurrent
                      ? 'border-brand bg-brand-soft text-brand'
                      : isDone
                        ? 'border-ok/30 bg-ok-soft text-ok'
                        : 'border-line bg-surface-muted/50 text-ink-muted'
                  }`}
                >
                  <span className="mr-1.5 font-mono">{idx + 1}.</span>
                  {label}
                </li>
              )
            })}
          </ol>
        </nav>

        {submittedSnapshot ? (
          <div data-slot="submitted-dossier-summary" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-4">
            <h3 className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.overview.submittedHeading}</h3>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.overview.legalNameLabel}</dt>
                <dd className="type-body text-ink [overflow-wrap:anywhere]">{submittedSnapshot.legalName ?? copy.overview.notRecorded}</dd>
              </div>
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.overview.registrationNumberLabel}</dt>
                <dd className="font-mono type-body text-ink [overflow-wrap:anywhere]">{submittedSnapshot.registrationNumber ?? copy.overview.notRecorded}</dd>
              </div>
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.overview.countryAndRepLabel}</dt>
                <dd className="type-body text-ink [overflow-wrap:anywhere]">{submittedCountryAndRep || copy.overview.notRecorded}</dd>
              </div>
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.overview.licenseFileLabel}</dt>
                <dd className="type-body text-ink [overflow-wrap:anywhere]">{submittedSnapshot.licenseFileName ?? copy.overview.notRecorded}</dd>
              </div>
            </dl>
          </div>
        ) : null}
      </section>

      {/* 多阶段状态分支主面板（kyb / kybwait / kybpending / kybmore / kybdeny / appealed / recheck / trust） */}
      <section
        data-slot="verification-branch-panel"
        data-branch={caseData.branch}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        {caseData.branch === 'kyb' ? (
          <div className="min-w-0 space-y-3">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption font-semibold text-ink-muted">
              {copy.branches.kyb.badge}
            </span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.branches.kyb.title}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.branches.kyb.desc}</p>
            {!caseData.hasCaseRecord ? (
              <div data-slot="no-case-record-banner" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted/60 p-3.5">
                <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.branches.noCaseTitle}</p>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.branches.noCaseDesc}</p>
              </div>
            ) : null}
          </div>
        ) : null}

        {caseData.branch === 'kybwait' ? (
          <div className="min-w-0 space-y-4">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 type-caption font-semibold text-warn">
              {copy.branches.kybwait.badge}
            </span>
            <div className="min-w-0 space-y-1.5">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.branches.kybwait.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.branches.kybwait.desc}</p>
            </div>
            <ul className="space-y-2">
              {keyedPrerequisites.map((entry) => (
                <li
                  key={entry.key}
                  data-slot="prerequisite-item"
                  data-prerequisite-code={entry.code}
                  className="min-w-0 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft/50 px-3.5 py-2.5 type-body text-ink [overflow-wrap:anywhere]"
                >
                  {entry.text}
                </li>
              ))}
            </ul>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.branches.kybwait.lockedHint}</p>
            <div className="flex flex-wrap items-center gap-3">
              <Button asChild variant="default" className="ui-press-primary min-h-11">
                <Link href="/onboarding">{copy.branches.kybwait.goOnboardingCta}</Link>
              </Button>
              <Button asChild variant="outline" className="ui-press-outline min-h-11">
                <Link href="/legal-hold">{copy.branches.kybwait.goLegalCta}</Link>
              </Button>
            </div>
          </div>
        ) : null}

        {caseData.branch === 'kybpending' ? (
          <div className="min-w-0 space-y-4">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 type-caption font-semibold text-info">
              {copy.branches.kybpending.badge}
            </span>
            <div className="min-w-0 space-y-1.5">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.branches.kybpending.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.branches.kybpending.desc}</p>
            </div>
            <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-4 sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.branches.kybpending.reviewRoundLabel}</dt>
                <dd className="type-body-strong text-ink">
                  {caseData.reviewRound
                    ? copy.branches.kybpending.reviewRoundUnit.replace('{round}', String(caseData.reviewRound))
                    : copy.branches.kybpending.reviewRoundFallback}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.branches.kybpending.nextReviewLabel}</dt>
                <dd className="type-body-strong text-ink">
                  <ReaderTime value={formatUtcDateTime(caseData.nextReviewAt) ?? copy.branches.kybpending.nextReviewFallback} />
                </dd>
              </div>
            </dl>
          </div>
        ) : null}

        {caseData.branch === 'kybmore' ? (
          <div className="min-w-0 space-y-4">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 type-caption font-semibold text-warn">
              {copy.branches.kybmore.badge}
            </span>
            <div className="min-w-0 space-y-1.5">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.branches.kybmore.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.branches.kybmore.desc}</p>
            </div>
            {supplementNote ? (
              <div className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft/50 p-3.5">
                <p className="type-caption font-semibold text-warn">{copy.branches.kybmore.reviewerNoteLabel}</p>
                <p className="type-body text-ink [overflow-wrap:anywhere]">{supplementNote}</p>
              </div>
            ) : (
              <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.branches.kybmore.noNote}</p>
            )}
            <div className="min-w-0 space-y-2">
              <h3 className="type-body-strong text-ink">{copy.branches.kybmore.itemsHeading}</h3>
              <ul className="space-y-2">
                {keyedSupplements.map((entry) => (
                  <li
                    key={entry.key}
                    data-slot="supplement-item"
                    className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted/50 px-3.5 py-2.5 type-body text-ink [overflow-wrap:anywhere]"
                  >
                    {entry.text}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        {caseData.branch === 'kybdeny' ? (
          <div className="min-w-0 space-y-5">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-danger-soft px-2.5 py-0.5 type-caption font-semibold text-danger">
              {copy.branches.kybdeny.badge}
            </span>
            <div className="min-w-0 space-y-1.5">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.branches.kybdeny.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.branches.kybdeny.desc}</p>
            </div>

            <div className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft/50 p-4">
              <p className="type-caption font-semibold text-danger">{copy.branches.kybdeny.reasonCategoryLabel}</p>
              <p data-slot="rejection-category-text" className="type-body-strong text-ink [overflow-wrap:anywhere]">
                {copy.branches.kybdeny.categories[caseData.rejectionCategory]}
              </p>
              {rejectionNote ? (
                <div className="border-t border-line pt-2">
                  <p className="type-caption text-ink-muted">{copy.branches.kybdeny.reasonNoteLabel}</p>
                  <p className="type-body text-ink [overflow-wrap:anywhere]">{rejectionNote}</p>
                </div>
              ) : (
                <p className="border-t border-line pt-2 type-body text-ink [overflow-wrap:anywhere]">{copy.branches.kybdeny.noNote}</p>
              )}
            </div>

            {caseData.canSubmitAppeal ? (
              <div className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line p-4">
                <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.branches.kybdeny.appealAvailableNotice}</p>

                <div className="min-w-0 space-y-1">
                  <h3 id={appealHeadingId} className="type-h3 text-ink [overflow-wrap:anywhere]">
                    {copy.branches.kybdeny.appealForm.title}
                  </h3>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.branches.kybdeny.appealForm.subtitle}</p>
                </div>

                {appealFeedback.kind === 'endpoint_unready' ? (
                  <div
                    data-slot="appeal-endpoint-unready"
                    role="alert"
                    className="space-y-1 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-3.5"
                  >
                    <p className="type-body-strong text-warn">{copy.branches.kybdeny.appealForm.endpointUnreadyTitle}</p>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.branches.kybdeny.appealForm.endpointUnreadyDesc}</p>
                  </div>
                ) : null}

                {appealFeedback.kind === 'failed' ? (
                  <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 type-body text-danger">
                    {copy.branches.kybdeny.appealForm.submitFailedDesc}
                  </div>
                ) : null}

                {appealAttempted && Object.keys(appealErrors).length > 0 ? (
                  <div role="alert" className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
                    <p className="type-body-strong text-danger">{copy.branches.kybdeny.appealForm.errorSummaryTitle}</p>
                    <ul className="list-disc space-y-1 pl-5 type-caption text-ink">
                      {(Object.values(appealErrors) as AppealValidationCode[]).map((code) => (
                        <li key={code}>{copy.branches.kybdeny.appealForm.validation[code]}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <form
                  data-slot="kyb-appeal-form"
                  aria-labelledby={appealHeadingId}
                  method="POST"
                  action="/api/merchant/kyb/appeals"
                  noValidate
                  onSubmit={handleAppealSubmit}
                  className="space-y-4"
                >
                  <div className="min-w-0 space-y-1.5">
                    <label htmlFor={appealReasonId} className="block type-body-strong text-ink">
                      {copy.branches.kybdeny.appealForm.reasonLabel} <span aria-hidden="true">*</span>
                    </label>
                    <p id={appealReasonHintId} className="type-caption text-ink-muted">
                      {copy.branches.kybdeny.appealForm.reasonHint}
                    </p>
                    <textarea
                      id={appealReasonId}
                      name="appealReason"
                      rows={3}
                      required
                      value={appealValues.appealReason}
                      placeholder={copy.branches.kybdeny.appealForm.reasonPlaceholder}
                      aria-invalid={appealErrors.appealReason ? 'true' : 'false'}
                      aria-describedby={appealErrors.appealReason ? `${appealReasonHintId} ${appealReasonErrId}` : appealReasonHintId}
                      onChange={(e) => {
                        const next = { ...appealValues, appealReason: e.target.value }
                        setAppealValues(next)
                        if (appealAttempted) setAppealErrors(validateAppealForm(next).errors)
                      }}
                      className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
                    />
                    {appealErrors.appealReason ? (
                      <p id={appealReasonErrId} className="type-caption font-medium text-danger">
                        {copy.branches.kybdeny.appealForm.validation[appealErrors.appealReason]}
                      </p>
                    ) : null}
                  </div>

                  <div className="min-w-0 space-y-1.5">
                    <label htmlFor={appealEvidenceId} className="block type-body-strong text-ink">
                      {copy.branches.kybdeny.appealForm.evidenceLabel} <span aria-hidden="true">*</span>
                    </label>
                    <p id={appealEvidenceHintId} className="type-caption text-ink-muted">
                      {copy.branches.kybdeny.appealForm.evidenceHint}
                    </p>
                    <input
                      id={appealEvidenceId}
                      name="evidenceSummary"
                      type="text"
                      required
                      value={appealValues.evidenceSummary}
                      placeholder={copy.branches.kybdeny.appealForm.evidencePlaceholder}
                      aria-invalid={appealErrors.evidenceSummary ? 'true' : 'false'}
                      aria-describedby={appealErrors.evidenceSummary ? `${appealEvidenceHintId} ${appealEvidenceErrId}` : appealEvidenceHintId}
                      onChange={(e) => {
                        const next = { ...appealValues, evidenceSummary: e.target.value }
                        setAppealValues(next)
                        if (appealAttempted) setAppealErrors(validateAppealForm(next).errors)
                      }}
                      className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink"
                    />
                    {appealErrors.evidenceSummary ? (
                      <p id={appealEvidenceErrId} className="type-caption font-medium text-danger">
                        {copy.branches.kybdeny.appealForm.validation[appealErrors.evidenceSummary]}
                      </p>
                    ) : null}
                  </div>

                  <div className="min-w-0 space-y-1.5">
                    <div className="flex min-h-11 items-start gap-3">
                      <input
                        id={appealTruthId}
                        name="truthfulnessConfirmed"
                        type="checkbox"
                        required
                        checked={appealValues.truthfulnessConfirmed}
                        aria-invalid={appealErrors.truthfulnessConfirmed ? 'true' : 'false'}
                        aria-describedby={appealErrors.truthfulnessConfirmed ? appealTruthErrId : undefined}
                        onChange={(e) => {
                          const next = { ...appealValues, truthfulnessConfirmed: e.target.checked }
                          setAppealValues(next)
                          if (appealAttempted) setAppealErrors(validateAppealForm(next).errors)
                        }}
                        className="mt-1 size-5 shrink-0 rounded border-line-strong"
                      />
                      <label htmlFor={appealTruthId} className="min-w-0 flex-1 type-body text-ink [overflow-wrap:anywhere]">
                        {copy.branches.kybdeny.appealForm.truthLabel}
                      </label>
                    </div>
                    {appealErrors.truthfulnessConfirmed ? (
                      <p id={appealTruthErrId} className="type-caption font-medium text-danger">
                        {copy.branches.kybdeny.appealForm.validation[appealErrors.truthfulnessConfirmed]}
                      </p>
                    ) : null}
                  </div>

                  <Button type="submit" data-slot="appeal-submit-btn" disabled={appealSubmitting} className="ui-press-primary min-h-11">
                    {appealSubmitting ? copy.branches.kybdeny.appealForm.submittingBtn : copy.branches.kybdeny.appealForm.submitBtn}
                  </Button>
                </form>
              </div>
            ) : (
              <div className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted/60 p-4">
                <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.branches.kybdeny.appealExhaustedNotice}</p>
                <Button asChild variant="outline" className="ui-press-outline min-h-11">
                  <Link href="/settings/tickets">{copy.branches.kybdeny.contactSupportCta}</Link>
                </Button>
              </div>
            )}
          </div>
        ) : null}

        {caseData.branch === 'appealed' ? (
          <div role="status" className="min-w-0 space-y-4">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 type-caption font-semibold text-info">
              {copy.branches.appealed.badge}
            </span>
            <div className="min-w-0 space-y-1.5">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.branches.appealed.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.branches.appealed.desc}</p>
            </div>
            <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-4 sm:grid-cols-3">
              {appealReceiptCode ? (
                <div className="min-w-0">
                  <dt className="type-caption text-ink-muted">{copy.branches.appealed.receiptCodeLabel}</dt>
                  <dd className="font-mono type-body-strong text-ink">{appealReceiptCode}</dd>
                </div>
              ) : null}
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.branches.appealed.reviewRoundLabel}</dt>
                <dd className="type-body-strong text-ink">
                  {caseData.reviewRound
                    ? copy.branches.kybpending.reviewRoundUnit.replace('{round}', String(caseData.reviewRound))
                    : copy.branches.kybpending.reviewRoundFallback}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="type-caption text-ink-muted">{copy.branches.appealed.nextReviewLabel}</dt>
                <dd className="type-body-strong text-ink">
                  <ReaderTime value={formatUtcDateTime(caseData.nextReviewAt) ?? copy.branches.appealed.nextReviewFallback} />
                </dd>
              </div>
            </dl>
          </div>
        ) : null}

        {caseData.branch === 'recheck' ? (
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 type-caption font-semibold text-warn">
                {copy.branches.recheck.badge}
              </span>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">
                {caseData.recheckOverdue ? copy.branches.recheck.overdueTag : copy.branches.recheck.upcomingTag}
              </span>
            </div>
            <div className="min-w-0 space-y-1.5">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.branches.recheck.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.branches.recheck.desc}</p>
            </div>
            <dl className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft/40 p-3.5">
              <dt className="type-caption text-ink-muted">{copy.branches.recheck.nextReviewLabel}</dt>
              <dd className="type-body-strong text-ink">
                <ReaderTime value={formatUtcDateTime(caseData.nextReviewAt) ?? copy.branches.trust.nextAnnualReviewFallback} />
              </dd>
            </dl>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="default"
                aria-expanded={recheckFormOpen}
                onClick={() => setRecheckFormOpen((open) => !open)}
                className="ui-press-primary min-h-11"
              >
                {recheckFormOpen ? copy.branches.recheck.toggleUpdateClose : copy.branches.recheck.toggleUpdateOpen}
              </Button>
              <Button asChild variant="outline" className="ui-press-outline min-h-11">
                <Link href="/site/domains">{copy.branches.recheck.goDomainsCta}</Link>
              </Button>
            </div>
          </div>
        ) : null}

        {caseData.branch === 'trust' ? (
          <div className="min-w-0 space-y-4">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 type-caption font-semibold text-ok">
              {copy.branches.trust.badge}
            </span>
            <div className="min-w-0 space-y-1.5">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.branches.trust.title}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.branches.trust.desc}</p>
            </div>
            <dl className="rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-3.5">
              <dt className="type-caption text-ink-muted">{copy.branches.trust.nextAnnualReviewLabel}</dt>
              <dd className="type-body-strong text-ink">
                <ReaderTime value={formatUtcDateTime(caseData.nextReviewAt) ?? copy.branches.trust.nextAnnualReviewFallback} />
              </dd>
            </dl>
            <div className="flex flex-wrap items-center gap-3">
              <Button asChild className="ui-press-primary min-h-11">
                <Link href="/site/domains">{copy.branches.trust.goDomainsCta}</Link>
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      {/* first while something is asked for: the full form is far below, after the level table */}
      {showSubmissionPanel && panelMode === 'supplement' && filed && filedAs === null ? (
        <SupplementDocumentPanel
          copy={copy.submission.documentOnly}
          itemLabels={itemLabels}
          requestedItems={effectiveMerchantRequest?.items ?? []}
          onFiled={(documents) => {
            setSentNow(documents)
            markFiled()
          }}
        />
      ) : null}

      {/* 核验材料存证清单（严格遵循零前端推断原则：未显式上报时展示“未提供单项进度”） */}
      <section
        data-slot="verification-materials-section"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.materials.sectionTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{itemRows ? copy.materials.record.subtitle : copy.materials.sectionSubtitle}</p>
        </div>

        <div data-slot="verification-materials-grid" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {itemRows?.map(({ slot, state }) => (
            <div
              key={slot}
              data-slot="material-item"
              data-material-slot={slot}
              data-material-status={state}
              className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line p-3.5"
            >
              <h3 className="type-body-strong text-ink [overflow-wrap:anywhere]">{(copy.materials.record.rows as Record<KybItemSlot, string>)[slot]}</h3>
              <div>
                <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium ${ITEM_BADGE[state]}`}>
                  {copy.materials.record.states[state]}
                </span>
              </div>
            </div>
          ))}
          {(itemRows ? [] : VERIFICATION_MATERIAL_SLOTS).map((slot) => {
            const matStatus = caseData.materials[slot]
            const slotCopy = copy.materials.slots[slot]
            const badgeClass =
              matStatus === 'ACCEPTED'
                ? 'bg-ok-soft text-ok'
                : matStatus === 'REJECTED'
                  ? 'bg-danger-soft text-danger'
                  : matStatus === 'PENDING'
                    ? 'bg-info-soft text-info'
                    : 'bg-surface-muted text-ink-muted'

            return (
              <div
                key={slot}
                data-slot="material-item"
                data-material-slot={slot}
                data-material-status={matStatus}
                className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line p-3.5"
              >
                <div className="min-w-0 space-y-1">
                  <h3 className="type-body-strong text-ink [overflow-wrap:anywhere]">{slotCopy.title}</h3>
                  <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">{slotCopy.note}</p>
                </div>
                <div>
                  <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium ${badgeClass}`}>
                    {copy.materials.statusLabels[matStatus]}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {uploaded.length ? (
        <section data-slot="kyb-uploaded-files" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-5">
          <h2 className="type-h2 text-ink">{copy.submission.documentOnly.uploadedTitle}</h2>
          <ul className="space-y-1">
            {uploaded.map((doc, i) => (
              // two uploads can share a name and a day
              // biome-ignore lint/suspicious/noArrayIndexKey: plain text rows without state
              <li key={i} className="type-body text-ink [overflow-wrap:anywhere]">
                {`${redactRawUuid(doc.fileName, 'KYB')} · ${(copy.submission.documentOnly.types as Record<string, string>)[doc.docType] ?? doc.docType} · ${copy.submission.documentOnly.uploadedOn} ${doc.uploadedOn}`}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* T0 / T1 / T2 信任等级能力对照表（Access/tiers） */}
      <VerificationTiersTable copy={tiersWithCertificate(copy.tiers, certificateService, locale)} currentTier={effectiveTrustTier} />

      {/* 企业主体与最终受益人材料提交表单（在 kyb / kybmore 或主动展开的 recheck 阶段挂载） */}
      {/* the full form stays below, filled in, for a change to the company details */}
      {showSubmissionPanel ? (
        <VerificationSubmissionPanel
          copy={copy.submission}
          mode={filedAs ?? panelMode}
          needsTopup={needsTopup}
          filed={filed ?? null}
          {...(draftKey ? { draftKey } : {})}
          onFiled={markFiled}
        />
      ) : null}
    </div>
  )
}
