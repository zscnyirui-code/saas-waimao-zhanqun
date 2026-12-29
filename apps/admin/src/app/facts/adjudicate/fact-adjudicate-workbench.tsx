'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CertificateFields } from '@/components/certificate-fields'
import { Button } from '@/components/ui/button'
import { type CertificateDetails, type CertificateProblem, certificateBody, certificateProblem, EMPTY_CERTIFICATE } from '@/lib/certificate-form'
import { classifyHighRiskCategory, factLacksEvidence, factNeedsEvidence } from '@/lib/fact-evidence-rule'
import { ConfirmAdjudicationDialog, RejectExtractionDialog, type RejectReasonCode } from './adjudication-decision-dialog'
import {
  type AdjudicableFactRow,
  type AdjudicableFactsSnapshot,
  type AdjudicationConflictGroup,
  type AdjudicationOutcome,
  buildAdjudicationConflictGroups,
  type ConfirmableOutcome,
  formatFactReferenceCode,
  isConfirmationBlockedByEvidence,
  type StoredEvidenceView,
  sameFactId,
  scrubUuidText,
  validateEvidenceReference,
  verifyConfirmReadback,
} from './fact-adjudicate-model'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { type EvidenceFileOption, evidenceLine, SourceComparisonPanel } from './source-comparison-panel'

export interface FactAdjudicateWorkbenchProps {
  locale: string
  initialSnapshot?: AdjudicableFactsSnapshot | null
  canWrite?: boolean
  /** the claim an "Add evidence" link was pressed on */
  requestedFactId?: string
  /** readable attribute names, as the facts list shows them */
  specNames?: Readonly<Record<string, string>>
}

type QueueFilter = 'all' | 'high-risk' | 'deferred'

type ErrorCode =
  | '401'
  | '403'
  | '409'
  | '503'
  | 'network'
  | 'readback-mismatch'
  | 'evidence-required'
  | 'evidence-file'
  | 'evidence-unchecked'
  | 'certificate-number'

interface AdjudicationReceipt {
  groupKey: string
  referenceCode: string
  outcome: AdjudicationOutcome
  /** two different values were on the table */
  conflict?: boolean
  readbackStatus: 'consistent' | 'mismatch' | 'local'
  evidenceRef?: string
  /** what the ledger read back as stored with this confirmation */
  storedEvidence?: readonly StoredEvidenceView[] | undefined
  /** a certification confirmed with no certificate record: it is not on the website */
  noCertificate?: boolean
  note?: string
}

type RetryAction =
  | { kind: 'load-snapshot' }
  | { kind: 'defer'; groupKey: string; targetFactId: string }
  | { kind: 'reject'; groupKey: string; targetFactId: string; reason: string; note: string }
  | {
      kind: 'confirm-decision'
      groupKey: string
      outcome: ConfirmableOutcome
      targetFactId: string
      requiresPostConfirm: boolean
      stored: boolean
      conflict?: boolean
      evidenceRef: string
      evidence?: { sourceFileId: string; reference: string } | undefined
    }

async function confirmErrorCode(res: Response, sentFile: boolean): Promise<ErrorCode> {
  if (res.status === 404 && sentFile) return 'evidence-file'
  if (res.status === 409) {
    let reason: unknown
    try {
      reason = ((await res.json()) as { reason?: unknown }).reason
    } catch {}
    if (reason === 'evidence_required') return 'evidence-required'
    if (reason === 'evidence_file_rejected') return 'evidence-file'
    if (reason === 'evidence_not_checked') return 'evidence-unchecked'
    if (reason === 'number_in_use') return 'certificate-number'
  }
  return mapHttpStatusToErrorCode(res.status)
}

function isConflictGroupDeferred(group: AdjudicationConflictGroup, deferredKeys: Readonly<Record<string, boolean>>): boolean {
  if (deferredKeys[group.groupKey]) return true
  const primary = group.sourceA ?? group.sourceB
  return Boolean(primary?.deferred)
}

function mapHttpStatusToErrorCode(status: number): ErrorCode {
  if (status === 401) return '401'
  if (status === 403) return '403'
  if (status === 409) return '409'
  if (status >= 500) return '503'
  return 'network'
}

