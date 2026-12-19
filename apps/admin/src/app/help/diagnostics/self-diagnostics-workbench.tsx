'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DiagnosticsBundleTicketSection, type TicketEscalationSubmitState, type TicketSubjectValidationError } from './diagnostics-bundle-ticket-section'
import { DiagnosticsChecksSection, type LiveCheckCardState } from './diagnostics-checks-section'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  buildDiagnosticTicketPayload,
  buildRedactedDiagnosticBundle,
  classifyDiagnosticHttpError,
  createDiagnosticIdempotencyKey,
  type DiagnosticBundleCheckLine,
  type DiagnosticCheckId,
  type DiagnosticTicketCategory,
  type DiagnosticTicketPriority,
  type DomainsCheckEvaluation,
  evaluateDomainsProbe,
  evaluateExternalChannelProbes,
  evaluateHealthProbe,
  evaluateReleasesProbe,
  formatDiagnosticUtcTimestamp,
  type HealthCheckEvaluation,
  type ProbeHttpInput,
  parseDiagnosticTicketReceipt,
  type ReleasesCheckEvaluation,
  scrubDiagnosticUuids,
  validateTargetHostname,
} from './self-diagnostics-model'

export interface SelfDiagnosticsWorkbenchProps {
  readonly locale: EnabledAdminLocale
}

const INITIAL_HEALTH_EVAL: HealthCheckEvaluation = {
  checkId: 'API_HEALTH',
  status: 'UNAVAILABLE',
  dbState: 'unknown',
  profile: null,
  reasonCode: 'health_unreachable',
  fixHref: '/help',
}

const INITIAL_DOMAINS_EVAL: DomainsCheckEvaluation = {
  checkId: 'DOMAIN_TLS',
  status: 'UNAVAILABLE',
  boundCount: 0,
  activeTlsCount: 0,
  primaryHostname: null,
  failureReason: null,
  externalDnsProbeNotice: true,
  reasonCode: 'domains_unavailable',
  fixHref: '/site/domains',
}

const INITIAL_RELEASES_EVAL: ReleasesCheckEvaluation = {
  checkId: 'SITE_RELEASE',
  status: 'UNAVAILABLE',
  hasSite: false,
  liveVersion: null,
  blockingCount: 0,
  warningCount: 0,
  pendingDraftCount: 0,
  reasonCode: 'releases_unavailable',
  fixHref: '/site/releases',
}

async function fetchNoStoreProbe(url: string): Promise<ProbeHttpInput> {
  try {
    const response = await fetch(url, { method: 'GET', cache: 'no-store' })
    let payload: unknown = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    return { okHttp: response.ok, status: response.status, payload }
  } catch {
    return { networkError: true }
  }
}