export function FactAdjudicateWorkbench({ locale, initialSnapshot, canWrite = true, requestedFactId, specNames = {} }: FactAdjudicateWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN

  const [snapshot, setSnapshot] = useState<AdjudicableFactsSnapshot | null>(initialSnapshot ?? null)
  const [loadingSnapshot, setLoadingSnapshot] = useState<boolean>(initialSnapshot == null)
  const [submitting, setSubmitting] = useState<boolean>(false)
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all')
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null)
  // 'found' once the requested claim is selected; otherwise why nothing is
  const [linked, setLinked] = useState<'found' | 'confirmed' | 'unknown' | null>(null)
  const [deferredKeys, setDeferredKeys] = useState<Record<string, boolean>>({})
  const [evidenceByGroup, setEvidenceByGroup] = useState<Record<string, string>>({})
  const [evidenceErrorByGroup, setEvidenceErrorByGroup] = useState<Record<string, boolean>>({})
  const [pendingConfirmOutcome, setPendingConfirmOutcome] = useState<ConfirmableOutcome | null>(null)
  const [rejectDialogOpen, setRejectDialogOpen] = useState<boolean>(false)
  const [receipt, setReceipt] = useState<AdjudicationReceipt | null>(null)
  const [activeError, setActiveError] = useState<ErrorCode | null>(null)
  const [retryAction, setRetryAction] = useState<RetryAction | null>(null)

  const [evidenceFiles, setEvidenceFiles] = useState<readonly EvidenceFileOption[]>([])
  const [fileByGroup, setFileByGroup] = useState<Record<string, string>>({})
  const [fileErrorByGroup, setFileErrorByGroup] = useState<Record<string, boolean>>({})

  const evidenceInputRef = useRef<HTMLInputElement>(null)
  const fileSelectRef = useRef<HTMLSelectElement>(null)
  const inFlightRef = useRef(false)

  const loadEvidenceFiles = useCallback(async () => {
    try {
      const response = await fetch('/api/merchant/facts/evidence-files', { method: 'GET', cache: 'no-store' })
      if (!response.ok) return
      setEvidenceFiles(((await response.json()) as { files: EvidenceFileOption[] }).files)
    } catch {}
  }, [])

  const fetchSnapshot = useCallback(async (): Promise<{ ok: true; data: AdjudicableFactsSnapshot } | { ok: false; code: ErrorCode }> => {
    try {
      const response = await fetch('/api/merchant/facts', {
        method: 'GET',
        cache: 'no-store',
      })
      if (!response.ok) {
        return { ok: false, code: mapHttpStatusToErrorCode(response.status) }
      }
      const data = (await response.json()) as AdjudicableFactsSnapshot
      return { ok: true, data }
    } catch {
      return { ok: false, code: 'network' }
    }
  }, [])

  const loadInitialOrRefresh = useCallback(async () => {
    setLoadingSnapshot(true)
    setActiveError(null)
    const result = await fetchSnapshot()
    setLoadingSnapshot(false)
    if (!result.ok) {
      setActiveError(result.code)
      setRetryAction({ kind: 'load-snapshot' })
      return
    }
    setSnapshot(result.data)
    setRetryAction(null)
  }, [fetchSnapshot])

  useEffect(() => {
    if (initialSnapshot != null) return
    void loadInitialOrRefresh()
  }, [initialSnapshot, loadInitialOrRefresh])

  const allGroups = useMemo(() => buildAdjudicationConflictGroups(snapshot?.items ?? [], requestedFactId), [snapshot, requestedFactId])

  const filteredGroups = useMemo(() => {
    if (queueFilter === 'high-risk') {
      return allGroups.filter((g) => g.requiresEvidence && !isConflictGroupDeferred(g, deferredKeys))
    }
    if (queueFilter === 'deferred') {
      return allGroups.filter((g) => isConflictGroupDeferred(g, deferredKeys))
    }
    return [...allGroups].sort((a, b) => {
      const defA = isConflictGroupDeferred(a, deferredKeys) ? 1 : 0
      const defB = isConflictGroupDeferred(b, deferredKeys) ? 1 : 0
      return defA - defB
    })
  }, [allGroups, deferredKeys, queueFilter])

  const nothingPicked = Boolean(requestedFactId) && linked !== 'found' && !selectedGroupKey

  useEffect(() => {
    if (requestedFactId && linked === null) {
      if (!snapshot) return
      const group = allGroups.find((g) => g.sourceA && sameFactId(g.sourceA.id, requestedFactId) && g.sourceA.status.trim().toUpperCase() === 'DRAFT')
      if (group) setSelectedGroupKey(group.groupKey)
      // only this workspace's rows are listed, so another workspace's claim is unknown here
      const row = snapshot.items.find((item) => sameFactId(item.id, requestedFactId))
      setLinked(group ? 'found' : row?.status.trim().toUpperCase() === 'CONFIRMED' ? 'confirmed' : 'unknown')
      return
    }
    if (nothingPicked) return
    if (filteredGroups.length === 0) {
      if (allGroups.length === 0) setSelectedGroupKey(null)
      return
    }
    const existsInFiltered = selectedGroupKey && filteredGroups.some((g) => g.groupKey === selectedGroupKey)
    if (!existsInFiltered) {
      setSelectedGroupKey(filteredGroups[0]?.groupKey ?? null)
    }
  }, [allGroups, filteredGroups, selectedGroupKey, requestedFactId, linked, nothingPicked, snapshot])

  const activeGroup: AdjudicationConflictGroup | null = useMemo(() => {
    if (nothingPicked) return null
    if (!selectedGroupKey) return filteredGroups[0] ?? null
    return allGroups.find((g) => g.groupKey === selectedGroupKey) ?? filteredGroups[0] ?? null
  }, [allGroups, filteredGroups, selectedGroupKey, nothingPicked])

  const [certificateByGroup, setCertificateByGroup] = useState<Record<string, CertificateDetails>>({})
  const activeCertificate = (activeGroup && certificateByGroup[activeGroup.groupKey]) || EMPTY_CERTIFICATE
  const [certificateError, setCertificateError] = useState<{ groupKey: string; problem: CertificateProblem } | null>(null)
  const activeEvidence = activeGroup ? (evidenceByGroup[activeGroup.groupKey] ?? '') : ''
  const activeEvidenceError = activeGroup ? Boolean(evidenceErrorByGroup[activeGroup.groupKey]) : false
  const activeFileId = activeGroup ? (fileByGroup[activeGroup.groupKey] ?? '') : ''
  const activeFile = evidenceFiles.find((file) => file.id === activeFileId) ?? null
  const activeFileError = activeGroup ? Boolean(fileErrorByGroup[activeGroup.groupKey]) : false
  // a file is asked for only on rows the server stores
  const picksFile = canWrite && Boolean(activeGroup?.requiresEvidence && (activeGroup.sourceA?.origin || activeGroup.sourceB?.origin))

  useEffect(() => {
    if (picksFile && snapshot) void loadEvidenceFiles()
  }, [picksFile, snapshot, loadEvidenceFiles])

  /** The evidence that would be stored with this value; undefined when none is sent. */
  function evidenceFor(fact: AdjudicableFactRow) {
    if (!fact.origin || !factNeedsEvidence(fact) || !activeFile || !validateEvidenceReference(activeEvidence)) return undefined
    return { sourceFileId: activeFile.id, reference: activeEvidence.trim() }
  }

  const isCertificate = (fact: AdjudicableFactRow) => classifyHighRiskCategory(fact) === 'certification'

  const numberFor = (fact: AdjudicableFactRow) => activeEvidence.trim() || (fact.evidence?.find((e) => e.reference)?.reference ?? '')

  /** The certificate record sent with the confirmation, once the holder is filled in. The number is the one typed above. */
  function certificateFor(fact: AdjudicableFactRow) {
    if (!fact.origin || !isCertificate(fact) || !activeCertificate.holderName.trim()) return undefined
    const number = numberFor(fact)
    return validateEvidenceReference(number) ? certificateBody({ ...activeCertificate, number }) : undefined
  }

  function handleFileChange(fileId: string) {
    if (!activeGroup) return
    setFileByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: fileId }))
    if (fileId) setFileErrorByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: false }))
  }

  /** A file stored from the form is selected for the claim it was uploaded on. */
  async function handleUploaded(groupKey: string, fileId: string) {
    await loadEvidenceFiles()
    setFileByGroup((prev) => ({ ...prev, [groupKey]: fileId }))
    setFileErrorByGroup((prev) => ({ ...prev, [groupKey]: false }))
  }

  function handleEvidenceChange(value: string) {
    if (!activeGroup) return
    setEvidenceByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: value }))
    if (evidenceErrorByGroup[activeGroup.groupKey] && validateEvidenceReference(value)) {
      setEvidenceErrorByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: false }))
    }
  }

  function handleRequestConfirm(outcome: ConfirmableOutcome) {
    if (!activeGroup) return
    const targetFact = outcome === 'adopt-b' ? activeGroup.sourceB : activeGroup.sourceA
    if (!targetFact) return

    const targetAlreadyConfirmed = targetFact.status.trim().toUpperCase() === 'CONFIRMED' || targetFact.effectiveStatus === 'confirmed'
    const needsPostConfirm = outcome !== 'adopt-b' || !targetAlreadyConfirmed

    // a stored row is enough with what is attached already; otherwise it needs both a file and a number
    const stored = Boolean(targetFact.origin)
    if (
      needsPostConfirm &&
      (stored && factNeedsEvidence(targetFact) ? factLacksEvidence(targetFact) : isConfirmationBlockedByEvidence(targetFact, activeEvidence))
    ) {
      const badNumber = !validateEvidenceReference(activeEvidence)
      const noFile = stored && !activeFile
      if (badNumber || noFile) {
        setEvidenceErrorByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: badNumber }))
        setFileErrorByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: noFile }))
        ;(badNumber ? evidenceInputRef : fileSelectRef).current?.focus()
        return
      }
    }

    // details that cannot be saved are named on their field, never dropped or sent
    const problem = needsPostConfirm && stored && isCertificate(targetFact) ? certificateProblem(activeCertificate, numberFor(targetFact)) : null
    setCertificateError(problem ? { groupKey: activeGroup.groupKey, problem } : null)
    if (problem) {
      // the number has its field in the evidence step, the rest sit in the certificate fields
      if (problem === 'number') setEvidenceErrorByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: true }))
      if (problem === 'number') evidenceInputRef.current?.focus()
      return
    }

    setFileErrorByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: false }))
    setEvidenceErrorByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: false }))
    setPendingConfirmOutcome(outcome)
  }

  const executeConfirmDecision = useCallback(
    async (params: {
      groupKey: string
      outcome: ConfirmableOutcome
      targetFactId: string
      requiresPostConfirm: boolean
      stored: boolean
      conflict?: boolean
      evidenceRef: string
      evidence?: { sourceFileId: string; reference: string } | undefined
      certificate?: ReturnType<typeof certificateBody> | undefined
    }) => {
      if (inFlightRef.current) return
      inFlightRef.current = true
      setSubmitting(true)
      setActiveError(null)
      setPendingConfirmOutcome(null)

      try {
        if (params.requiresPostConfirm) {
          const confirmRes = await fetch(`/api/merchant/facts/${encodeURIComponent(params.targetFactId)}/confirm`, {
            method: 'POST',
            mode: 'same-origin',
            cache: 'no-store',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ evidence: params.evidence, certificate: params.certificate }),
          })

          if (!confirmRes.ok) {
            const errCode = await confirmErrorCode(confirmRes, Boolean(params.evidence))
            if (errCode === 'evidence-file') void loadEvidenceFiles()
            setActiveError(errCode)
            setRetryAction({ kind: 'confirm-decision', ...params })
            setSubmitting(false)
            return
          }
        }

        if (params.stored) {
          const chooseRes = await fetch(`/api/merchant/facts/${encodeURIComponent(params.targetFactId)}/choose`, {
            method: 'POST',
            mode: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          })
          if (!chooseRes.ok) {
            setActiveError(mapHttpStatusToErrorCode(chooseRes.status))
            setRetryAction({ kind: 'confirm-decision', ...params, requiresPostConfirm: false })
            setSubmitting(false)
            return
          }
        }

        const readback = await fetchSnapshot()
        if (!readback.ok) {
          setActiveError(readback.code)
          setRetryAction({ kind: 'confirm-decision', ...params })
          setSubmitting(false)
          return
        }

        setSnapshot(readback.data)
        // a stored row's receipt names only what the ledger read back, never what was merely typed
        const typedRef = !params.stored && params.evidenceRef ? scrubUuidText(params.evidenceRef, '') : undefined
        const storedEvidence = params.requiresPostConfirm ? readback.data.items.find((item) => item.id === params.targetFactId)?.evidence : undefined
        const verification = verifyConfirmReadback(readback.data, params.targetFactId)
        if (!verification.consistent) {
          setActiveError('readback-mismatch')
          setRetryAction({ kind: 'confirm-decision', ...params })
          setReceipt({
            groupKey: params.groupKey,
            referenceCode: formatFactReferenceCode(params.targetFactId),
            outcome: params.outcome,
            readbackStatus: 'mismatch',
            evidenceRef: typedRef,
          })
          setSubmitting(false)
          return
        }

        setDeferredKeys((prev) => {
          if (!prev[params.groupKey]) return prev
          const next = { ...prev }
          delete next[params.groupKey]
          return next
        })
        setRetryAction(null)
        setReceipt({
          groupKey: params.groupKey,
          referenceCode: formatFactReferenceCode(params.targetFactId),
          outcome: params.outcome,
          conflict: Boolean(params.conflict),
          readbackStatus: 'consistent',
          evidenceRef: typedRef,
          storedEvidence,
          noCertificate:
            params.requiresPostConfirm &&
            readback.data.items.some((item) => item.id === params.targetFactId && classifyHighRiskCategory(item) === 'certification') &&
            !storedEvidence?.some((item) => item.kind === 'CERTIFICATE'),
        })
      } catch {
        setActiveError('network')
        setRetryAction({ kind: 'confirm-decision', ...params })
      } finally {
        inFlightRef.current = false
        setSubmitting(false)
      }
    },
    [fetchSnapshot, loadEvidenceFiles],
  )

  /** The confirm dialog names only the number and file that will really be recorded. */
  function dialogEvidence() {
    const target = pendingConfirmOutcome === 'adopt-b' ? activeGroup?.sourceB : activeGroup?.sourceA
    if (!target?.origin) return { evidenceRef: activeEvidence, evidenceFileName: null }
    const sent = evidenceFor(target)
    return { evidenceRef: sent?.reference ?? '', evidenceFileName: sent ? (activeFile?.fileName ?? null) : null }
  }

  function handleConfirmModalSubmit() {
    if (!activeGroup || !pendingConfirmOutcome) return
    const targetFact = pendingConfirmOutcome === 'adopt-b' ? activeGroup.sourceB : activeGroup.sourceA
    if (!targetFact) return
    const targetAlreadyConfirmed = targetFact.status.trim().toUpperCase() === 'CONFIRMED' || targetFact.effectiveStatus === 'confirmed'
    const requiresPostConfirm = pendingConfirmOutcome !== 'adopt-b' || !targetAlreadyConfirmed

    void executeConfirmDecision({
      groupKey: activeGroup.groupKey,
      outcome: pendingConfirmOutcome,
      targetFactId: targetFact.id,
      requiresPostConfirm,
      stored: Boolean(targetFact.origin),
      conflict: activeGroup.hasValueConflict,
      evidenceRef: activeEvidence.trim(),
      evidence: requiresPostConfirm ? evidenceFor(targetFact) : undefined,
      certificate: requiresPostConfirm ? certificateFor(targetFact) : undefined,
    })
  }

  const executeReject = useCallback(
    async (params: { groupKey: string; targetFactId: string; reason: string; note: string }) => {
      setSubmitting(true)
      setActiveError(null)
      setReceipt(null)
      const retry: RetryAction = { kind: 'reject', ...params }
      try {
        const res = await fetch(`/api/merchant/facts/${encodeURIComponent(params.targetFactId)}/reject`, {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: params.reason }),
        })
        if (!res.ok) {
          setActiveError(mapHttpStatusToErrorCode(res.status))
          setRetryAction(retry)
          return
        }
        const readback = await fetchSnapshot()
        if (!readback.ok) {
          setActiveError(readback.code)
          setRetryAction({ kind: 'load-snapshot' })
          return
        }
        setSnapshot(readback.data)
        setRetryAction(null)
        setReceipt({
          groupKey: params.groupKey,
          referenceCode: formatFactReferenceCode(params.targetFactId),
          outcome: 'reject',
          readbackStatus: 'consistent',
          note: params.note,
        })
      } catch {
        setActiveError('network')
        setRetryAction(retry)
      } finally {
        setSubmitting(false)
      }
    },
    [fetchSnapshot],
  )

  function handleRejectModalSubmit(payload: { reason: RejectReasonCode; note: string }) {
    if (!activeGroup) return
    const stored = activeGroup.sourceA
    if (stored?.origin) {
      setRejectDialogOpen(false)
      void executeReject({
        groupKey: activeGroup.groupKey,
        targetFactId: stored.id,
        reason: `${payload.reason}: ${payload.note.trim()}`,
        note: scrubUuidText(payload.note),
      })
      return
    }
    const refId = activeGroup.sourceA?.id ?? activeGroup.sourceB?.id ?? activeGroup.groupKey
    setRejectDialogOpen(false)
    setActiveError(null)
    setReceipt({
      groupKey: activeGroup.groupKey,
      referenceCode: formatFactReferenceCode(refId),
      outcome: 'reject',
      readbackStatus: 'local',
      note: scrubUuidText(payload.note),
    })
  }

  const executeDefer = useCallback(
    async (params: { groupKey: string; targetFactId: string }): Promise<boolean> => {
      setSubmitting(true)
      setActiveError(null)
      setReceipt(null)
      const retry: RetryAction = { kind: 'defer', ...params }
      try {
        const res = await fetch(`/api/merchant/facts/${encodeURIComponent(params.targetFactId)}/defer`, {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
        if (!res.ok) {
          setActiveError(mapHttpStatusToErrorCode(res.status))
          setRetryAction(retry)
          return false
        }
        const readback = await fetchSnapshot()
        if (!readback.ok) {
          setActiveError(readback.code)
          setRetryAction({ kind: 'load-snapshot' })
          return false
        }
        setSnapshot(readback.data)
        setDeferredKeys((prev) => ({ ...prev, [params.groupKey]: true }))
        setRetryAction(null)
        setReceipt({
          groupKey: params.groupKey,
          referenceCode: formatFactReferenceCode(params.targetFactId),
          outcome: 'defer',
          readbackStatus: 'consistent',
        })
        return true
      } catch {
        setActiveError('network')
        setRetryAction(retry)
        return false
      } finally {
        setSubmitting(false)
      }
    },
    [fetchSnapshot],
  )

  function handleDeferActiveGroup() {
    if (!activeGroup) return
    const currentKey = activeGroup.groupKey
    const primary = activeGroup.sourceA ?? activeGroup.sourceB
    const nextCandidate = filteredGroups.find((g) => g.groupKey !== currentKey && !isConflictGroupDeferred(g, deferredKeys))
    if (primary?.origin) {
      void executeDefer({ groupKey: currentKey, targetFactId: primary.id }).then((ok) => {
        if (ok && nextCandidate) {
          setSelectedGroupKey(nextCandidate.groupKey)
        }
      })
      return
    }
    const refId = primary?.id ?? currentKey
    setDeferredKeys((prev) => ({ ...prev, [currentKey]: true }))
    setActiveError(null)
    setReceipt({
      groupKey: currentKey,
      referenceCode: formatFactReferenceCode(refId),
      outcome: 'defer',
      readbackStatus: 'local',
    })

    if (nextCandidate) {
      setSelectedGroupKey(nextCandidate.groupKey)
    }
  }

  function handleRetry() {
    if (!retryAction) {
      void loadInitialOrRefresh()
      return
    }
    if (retryAction.kind === 'load-snapshot') {
      void loadInitialOrRefresh()
      return
    }
    if (retryAction.kind === 'defer') {
      void executeDefer(retryAction)
      return
    }
    if (retryAction.kind === 'reject') {
      void executeReject(retryAction)
      return
    }
    void executeConfirmDecision(retryAction)
  }

  function resolveErrorMessage(code: ErrorCode): string {
    if (code === '401') return copy.errors.status401
    if (code === '403') return copy.errors.status403
    if (code === '409') return copy.errors.status409
    if (code === '503') return copy.errors.status503
    if (code === 'evidence-required') return copy.errors.evidenceRequired
    if (code === 'evidence-file') return copy.errors.evidenceFile
    if (code === 'certificate-number') return copy.errors.certificateNumber
    if (code === 'evidence-unchecked') return copy.errors.evidenceUnchecked
    if (code === 'readback-mismatch') return copy.errors.readbackMismatch
    return copy.errors.network
  }

  function resolveReceiptMessage(rec: AdjudicationReceipt): string {
    if (rec.outcome === 'adopt-a') return rec.conflict ? copy.receipt.adoptAConsistent : copy.receipt.confirmedConsistent
    if (rec.outcome === 'adopt-b') return copy.receipt.adoptBConsistent
    if (rec.outcome === 'keep-both') return copy.receipt.keepBothConsistent
    if (rec.outcome === 'reject') return rec.readbackStatus === 'consistent' ? copy.receipt.rejectedStored : copy.receipt.rejectedLocal
    return copy.receipt.deferredLocal
  }

  const attributeName = (key: string) => specNames[key] ?? key.replace(/^x_/, '')

  const highRiskCount = allGroups.filter((g) => g.requiresEvidence).length
  const deferredCount = allGroups.filter((g) => isConflictGroupDeferred(g, deferredKeys)).length
  const confirmedCount = snapshot?.counts.confirmed ?? 0

  return (
    <div data-fact-adjudicate-workbench="" className="mt-5 max-w-6xl space-y-5">
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.summary.pendingConflicts}</p>
          <p className="mt-1 text-2xl font-semibold text-ink">{allGroups.length}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.summary.highRiskGuards}</p>
          <p className="mt-1 text-2xl font-semibold text-danger">{highRiskCount}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.summary.confirmedLedger}</p>
          <p className="mt-1 text-2xl font-semibold text-ink">{confirmedCount}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.summary.deferredItems}</p>
          <p className="mt-1 text-2xl font-semibold text-ink">{deferredCount}</p>
        </div>
      </section>

      {activeError ? (
        <div
          role="alert"
          data-adjudicate-error=""
          data-error-code={activeError}
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/40 bg-danger/10 p-4 text-sm text-ink"
        >
          <p className="font-medium text-danger">{resolveErrorMessage(activeError)}</p>
          <Button
            type="button"
            variant="outline"
            data-adjudicate-retry=""
            disabled={submitting || loadingSnapshot}
            onClick={handleRetry}
            className="min-h-11 bg-surface"
          >
            {copy.errors.retry}
          </Button>
        </div>
      ) : null}

      {receipt && receipt.readbackStatus !== 'mismatch' ? (
        <output
          aria-live="polite"
          data-adjudicate-receipt=""
          data-receipt-outcome={receipt.outcome}
          data-readback-status={receipt.readbackStatus}
          className="block rounded-[var(--radius-card)] border border-brand/40 bg-surface p-4 text-sm shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium text-ink">{resolveReceiptMessage(receipt)}</p>
            <span className="font-mono text-xs text-ink-muted">{receipt.referenceCode}</span>
          </div>
          {receipt.evidenceRef ? (
            <p className="mt-1 font-mono text-xs text-ink-muted">
              {copy.receipt.evidenceTag}: {receipt.evidenceRef}
            </p>
          ) : null}
          {receipt.storedEvidence?.length ? (
            <ul data-receipt-evidence="" className="mt-1 space-y-0.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
              {receipt.storedEvidence.map((item) => (
                <li key={item.id}>
                  {copy.receipt.evidenceTag}: {evidenceLine(item, copy)}
                </li>
              ))}
            </ul>
          ) : null}
          {receipt.noCertificate ? (
            <p data-receipt-no-certificate="" className="mt-1 text-xs text-warn">
              {copy.receipt.noCertificate}
            </p>
          ) : null}
          {receipt.note ? (
            <p className="mt-1 text-xs text-ink-muted">
              {copy.receipt.noteTag}: {receipt.note}
            </p>
          ) : null}
        </output>
      ) : null}

      {nothingPicked && (linked === 'confirmed' || linked === 'unknown') ? (
        <p role="status" data-linked-fact={linked} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink">
          {copy.linked[linked]}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <aside className="space-y-3 xl:col-span-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink">{copy.queue.heading}</h2>
            <Button
              type="button"
              variant="outline"
              data-adjudicate-refresh=""
              disabled={loadingSnapshot || submitting}
              onClick={() => void loadInitialOrRefresh()}
              className="min-h-11 text-xs"
            >
              {copy.summary.refresh}
            </Button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(['all', 'high-risk', 'deferred'] as const).map((filterKey) => {
              const active = queueFilter === filterKey
              const label = filterKey === 'all' ? copy.filters.all : filterKey === 'high-risk' ? copy.filters.highRisk : copy.filters.deferred
              return (
                <button
                  key={filterKey}
                  type="button"
                  data-queue-filter={filterKey}
                  aria-pressed={active}
                  onClick={() => setQueueFilter(filterKey)}
                  className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3 text-xs font-medium ${
                    active ? 'border-brand bg-brand/10 text-brand' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  {label}
                </button>
              )
            })}
          </div>

          {loadingSnapshot ? (
            <div className="rounded-[var(--radius-card)] border border-line bg-surface p-5 text-xs text-ink-muted">{copy.queue.loading}</div>
          ) : filteredGroups.length === 0 ? (
            <div className="rounded-[var(--radius-card)] border border-line bg-surface p-5 text-xs text-ink-muted">
              {allGroups.length === 0 ? copy.queue.emptyAll : copy.queue.emptyFiltered}
            </div>
          ) : (
            <ul className="space-y-2">
              {filteredGroups.map((group) => {
                const isSelected = activeGroup?.groupKey === group.groupKey
                const isDeferred = isConflictGroupDeferred(group, deferredKeys)
                const riskClass =
                  group.riskLevel === 'HIGH'
                    ? 'border-danger/40 bg-danger/10 text-danger'
                    : group.riskLevel === 'MEDIUM'
                      ? 'border-warning/40 bg-warning/10 text-warning'
                      : 'border-line bg-surface-muted text-ink-muted'

                return (
                  <li key={group.groupKey}>
                    <button
                      type="button"
                      data-conflict-item=""
                      data-conflict-key={group.groupKey}
                      data-risk-tier={group.riskLevel}
                      data-conflict-deferred={isDeferred ? 'true' : 'false'}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => setSelectedGroupKey(group.groupKey)}
                      className={`ui-interactive min-h-11 w-full rounded-[var(--radius-card)] border p-3.5 text-left transition ${
                        isSelected ? 'border-brand bg-surface shadow-[var(--shadow-card)]' : 'border-line bg-surface hover:bg-surface-hover'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${riskClass}`}>{copy.risk[group.riskLevel]}</span>
                        <span className="text-xs text-ink-subtle">
                          {isDeferred ? copy.queue.deferredBadge : group.hasValueConflict ? copy.queue.conflictBadge : copy.queue.candidateOnlyBadge}
                        </span>
                      </div>
                      <p className="mt-2 text-sm font-semibold text-ink [overflow-wrap:anywhere]">{group.subjectLabel}</p>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-ink-muted">{attributeName(group.attributeKey)}</span>
                        {group.requiresEvidence ? <span className="text-xs font-medium text-warning">{copy.queue.evidenceRequiredBadge}</span> : null}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>

        <div className="xl:col-span-8">
          <SourceComparisonPanel
            locale={locale}
            canWrite={canWrite}
            group={activeGroup}
            attributeName={activeGroup ? attributeName(activeGroup.attributeKey) : ''}
            onUploaded={handleUploaded}
            certificateFields={
              canWrite && activeGroup?.sourceA?.origin && isCertificate(activeGroup.sourceA) ? (
                <CertificateFields
                  key={activeGroup.groupKey}
                  locale={locale}
                  value={activeCertificate}
                  onChange={(next) => setCertificateByGroup((prev) => ({ ...prev, [activeGroup.groupKey]: next }))}
                  disabled={submitting}
                  withNumber={false}
                  problem={certificateError?.groupKey === activeGroup.groupKey ? certificateError.problem : null}
                />
              ) : null
            }
            evidenceRef={activeEvidence}
            evidenceError={activeEvidenceError}
            evidenceInputRef={evidenceInputRef}
            picksFile={picksFile}
            files={evidenceFiles}
            fileId={activeFileId}
            fileError={activeFileError}
            fileSelectRef={fileSelectRef}
            onFileChange={handleFileChange}
            submitting={submitting}
            copy={copy}
            onEvidenceChange={handleEvidenceChange}
            onRequestConfirm={handleRequestConfirm}
            onRequestReject={() => setRejectDialogOpen(true)}
            onDefer={handleDeferActiveGroup}
          />
        </div>
      </div>

      <ConfirmAdjudicationDialog
        locale={locale}
        open={pendingConfirmOutcome !== null}
        outcome={pendingConfirmOutcome}
        group={activeGroup}
        {...dialogEvidence()}
        submitting={submitting}
        copy={copy}
        onClose={() => setPendingConfirmOutcome(null)}
        onConfirm={handleConfirmModalSubmit}
      />

      <RejectExtractionDialog open={rejectDialogOpen} copy={copy} onClose={() => setRejectDialogOpen(false)} onSubmitReject={handleRejectModalSubmit} />
    </div>
  )
}