export function SelfDiagnosticsWorkbench({ locale }: SelfDiagnosticsWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN

  const hostnameInputRef = useRef<HTMLInputElement>(null)
  const subjectInputRef = useRef<HTMLInputElement>(null)

  const healthSeqRef = useRef(0)
  const domainsSeqRef = useRef(0)
  const releasesSeqRef = useRef(0)
  const activeIdempotencyRef = useRef<{ readonly fingerprint: string; readonly key: string } | null>(null)

  const [hostnameInput, setHostnameInput] = useState('')
  const [appliedHostname, setAppliedHostname] = useState<string | null>(null)
  const [hostnameInvalid, setHostnameInvalid] = useState(false)
  const [checkedAtIso, setCheckedAtIso] = useState<string | null>(null)

  const [healthState, setHealthState] = useState<LiveCheckCardState<HealthCheckEvaluation>>({
    phase: 'loading',
    eval: INITIAL_HEALTH_EVAL,
  })
  const [domainsState, setDomainsState] = useState<LiveCheckCardState<DomainsCheckEvaluation>>({
    phase: 'loading',
    eval: INITIAL_DOMAINS_EVAL,
  })
  const [releasesState, setReleasesState] = useState<LiveCheckCardState<ReleasesCheckEvaluation>>({
    phase: 'loading',
    eval: INITIAL_RELEASES_EVAL,
  })
  const externalEval = useMemo(() => evaluateExternalChannelProbes(), [])

  const [merchantNote, setMerchantNote] = useState('')
  const [noteScrubbedUuids, setNoteScrubbedUuids] = useState(0)
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle')

  const [category, setCategory] = useState<DiagnosticTicketCategory>('SITE')
  const [priority, setPriority] = useState<DiagnosticTicketPriority>('NORMAL')
  const [priorityTouched, setPriorityTouched] = useState(false)
  const [subject, setSubject] = useState<string>(copy.ticket.defaultSubject)
  const [subjectError, setSubjectError] = useState<TicketSubjectValidationError>(null)
  const [submitState, setSubmitState] = useState<TicketEscalationSubmitState>({ status: 'idle' })

  const runHealthProbe = useCallback(async () => {
    const seq = healthSeqRef.current + 1
    healthSeqRef.current = seq
    setHealthState((prev) => ({ phase: 'loading', eval: prev.eval }))
    const res = await fetchNoStoreProbe('/api/health')
    if (healthSeqRef.current !== seq) return null
    const evaluated = evaluateHealthProbe(res)
    setHealthState({ phase: 'ready', eval: evaluated })
    setCheckedAtIso(new Date().toISOString())
    return evaluated
  }, [])

  const runDomainsProbe = useCallback(async (targetHost: string | null) => {
    const seq = domainsSeqRef.current + 1
    domainsSeqRef.current = seq
    setDomainsState((prev) => ({ phase: 'loading', eval: prev.eval }))
    const res = await fetchNoStoreProbe('/api/site/domains')
    if (domainsSeqRef.current !== seq) return null
    const evaluated = evaluateDomainsProbe(res, targetHost)
    setDomainsState({ phase: 'ready', eval: evaluated })
    setCheckedAtIso(new Date().toISOString())
    return evaluated
  }, [])

  const runReleasesProbe = useCallback(async () => {
    const seq = releasesSeqRef.current + 1
    releasesSeqRef.current = seq
    setReleasesState((prev) => ({ phase: 'loading', eval: prev.eval }))
    const res = await fetchNoStoreProbe('/api/site/releases')
    if (releasesSeqRef.current !== seq) return null
    const evaluated = evaluateReleasesProbe(res)
    setReleasesState({ phase: 'ready', eval: evaluated })
    setCheckedAtIso(new Date().toISOString())
    return evaluated
  }, [])

  const executeSweep = useCallback(
    async (targetHost: string | null) => {
      const [hEval, dEval, rEval] = await Promise.all([runHealthProbe(), runDomainsProbe(targetHost), runReleasesProbe()])
      if (!priorityTouched) {
        const hasFail = hEval?.status === 'FAIL' || dEval?.status === 'FAIL' || rEval?.status === 'FAIL'
        if (hasFail) {
          setPriority('HIGH')
        }
      }
    },
    [priorityTouched, runDomainsProbe, runHealthProbe, runReleasesProbe],
  )

  useEffect(() => {
    void executeSweep(null)
  }, [executeSweep])

  const handleHostnameInputChange = (raw: string) => {
    const scrubbed = scrubDiagnosticUuids(raw, '')
    setHostnameInput(scrubbed.text)
    if (hostnameInvalid) {
      setHostnameInvalid(false)
    }
  }

  const handleRunAllChecks = () => {
    const check = validateTargetHostname(hostnameInput)
    if (!check.valid) {
      setHostnameInvalid(true)
      hostnameInputRef.current?.focus()
      return
    }
    setHostnameInvalid(false)
    setAppliedHostname(check.normalized)
    void executeSweep(check.normalized)
  }

  const handleRetrySingleCheck = (checkId: Exclude<DiagnosticCheckId, 'EXTERNAL_PROBES'>) => {
    if (checkId === 'API_HEALTH') {
      void runHealthProbe()
      return
    }
    if (checkId === 'DOMAIN_TLS') {
      void runDomainsProbe(appliedHostname)
      return
    }
    void runReleasesProbe()
  }

  const handleMerchantNoteChange = (raw: string) => {
    const scrubbed = scrubDiagnosticUuids(raw, '[REDACTED_UUID]')
    setMerchantNote(scrubbed.text)
    if (scrubbed.uuidCount > 0) {
      setNoteScrubbedUuids((prev) => prev + scrubbed.uuidCount)
    }
    if (raw.trim() === '') {
      setNoteScrubbedUuids(0)
    }
    if (copyFeedback !== 'idle') {
      setCopyFeedback('idle')
    }
  }

  const handleSubjectChange = (raw: string) => {
    const scrubbed = scrubDiagnosticUuids(raw, '[REDACTED_UUID]')
    setSubject(scrubbed.text)
    if (subjectError) {
      setSubjectError(null)
    }
  }

  const handlePriorityChange = (next: DiagnosticTicketPriority) => {
    setPriorityTouched(true)
    setPriority(next)
  }

  const bundleCheckLines = useMemo<readonly DiagnosticBundleCheckLine[]>(
    () => [
      {
        checkId: 'API_HEALTH',
        label: copy.checks.API_HEALTH.title,
        status: healthState.eval.status,
        summary: copy.checks.API_HEALTH.reasons[healthState.eval.reasonCode],
        fixHref: healthState.eval.fixHref,
      },
      {
        checkId: 'DOMAIN_TLS',
        label: copy.checks.DOMAIN_TLS.title,
        status: domainsState.eval.status,
        summary: domainsState.eval.primaryHostname
          ? `${copy.checks.DOMAIN_TLS.reasons[domainsState.eval.reasonCode]} (${domainsState.eval.primaryHostname})`
          : copy.checks.DOMAIN_TLS.reasons[domainsState.eval.reasonCode],
        fixHref: domainsState.eval.fixHref,
      },
      {
        checkId: 'SITE_RELEASE',
        label: copy.checks.SITE_RELEASE.title,
        status: releasesState.eval.status,
        summary:
          releasesState.eval.liveVersion !== null
            ? `${copy.checks.SITE_RELEASE.reasons[releasesState.eval.reasonCode]} (v${releasesState.eval.liveVersion})`
            : copy.checks.SITE_RELEASE.reasons[releasesState.eval.reasonCode],
        fixHref: releasesState.eval.fixHref,
      },
      {
        checkId: 'EXTERNAL_PROBES',
        label: copy.checks.EXTERNAL_PROBES.title,
        status: externalEval.status,
        summary: copy.checks.EXTERNAL_PROBES.reasons.external_psp_dns_unconnected,
        fixHref: externalEval.fixHref,
      },
    ],
    [copy, domainsState.eval, externalEval.fixHref, externalEval.status, healthState.eval, releasesState.eval],
  )

  const bundlePreview = useMemo(
    () =>
      buildRedactedDiagnosticBundle({
        locale,
        checkedAtIso,
        targetHostname: appliedHostname,
        checks: bundleCheckLines,
        merchantNote,
        preScrubbedUuidCount: noteScrubbedUuids,
      }),
    [appliedHostname, bundleCheckLines, checkedAtIso, locale, merchantNote, noteScrubbedUuids],
  )

  const handleCopyBundle = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyFeedback('failed')
        return
      }
      await navigator.clipboard.writeText(bundlePreview.redactedText)
      setCopyFeedback('copied')
    } catch {
      setCopyFeedback('failed')
    }
  }

  const handleSubmitTicket = async () => {
    if (submitState.status === 'submitting') return

    const trimmedSubject = subject.trim()
    if (!trimmedSubject) {
      setSubjectError('subject_required')
      subjectInputRef.current?.focus()
      return
    }
    if (trimmedSubject.length > 200) {
      setSubjectError('subject_too_long')
      subjectInputRef.current?.focus()
      return
    }

    const fingerprint = JSON.stringify([category, priority, trimmedSubject, bundlePreview.redactedText])
    let idempotencyKey: string
    if (activeIdempotencyRef.current && activeIdempotencyRef.current.fingerprint === fingerprint) {
      idempotencyKey = activeIdempotencyRef.current.key
    } else {
      idempotencyKey = createDiagnosticIdempotencyKey()
      activeIdempotencyRef.current = { fingerprint, key: idempotencyKey }
    }

    const built = buildDiagnosticTicketPayload({
      category,
      priority,
      subject: trimmedSubject,
      bundleBody: bundlePreview.redactedText,
      idempotencyKey,
    })

    if (!built.ok) {
      if (built.error === 'subject_required' || built.error === 'subject_too_long' || built.error === 'body_required') {
        setSubjectError(built.error)
      } else {
        setSubjectError('subject_required')
      }
      subjectInputRef.current?.focus()
      return
    }

    setSubjectError(null)
    setSubmitState({ status: 'submitting' })

    try {
      const response = await fetch('/api/support/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(built.payload),
      })

      if (response.status === 201 || response.status === 200) {
        const json: unknown = await response.json().catch(() => null)
        const receipt = parseDiagnosticTicketReceipt(json)
        if (!receipt) {
          setSubmitState({ status: 'error', errorKind: 'unavailable' })
          return
        }
        activeIdempotencyRef.current = null
        setSubmitState({
          status: 'submitted',
          refCode: receipt.refCode,
          deduplicated: response.status === 200,
        })
        return
      }

      if (response.status === 409) {
        activeIdempotencyRef.current = null
      }
      setSubmitState({ status: 'error', errorKind: classifyDiagnosticHttpError(response.status) })
    } catch {
      setSubmitState({ status: 'error', errorKind: 'unavailable' })
    }
  }

  const isAnyRunning = healthState.phase === 'loading' || domainsState.phase === 'loading' || releasesState.phase === 'loading'

  return (
    <div className="space-y-6">
      <DiagnosticsChecksSection
        copy={copy}
        hostnameInput={hostnameInput}
        hostnameInvalid={hostnameInvalid}
        hostnameInputRef={hostnameInputRef}
        checkedAtUtc={formatDiagnosticUtcTimestamp(checkedAtIso)}
        isAnyRunning={isAnyRunning}
        healthState={healthState}
        domainsState={domainsState}
        releasesState={releasesState}
        externalEval={externalEval}
        onHostnameInputChange={handleHostnameInputChange}
        onRunAllChecks={handleRunAllChecks}
        onRetrySingleCheck={handleRetrySingleCheck}
      />

      <DiagnosticsBundleTicketSection
        copy={copy}
        merchantNote={merchantNote}
        bundlePreview={bundlePreview}
        copyFeedback={copyFeedback}
        category={category}
        priority={priority}
        subject={subject}
        subjectError={subjectError}
        subjectInputRef={subjectInputRef}
        submitState={submitState}
        onMerchantNoteChange={handleMerchantNoteChange}
        onCopyBundle={handleCopyBundle}
        onCategoryChange={setCategory}
        onPriorityChange={handlePriorityChange}
        onSubjectChange={handleSubjectChange}
        onSubmitTicket={handleSubmitTicket}
      />
    </div>
  )
}
