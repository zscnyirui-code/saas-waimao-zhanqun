'use client'

import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { evidenceHref } from '@/lib/fact-evidence-rule'
import { shownFactValue } from '@/lib/fact-value-text'
import { DowngradeUnverifiedDialog } from './intake-parse-dialogs'
import {
  ALL_STANDARD_FACT_FIELDS,
  applyParseJobRetryResult,
  buildCreateFactPayload,
  buildParseJobRetryEndpoint,
  type ColumnMappingState,
  DNT_ROUTE,
  detectIntakeSourceKind,
  evaluateParseJobRetryEligibility,
  FACTS_LEDGER_ROUTE,
  type FailedIntakeRowDraft,
  formatLocalizedColumnHeader,
  formatReferenceBadge,
  type IntakeCandidateFact,
  type IntakeParseJobRecord,
  type IntakeParseLocale,
  inferDefaultColumnMapping,
  isSoleEvidenceFact,
  mapParseJobDisplayStatus,
  mapSnapshotItemsToCandidates,
  type ParseJobBackendStatus,
  partitionMappedPreviewRows,
  REQUIRED_MAPPING_FIELDS,
  resolveDocumentParserAvailability,
  type SheetParsePreview,
  type SoleEvidenceImpactReport,
  type StandardFactFieldKey,
  scrubUuidText,
  selectCandidateIdsBySource,
  validateColumnMapping,
  validateIntakeRowDraft,
  validateNewEvidenceCode,
  validateRejectionReason,
} from './intake-parse-model'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export interface IntakeParseWorkbenchProps {
  readonly locale: IntakeParseLocale
  readonly documentParserConfigured?: boolean
  readonly readOnlyMember?: boolean
  readonly autoFetch?: boolean
  readonly initialColumnMapping?: ColumnMappingState
  readonly initialJobs?: readonly IntakeParseJobRecord[]
  readonly initialSheetPreview?: SheetParsePreview | null
  readonly initialCandidates?: readonly IntakeCandidateFact[]
  readonly initialImpactByFactId?: Readonly<Record<string, SoleEvidenceImpactReport>>
}

type WorkbenchErrorKind = '403' | '409' | '500' | 'network'

function classifyHttpFailure(status: number): WorkbenchErrorKind {
  if (status === 401 || status === 403) return '403'
  if (status === 409) return '409'
  return '500'
}

const EMPTY_JOBS: readonly IntakeParseJobRecord[] = []
const EMPTY_IMPACTS: Readonly<Record<string, SoleEvidenceImpactReport>> = {}

export function IntakeParseWorkbench({
  locale,
  documentParserConfigured = false,
  readOnlyMember = false,
  autoFetch = true,
  initialColumnMapping,
  initialJobs = EMPTY_JOBS,
  initialSheetPreview = null,
  initialCandidates,
  initialImpactByFactId = EMPTY_IMPACTS,
}: IntakeParseWorkbenchProps) {
  const uid = useId()
  const copy = locale === 'en' ? en : zhCN
  const availability = useMemo(() => resolveDocumentParserAvailability(documentParserConfigured), [documentParserConfigured])

  const sheetPreview = initialSheetPreview
  const [jobs, setJobs] = useState<readonly IntakeParseJobRecord[]>(initialJobs)
  const [columnMapping, setColumnMapping] = useState<ColumnMappingState>(() => {
    if (initialColumnMapping) return initialColumnMapping
    if (initialSheetPreview) return inferDefaultColumnMapping(initialSheetPreview.columns)
    return {}
  })

  const [failedRows, setFailedRows] = useState<readonly FailedIntakeRowDraft[]>([])
  const failedRowsRef = useRef<readonly FailedIntakeRowDraft[]>([])
  failedRowsRef.current = failedRows

  const importedRowIdsRef = useRef<Set<string>>(new Set())

  const [candidates, setCandidates] = useState<readonly IntakeCandidateFact[]>(initialCandidates ?? [])
  const [selectedFactIds, setSelectedFactIds] = useState<readonly string[]>([])
  const [rejectDraftByFactId, setRejectDraftByFactId] = useState<Readonly<Record<string, string>>>({})
  const [rejectErrorByFactId, setRejectErrorByFactId] = useState<Readonly<Record<string, boolean>>>({})

  const [impactByFactId, setImpactByFactId] = useState<Readonly<Record<string, SoleEvidenceImpactReport>>>(initialImpactByFactId)
  const [evidenceInputByFactId, setEvidenceInputByFactId] = useState<Readonly<Record<string, string>>>({})
  const [evidenceErrorByFactId, setEvidenceErrorByFactId] = useState<Readonly<Record<string, boolean>>>({})
  const [downgradeTargetId, setDowngradeTargetId] = useState<string | null>(null)

  const [forbiddenLocked, setForbiddenLocked] = useState<boolean>(false)
  const [workbenchError, setWorkbenchError] = useState<WorkbenchErrorKind | null>(null)
  // the first refused claim; the link opens it
  const [evidenceNeeded, setEvidenceNeeded] = useState<string | null>(null)
  const [busy, setBusy] = useState<boolean>(false)
  const [activeJobRetryId, setActiveJobRetryId] = useState<string | null>(null)
  const [activeRowResubmitId, setActiveRowResubmitId] = useState<string | null>(null)

  // 当外部切换预览数据源或初始快照时同步重置衍生状态。
  const prevPreviewJobIdRef = useRef<string | null>(initialSheetPreview?.jobId ?? null)
  useEffect(() => {
    const nextJobId = initialSheetPreview?.jobId ?? null
    if (prevPreviewJobIdRef.current !== nextJobId) {
      prevPreviewJobIdRef.current = nextJobId
      importedRowIdsRef.current = new Set()
      setFailedRows([])
      if (initialColumnMapping) {
        setColumnMapping(initialColumnMapping)
      } else if (initialSheetPreview) {
        setColumnMapping(inferDefaultColumnMapping(initialSheetPreview.columns))
      } else {
        setColumnMapping({})
      }
    }
  }, [initialColumnMapping, initialSheetPreview])

  useEffect(() => {
    setJobs(initialJobs)
  }, [initialJobs])

  useEffect(() => {
    if (initialCandidates !== undefined) {
      setCandidates(initialCandidates)
      setSelectedFactIds([])
    }
  }, [initialCandidates])

  useEffect(() => {
    setImpactByFactId(initialImpactByFactId)
  }, [initialImpactByFactId])

  // 同步互斥锁：同一事件循环内的连续点击立即拦截，杜绝并发重复写请求。
  const inFlightRef = useRef<boolean>(false)

  const readOnlyLocked = readOnlyMember || forbiddenLocked
  const mappingValidation = useMemo(() => validateColumnMapping(columnMapping), [columnMapping])

  const loadCandidatesSnapshot = useCallback(async () => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setBusy(true)
    setWorkbenchError(null)
    try {
      const res = await fetch('/api/merchant/facts', {
        method: 'GET',
        cache: 'no-store',
        mode: 'same-origin',
      })
      if (!res.ok) {
        const errKind = classifyHttpFailure(res.status)
        if (errKind === '403') setForbiddenLocked(true)
        setWorkbenchError(errKind)
        return
      }
      const data = (await res.json()) as unknown
      setCandidates(mapSnapshotItemsToCandidates(data))
    } catch {
      setWorkbenchError('network')
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    if (!autoFetch || initialCandidates !== undefined) return
    void loadCandidatesSnapshot()
  }, [autoFetch, initialCandidates, loadCandidatesSnapshot])

  // 只列影响范围确实已知的事实：待同步页面与报价单接口不按事实区分，不能拿来当某一条事实的引用清单。
  const soleEvidenceFacts = useMemo(
    () => candidates.filter((item) => isSoleEvidenceFact(item) && impactByFactId[item.id] !== undefined),
    [candidates, impactByFactId],
  )

  function handleChangeColumnMapping(columnId: string, nextField: StandardFactFieldKey) {
    if (readOnlyLocked) return
    setColumnMapping((prev) => ({
      ...prev,
      [columnId]: nextField,
    }))
  }

  async function handleRetryParseJob(jobId: string) {
    if (readOnlyLocked || inFlightRef.current) return
    const targetJob = jobs.find((j) => j.jobId === jobId)
    if (!targetJob) return
    const eligibility = evaluateParseJobRetryEligibility(targetJob, inFlightRef.current, readOnlyLocked)
    if (!eligibility.canRetry) return
    const endpoint = buildParseJobRetryEndpoint(jobId)
    if (!endpoint) return

    inFlightRef.current = true
    setBusy(true)
    setActiveJobRetryId(jobId)
    setWorkbenchError(null)
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!res.ok) {
        const errKind = classifyHttpFailure(res.status)
        if (errKind === '403') setForbiddenLocked(true)
        setWorkbenchError(errKind)
        return
      }
      const payload = (await res.json()) as {
        job?: { readonly id?: string; readonly attempt?: number; readonly status?: ParseJobBackendStatus }
      }
      const nextJob = payload.job
      const nextId = typeof nextJob?.id === 'string' ? nextJob.id : jobId
      const nextAttempt = typeof nextJob?.attempt === 'number' ? nextJob.attempt : targetJob.attempt + 1
      const nextStatus: ParseJobBackendStatus = nextJob?.status ?? 'PENDING'

      setJobs((prev) =>
        applyParseJobRetryResult(prev, jobId, {
          id: nextId,
          attempt: nextAttempt,
          status: nextStatus,
        }),
      )
    } catch {
      setWorkbenchError('network')
    } finally {
      inFlightRef.current = false
      setBusy(false)
      setActiveJobRetryId(null)
    }
  }

  async function postSingleDraftRow(
    row: FailedIntakeRowDraft,
  ): Promise<{ readonly ok: true; readonly candidate: IntakeCandidateFact } | { readonly ok: false; readonly errorKind: WorkbenchErrorKind }> {
    try {
      const res = await fetch('/api/merchant/facts', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildCreateFactPayload(row)),
      })
      if (!res.ok) {
        return { ok: false, errorKind: classifyHttpFailure(res.status) }
      }
      const data = (await res.json()) as { fact?: Record<string, unknown> }
      const factRec = data.fact ?? {}
      const id = typeof factRec.id === 'string' ? factRec.id : `draft-${row.rowId}`
      const cleanSource = scrubUuidText(row.evidenceSource || row.sourceFileName, 'spreadsheet')
      const candidate: IntakeCandidateFact = {
        id,
        subjectType: 'COMPANY',
        subjectId: null,
        subjectLabel: null,
        attributeKey: scrubUuidText(row.attributeKey, 'attribute'),
        valueDisplay: scrubUuidText(row.valueDisplay, ''),
        sourceKey: cleanSource,
        sourceLabel: cleanSource,
        status: 'pending',
        validUntil: row.validUntil.trim() || null,
        evidenceCount: 2,
        evidenceMissing: false,
        evidenceDocumentRef: cleanSource,
        updatedAtIso: typeof factRec.updatedAtIso === 'string' ? factRec.updatedAtIso : '',
      }
      return { ok: true, candidate }
    } catch {
      return { ok: false, errorKind: 'network' }
    }
  }

  async function handleConfirmMapping() {
    if (!sheetPreview || !mappingValidation.canProceed || readOnlyLocked || inFlightRef.current) return

    const partitioned = partitionMappedPreviewRows(sheetPreview, columnMapping, importedRowIdsRef.current)
    setFailedRows(partitioned.failedRows)
    if (partitioned.readyRows.length === 0) {
      return
    }

    inFlightRef.current = true
    setBusy(true)
    setWorkbenchError(null)

    const createdCandidates: IntakeCandidateFact[] = []
    const retryableFailures: FailedIntakeRowDraft[] = [...partitioned.failedRows]

    try {
      for (const row of partitioned.readyRows) {
        const result = await postSingleDraftRow(row)
        if (result.ok) {
          importedRowIdsRef.current.add(row.rowId)
          createdCandidates.push(result.candidate)
        } else {
          if (result.errorKind === '403') {
            setForbiddenLocked(true)
          }
          setWorkbenchError(result.errorKind)
          retryableFailures.push(row)
        }
      }
      if (createdCandidates.length > 0) {
        setCandidates((prev) => [...createdCandidates, ...prev])
      }
      setFailedRows(retryableFailures)
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  function handleUpdateFailedRowField(rowId: string, field: 'attributeKey' | 'valueDisplay' | 'evidenceSource' | 'validUntil', value: string) {
    if (readOnlyLocked) return
    setFailedRows((prev) =>
      prev.map((row) => {
        if (row.rowId !== rowId) return row
        const updated = { ...row, [field]: value }
        const nextErrors = validateIntakeRowDraft(updated)
        return { ...updated, errorCodes: nextErrors }
      }),
    )
  }

  async function handleResubmitFailedRow(rowId: string) {
    if (readOnlyLocked || inFlightRef.current) return
    const targetRow = failedRowsRef.current.find((r) => r.rowId === rowId)
    if (!targetRow) return

    const errorCodes = validateIntakeRowDraft(targetRow)
    if (errorCodes.length > 0) {
      setFailedRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, errorCodes } : r)))
      return
    }

    inFlightRef.current = true
    setBusy(true)
    setActiveRowResubmitId(rowId)
    setWorkbenchError(null)
    try {
      const result = await postSingleDraftRow(targetRow)
      if (!result.ok) {
        if (result.errorKind === '403') setForbiddenLocked(true)
        setWorkbenchError(result.errorKind)
        return
      }
      importedRowIdsRef.current.add(rowId)
      setFailedRows((prev) => prev.filter((r) => r.rowId !== rowId))
      setCandidates((prev) => [result.candidate, ...prev])
    } finally {
      inFlightRef.current = false
      setBusy(false)
      setActiveRowResubmitId(null)
    }
  }

  const distinctPendingSources = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of candidates) {
      if (item.status !== 'pending') continue
      const cleanKey = scrubUuidText(item.sourceKey, item.sourceKey)
      const cleanLabel = scrubUuidText(item.sourceLabel, cleanKey)
      if (!map.has(cleanKey)) {
        map.set(cleanKey, cleanLabel)
      }
    }
    return Array.from(map.entries()).map(([sourceKey, sourceLabel]) => ({ sourceKey, sourceLabel }))
  }, [candidates])
  // 'ledger-intake' 是没有来源文件时的内部占位，界面上写成人话。
  const sourceName = (label: string) => (label === 'ledger-intake' ? copy.candidates.manualSource : scrubUuidText(label))

  const selectedSet = useMemo(() => new Set(selectedFactIds), [selectedFactIds])

  function handleToggleCandidateSelection(factId: string, checked: boolean) {
    if (readOnlyLocked) return
    setSelectedFactIds((prev) => {
      if (checked) return prev.includes(factId) ? prev : [...prev, factId]
      return prev.filter((id) => id !== factId)
    })
  }

  function handleSelectSameSource(sourceKey: string) {
    if (readOnlyLocked) return
    const matchingIds = selectCandidateIdsBySource(candidates, sourceKey)
    setSelectedFactIds(matchingIds)
  }

  async function handleBatchConfirmSelected() {
    if (readOnlyLocked || inFlightRef.current || selectedFactIds.length === 0) return
    const pendingTargets = candidates.filter((c) => c.status === 'pending' && selectedSet.has(c.id))
    if (pendingTargets.length === 0) return

    inFlightRef.current = true
    setBusy(true)
    setWorkbenchError(null)
    setEvidenceNeeded(null)

    const confirmedSet = new Set<string>()
    try {
      for (const fact of pendingTargets) {
        const res = await fetch(`/api/merchant/facts/${encodeURIComponent(fact.id)}/confirm`, {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
        if (res.status === 409) {
          // a claim that needs evidence stays pending; the others still go through
          let reason: unknown
          try {
            reason = ((await res.json()) as { reason?: unknown }).reason
          } catch {}
          if (typeof reason === 'string' && reason.startsWith('evidence_')) {
            setEvidenceNeeded((first) => first ?? fact.id)
            continue
          }
        }
        if (!res.ok) {
          const errKind = classifyHttpFailure(res.status)
          if (errKind === '403') setForbiddenLocked(true)
          setWorkbenchError(errKind)
          break
        }
        confirmedSet.add(fact.id)
      }

      if (confirmedSet.size > 0) {
        setCandidates((prev) => prev.map((item) => (confirmedSet.has(item.id) ? { ...item, status: 'confirmed' } : item)))
        setSelectedFactIds((prev) => prev.filter((id) => !confirmedSet.has(id)))
      }
    } catch {
      setWorkbenchError('network')
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  async function handleRejectCandidate(factId: string) {
    if (readOnlyLocked || inFlightRef.current) return
    const rawReason = rejectDraftByFactId[factId] ?? ''
    if (!validateRejectionReason(rawReason)) {
      setRejectErrorByFactId((prev) => ({ ...prev, [factId]: true }))
      return
    }
    const cleanReason = scrubUuidText(rawReason.trim())
    setRejectErrorByFactId((prev) => ({ ...prev, [factId]: false }))
    inFlightRef.current = true
    setBusy(true)
    setWorkbenchError(null)
    try {
      const res = await fetch(`/api/merchant/facts/${encodeURIComponent(factId)}/reject`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: cleanReason }),
      })
      if (!res.ok) {
        const errKind = classifyHttpFailure(res.status)
        if (errKind === '403') setForbiddenLocked(true)
        setWorkbenchError(errKind)
        return
      }
    } catch {
      setWorkbenchError('network')
      return
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
    setCandidates((prev) =>
      prev.map((item) =>
        item.id === factId
          ? {
              ...item,
              status: 'rejected',
              rejectionReason: cleanReason,
            }
          : item,
      ),
    )
    setSelectedFactIds((prev) => prev.filter((id) => id !== factId))
  }

  async function handleSubmitNewEvidence(factId: string) {
    if (readOnlyLocked || inFlightRef.current) return
    const rawCode = evidenceInputByFactId[factId] ?? ''
    if (!validateNewEvidenceCode(rawCode)) {
      setEvidenceErrorByFactId((prev) => ({ ...prev, [factId]: true }))
      return
    }

    const cleanCode = scrubUuidText(rawCode.trim())
    setEvidenceErrorByFactId((prev) => ({ ...prev, [factId]: false }))
    inFlightRef.current = true
    setBusy(true)
    setWorkbenchError(null)
    try {
      const res = await fetch(`/api/merchant/facts/${encodeURIComponent(factId)}/confirm`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (!res.ok) {
        const errKind = classifyHttpFailure(res.status)
        if (errKind === '403') setForbiddenLocked(true)
        setWorkbenchError(errKind)
        return
      }
      setCandidates((prev) =>
        prev.map((item) =>
          item.id === factId
            ? {
                ...item,
                status: 'confirmed',
                evidenceMissing: false,
                evidenceDocumentRef: cleanCode,
              }
            : item,
        ),
      )
    } catch {
      setWorkbenchError('network')
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  async function handleConfirmDowngradeToUnverified() {
    if (!downgradeTargetId || readOnlyLocked || inFlightRef.current) return
    const targetFact = candidates.find((c) => c.id === downgradeTargetId)
    if (!targetFact) return

    inFlightRef.current = true
    setBusy(true)
    setWorkbenchError(null)
    try {
      const res = await fetch('/api/merchant/facts', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildCreateFactPayload({
            attributeKey: targetFact.attributeKey,
            valueDisplay: targetFact.valueDisplay,
            validUntil: targetFact.validUntil ?? '',
          }),
        ),
      })
      if (!res.ok) {
        const errKind = classifyHttpFailure(res.status)
        if (errKind === '403') setForbiddenLocked(true)
        setWorkbenchError(errKind)
        return
      }
      setCandidates((prev) =>
        prev.map((item) =>
          item.id === targetFact.id
            ? {
                ...item,
                status: 'unverified',
              }
            : item,
        ),
      )
      setDowngradeTargetId(null)
    } catch {
      setWorkbenchError('network')
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  function resolveDiagnosticText(job: IntakeParseJobRecord): string {
    if (job.errorDetail && job.errorDetail.trim().length > 0) {
      return scrubUuidText(job.errorDetail)
    }
    const code = (job.errorCode ?? '').trim().toUpperCase()
    if (code === 'TOO_MANY_FACTS') {
      return copy.jobs.diagnostics.TOO_MANY_FACTS.replace('{stored}', String(job.factsProposed)).replace('{missing}', String(job.factsNotStored ?? 0))
    }
    if (code === 'ROWS_LEFT_OUT') {
      const text = job.rowsLeftOut === 1 ? copy.jobs.diagnostics.ROWS_LEFT_OUT_ONE : copy.jobs.diagnostics.ROWS_LEFT_OUT
      return text.replace('{count}', String(job.rowsLeftOut ?? 0))
    }
    // the reader's own reasons say more than "refused"
    if (code === 'UNREADABLE') return copy.jobs.diagnostics.UNREADABLE
    if (code === 'NOT_UTF8') return copy.jobs.diagnostics.NOT_UTF8
    if (code === 'NO_TEXT') return copy.jobs.diagnostics.NO_TEXT
    if (code === 'MACRO') return copy.jobs.diagnostics.MACRO
    if (code === 'WRONG_FORMAT') return copy.jobs.diagnostics.WRONG_FORMAT
    if (code === 'NO_MODEL_COLUMN') return copy.jobs.diagnostics.NO_MODEL_COLUMN
    if (code === 'NOTHING_RECOGNISED') return copy.jobs.diagnostics.NOTHING_RECOGNISED
    if (job.scanStatus === 'REJECTED') return copy.jobs.diagnostics.SCAN_REJECTED
    if (code === 'ENCODING_CORRUPTED') return copy.jobs.diagnostics.ENCODING_CORRUPTED
    if (code === 'EMPTY_SHEET') return copy.jobs.diagnostics.EMPTY_SHEET
    if (code === 'TIMEOUT') return copy.jobs.diagnostics.TIMEOUT
    return copy.jobs.diagnostics.DEFAULT
  }

  const downgradeTargetFact = useMemo(
    () => (downgradeTargetId ? (candidates.find((c) => c.id === downgradeTargetId) ?? null) : null),
    [candidates, downgradeTargetId],
  )
  const downgradeTargetImpact = downgradeTargetId ? (impactByFactId[downgradeTargetId] ?? null) : null

  return (
    <div data-intake-parse-root="" className="w-full min-w-0 space-y-6">
      {/* 快捷导航工具栏（包含禁译词库 /facts/dnt 入口与返回事实台账入口） */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={FACTS_LEDGER_ROUTE}
            data-nav="facts-ledger"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.nav.factsLedger}
          </Link>
          <Link
            href={DNT_ROUTE}
            data-nav="dnt"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-brand/30 bg-brand-soft px-3.5 text-sm font-medium text-brand hover:bg-surface-hover"
          >
            {copy.nav.dntGlossary}
          </Link>
        </div>

        <Button
          type="button"
          variant="outline"
          data-action="refresh-candidates"
          disabled={busy}
          onClick={() => void loadCandidatesSnapshot()}
          className="min-h-11"
        >
          {copy.candidates.refreshButton}
        </Button>
      </div>

      {/* 403 只读成员门禁提示 */}
      {readOnlyLocked ? (
        <section data-readonly-banner="true" className="rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-sm text-ink">
          <p className="font-semibold text-warn">{copy.banners.readOnlyTitle}</p>
          <p className="mt-1 text-ink-muted">{copy.banners.readOnlyBody}</p>
        </section>
      ) : null}

      {/* 服务端 403 / 409 / 500 / 网络异常横幅 */}
      {workbenchError ? (
        <div
          role="alert"
          data-workbench-error={workbenchError}
          className="rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          {workbenchError === '403'
            ? copy.banners.forbiddenAlert
            : workbenchError === '409'
              ? copy.banners.conflictAlert
              : workbenchError === 'network'
                ? copy.banners.networkErrorAlert
                : copy.banners.serverErrorAlert}
        </div>
      ) : null}

      {evidenceNeeded ? (
        <div role="alert" data-evidence-needed="" className="rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-sm text-ink">
          <p>{copy.banners.evidenceNeededAlert}</p>
          <Link href={evidenceHref(evidenceNeeded)} className="inline-flex min-h-11 items-center font-medium text-brand underline">
            {copy.banners.addEvidence}
          </Link>
        </div>
      ) : null}

      {/* 1. 解析能力探测面板：表格 CSV/XLSX vs PDF 文档智能抽取诚实状态 */}
      <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{copy.capability.sectionTitle}</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">{copy.capability.spreadsheetTitle}</span>
              <span className="inline-flex items-center rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
                {copy.capability.spreadsheetReadyBadge}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-ink-muted">{copy.capability.spreadsheetDesc}</p>
          </div>

          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">{copy.capability.pdfTitle}</span>
              {availability.pdfStatus === 'enabled' ? (
                <span data-pdf-capability="enabled" className="inline-flex items-center rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
                  {copy.capability.pdfReadyBadge}
                </span>
              ) : (
                <span
                  data-pdf-capability="pending_activation"
                  className="inline-flex items-center rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn"
                >
                  {copy.capability.pdfPendingBadge}
                </span>
              )}
            </div>
            <p className="mt-1.5 text-xs text-ink-muted">
              {availability.pdfStatus === 'enabled' ? copy.capability.pdfReadyDesc : copy.capability.pdfPendingDesc}
            </p>
          </div>
        </div>
      </section>

      {/* 2. 资料进件解析任务列表与失败重试 */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{copy.jobs.heading}</h2>
          <p className="type-body text-ink-muted">{copy.jobs.subtitle}</p>
        </div>

        {jobs.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 text-sm text-ink-muted">{copy.jobs.empty}</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {jobs.map((job) => {
              const jobRef = formatReferenceBadge('JOB', job.jobId)
              const displayStatus = mapParseJobDisplayStatus(job.status)
              const sourceKind = detectIntakeSourceKind(job.fileName, job.mimeType)
              const eligibility = evaluateParseJobRetryEligibility(job, busy, readOnlyLocked)
              const isRetryingThis = activeJobRetryId === job.jobId

              return (
                <article
                  key={jobRef}
                  data-job-ref={jobRef}
                  data-job-status={displayStatus}
                  className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <p className="font-mono text-xs text-ink-subtle">{jobRef}</p>
                      <p className="text-sm font-semibold text-ink">{scrubUuidText(job.fileName)}</p>
                    </div>
                    <span
                      className={
                        displayStatus === 'failed'
                          ? 'inline-flex items-center rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger'
                          : displayStatus === 'partial'
                            ? 'inline-flex items-center rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn'
                            : displayStatus === 'completed'
                              ? 'inline-flex items-center rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok'
                              : 'inline-flex items-center rounded-full bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info'
                      }
                    >
                      {copy.jobs.status[displayStatus]}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                    <span>
                      {sourceKind === 'pdf' ? copy.jobs.kindPdf : /\.(csv|xlsx?)$/i.test(job.fileName) ? copy.jobs.kindSpreadsheet : copy.jobs.kindFile}
                    </span>
                    <span>{copy.jobs.attemptUnit.replace('{attempt}', String(job.attempt))}</span>
                    <span>{copy.jobs.proposedFactsUnit.replace('{count}', String(job.factsProposed))}</span>
                    {job.scanStatus === 'PENDING' ? <span className="font-medium text-warn">{copy.jobs.notScannedLabel}</span> : null}
                  </div>

                  {sourceKind === 'pdf' && availability.pdfStatus === 'pending_activation' && job.factsProposed === 0 && displayStatus !== 'failed' ? (
                    <p className="text-xs font-medium text-warn">{copy.jobs.pdfPendingHint}</p>
                  ) : null}

                  {displayStatus === 'partial' ? (
                    <p className="border-t border-line pt-2.5 text-xs font-medium text-warn [overflow-wrap:anywhere]">{resolveDiagnosticText(job)}</p>
                  ) : null}

                  {displayStatus === 'failed' ? (
                    <div className="space-y-2.5 border-t border-line pt-2.5">
                      <p className="text-xs font-medium text-danger [overflow-wrap:anywhere]">{resolveDiagnosticText(job)}</p>
                      {eligibility.blockReason === 'attempt_cap' ? (
                        <p className="text-xs text-ink-muted">{copy.jobs.attemptCapHint}</p>
                      ) : eligibility.blockReason === 'scan_blocked' ? (
                        <p className="text-xs text-danger">{job.scanStatus === 'PENDING' ? copy.jobs.notScannedHint : copy.jobs.scanBlockedHint}</p>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        data-action="retry-parse-job"
                        data-job-ref={jobRef}
                        disabled={!eligibility.canRetry}
                        onClick={() => void handleRetryParseJob(job.jobId)}
                        className="min-h-11"
                      >
                        {isRetryingThis ? copy.jobs.retryingButton : copy.jobs.retryButton}
                      </Button>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* 3. 表格解析结果预览与源表格列 -> 事实标准字段映射 */}
      {sheetPreview ? (
        <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink">{copy.mapping.heading}</h2>
            <p className="type-body text-ink-muted">{copy.mapping.subtitle}</p>
          </div>

          <div data-sheet-preview="active" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
              <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
                <span className="text-ink-muted">{copy.mapping.fileLabel}: </span>
                <span className="font-semibold text-ink">{scrubUuidText(sheetPreview.fileName)}</span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-ink-muted">{copy.mapping.requiredChecklistLabel}:</span>
                {REQUIRED_MAPPING_FIELDS.map((reqField) => {
                  const isMapped = !mappingValidation.missingRequiredFields.includes(reqField)
                  return (
                    <span
                      key={reqField}
                      data-required-field={reqField}
                      data-field-mapped={isMapped ? 'true' : 'false'}
                      className={
                        isMapped
                          ? 'inline-flex items-center gap-1 rounded-full border border-ok/30 bg-ok-soft px-2.5 py-1 text-xs font-semibold text-ok'
                          : 'inline-flex items-center gap-1 rounded-full border border-warn/40 bg-warn-soft px-2.5 py-1 text-xs font-semibold text-warn'
                      }
                    >
                      <span>{copy.mapping.requiredShort[reqField]}</span>
                      <span>·</span>
                      <span>{isMapped ? copy.mapping.mappedTag : copy.mapping.unmappedTag}</span>
                    </span>
                  )
                })}
              </div>
            </div>

            {mappingValidation.duplicateFields.length > 0 ? (
              <p role="alert" className="text-xs font-medium text-danger">
                {copy.mapping.duplicateError}
              </p>
            ) : null}

            <div className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line">
              <table className="w-full min-w-0 border-collapse text-left text-sm">
                <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="px-3.5 py-2.5">
                      {copy.mapping.columnHeaderCol}
                    </th>
                    <th scope="col" className="px-3.5 py-2.5">
                      {copy.mapping.sampleValuesCol}
                    </th>
                    <th scope="col" className="px-3.5 py-2.5">
                      {copy.mapping.targetFieldCol}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {sheetPreview.columns.map((col) => {
                    const cleanColId = scrubUuidText(col.columnId, col.columnId)
                    const selectId = `${uid}-map-${cleanColId}`
                    const currentVal: StandardFactFieldKey = columnMapping[col.columnId] ?? 'unmapped'
                    const isRequiredSelected = currentVal === 'attributeKey' || currentVal === 'valueDisplay' || currentVal === 'evidenceSource'
                    const displayHeader = formatLocalizedColumnHeader(col, locale)

                    return (
                      <tr key={cleanColId} className={isRequiredSelected ? 'bg-brand-soft/40' : 'bg-surface'}>
                        <td className="px-3.5 py-3 font-medium text-ink [overflow-wrap:anywhere]">{displayHeader}</td>
                        <td className="px-3.5 py-3 font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">
                          {col.sampleValues.map((v) => scrubUuidText(v, '—')).join(' / ')}
                        </td>
                        <td className="px-3.5 py-3">
                          <label htmlFor={selectId} className="sr-only">
                            {displayHeader}
                          </label>
                          <select
                            id={selectId}
                            data-mapping-select={cleanColId}
                            value={currentVal}
                            disabled={readOnlyLocked || busy}
                            onChange={(e) => handleChangeColumnMapping(col.columnId, e.target.value as StandardFactFieldKey)}
                            className="min-h-11 w-full min-w-44 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none"
                          >
                            {ALL_STANDARD_FACT_FIELDS.map((fieldKey) => (
                              <option key={fieldKey} value={fieldKey}>
                                {copy.mapping.fields[fieldKey]}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {!mappingValidation.canProceed ? <p className="text-xs font-medium text-warn">{copy.mapping.missingRequiredHint}</p> : <span />}
              <Button
                type="button"
                variant="default"
                data-action="confirm-mapping"
                disabled={!mappingValidation.canProceed || readOnlyLocked || busy}
                onClick={() => void handleConfirmMapping()}
                className="ui-press-primary min-h-11"
              >
                {busy ? copy.mapping.confirmingButton : copy.mapping.confirmButton}
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      {/* 4. 行级校验失败行内修正与单独重提 */}
      {failedRows.length > 0 ? (
        <section data-failed-rows-panel="" className="space-y-4 rounded-[var(--radius-card)] border border-warn/40 bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink">{copy.failedRows.heading}</h2>
            <p className="type-body text-ink-muted">{copy.failedRows.subtitle}</p>
          </div>

          <div className="space-y-4">
            {failedRows.map((row) => {
              const keyInputId = `${uid}-fk-${row.rowId}`
              const valInputId = `${uid}-fv-${row.rowId}`
              const evdInputId = `${uid}-fe-${row.rowId}`
              const expInputId = `${uid}-fx-${row.rowId}`
              const errBoxId = `${uid}-ferr-${row.rowId}`

              const keyInvalid = row.errorCodes.includes('invalid_attribute_key')
              const valInvalid = row.errorCodes.includes('empty_value')
              const evdInvalid = row.errorCodes.includes('missing_evidence_source')
              const expInvalid = row.errorCodes.includes('invalid_valid_until')
              const isResubmittingThis = activeRowResubmitId === row.rowId

              return (
                <div key={row.rowId} data-failed-row={row.rowId} className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">
                      {copy.failedRows.rowLabel.replace('{rowNumber}', String(row.rowNumber))}
                      {' · '}
                      <span className="font-normal text-ink-muted">{row.sourceFileName}</span>
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="min-w-0 space-y-1">
                      <label htmlFor={keyInputId} className="block text-xs font-medium text-ink">
                        {copy.failedRows.keyLabel}
                      </label>
                      <input
                        id={keyInputId}
                        type="text"
                        data-failed-input-key={row.rowId}
                        value={row.attributeKey}
                        disabled={readOnlyLocked || busy}
                        aria-invalid={keyInvalid ? 'true' : undefined}
                        aria-describedby={keyInvalid ? errBoxId : undefined}
                        onChange={(e) => handleUpdateFailedRowField(row.rowId, 'attributeKey', e.target.value)}
                        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none"
                      />
                    </div>

                    <div className="min-w-0 space-y-1">
                      <label htmlFor={valInputId} className="block text-xs font-medium text-ink">
                        {copy.failedRows.valueLabel}
                      </label>
                      <input
                        id={valInputId}
                        type="text"
                        data-failed-input-value={row.rowId}
                        value={row.valueDisplay}
                        disabled={readOnlyLocked || busy}
                        aria-invalid={valInvalid ? 'true' : undefined}
                        aria-describedby={valInvalid ? errBoxId : undefined}
                        onChange={(e) => handleUpdateFailedRowField(row.rowId, 'valueDisplay', e.target.value)}
                        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none"
                      />
                    </div>

                    <div className="min-w-0 space-y-1">
                      <label htmlFor={evdInputId} className="block text-xs font-medium text-ink">
                        {copy.failedRows.evidenceLabel}
                      </label>
                      <input
                        id={evdInputId}
                        type="text"
                        data-failed-input-evidence={row.rowId}
                        value={row.evidenceSource}
                        disabled={readOnlyLocked || busy}
                        aria-invalid={evdInvalid ? 'true' : undefined}
                        aria-describedby={evdInvalid ? errBoxId : undefined}
                        onChange={(e) => handleUpdateFailedRowField(row.rowId, 'evidenceSource', e.target.value)}
                        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none"
                      />
                    </div>

                    <div className="min-w-0 space-y-1">
                      <label htmlFor={expInputId} className="block text-xs font-medium text-ink">
                        {copy.failedRows.validUntilLabel}
                      </label>
                      <input
                        id={expInputId}
                        type="text"
                        data-failed-input-expiry={row.rowId}
                        value={row.validUntil}
                        disabled={readOnlyLocked || busy}
                        aria-invalid={expInvalid ? 'true' : undefined}
                        aria-describedby={expInvalid ? errBoxId : undefined}
                        onChange={(e) => handleUpdateFailedRowField(row.rowId, 'validUntil', e.target.value)}
                        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none"
                      />
                    </div>
                  </div>

                  {row.errorCodes.length > 0 ? (
                    <ul id={errBoxId} className="space-y-1 text-xs font-medium text-danger">
                      {row.errorCodes.map((errCode) => (
                        <li key={errCode}>{copy.failedRows.errors[errCode]}</li>
                      ))}
                    </ul>
                  ) : null}

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="default"
                      data-action="resubmit-failed-row"
                      data-row-id={row.rowId}
                      disabled={readOnlyLocked || busy}
                      onClick={() => void handleResubmitFailedRow(row.rowId)}
                      className="ui-press-primary min-h-11"
                    >
                      {isResubmittingThis ? copy.failedRows.resubmittingButton : copy.failedRows.resubmitButton}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      {/* 5. 候选事实批量复核与逐条驳回 */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="type-h2 text-ink">{copy.candidates.heading}</h2>
            <p className="type-body text-ink-muted">{copy.candidates.subtitle}</p>
          </div>

          <Button
            type="button"
            variant="default"
            data-action="batch-confirm-selected"
            disabled={selectedFactIds.length === 0 || readOnlyLocked || busy}
            onClick={() => void handleBatchConfirmSelected()}
            className="ui-press-primary min-h-11"
          >
            {busy ? copy.candidates.batchConfirmingButton : copy.candidates.batchConfirmButton.replace('{count}', String(selectedFactIds.length))}
          </Button>
        </div>

        {distinctPendingSources.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {distinctPendingSources.map(({ sourceKey, sourceLabel }) => (
              <Button
                key={sourceKey}
                type="button"
                variant="outline"
                data-action="select-same-source"
                data-source-key={sourceKey}
                disabled={readOnlyLocked || busy}
                onClick={() => handleSelectSameSource(sourceKey)}
                className="h-auto min-h-11 max-w-full whitespace-normal text-left [overflow-wrap:anywhere]"
              >
                {copy.candidates.selectSameSourcePrefix}
                {sourceName(sourceLabel)}
              </Button>
            ))}
            {selectedFactIds.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                data-action="clear-candidate-selection"
                disabled={readOnlyLocked || busy}
                onClick={() => setSelectedFactIds([])}
                className="min-h-11"
              >
                {copy.candidates.clearSelection}
              </Button>
            ) : null}
          </div>
        ) : null}

        {candidates.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 text-sm text-ink-muted">{copy.candidates.empty}</p>
        ) : (
          <div className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line">
            <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.candidates.colSelect}
                  </th>
                  <th scope="col" className="px-3.5 py-2.5">
                    {copy.candidates.colFact}
                  </th>
                  <th scope="col" className="px-3.5 py-2.5">
                    {copy.candidates.colSource}
                  </th>
                  <th scope="col" className="px-3.5 py-2.5">
                    {copy.candidates.colStatus}
                  </th>
                  <th scope="col" className="px-3.5 py-2.5">
                    {copy.candidates.colReview}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {candidates.map((fact) => {
                  const factRef = formatReferenceBadge('FCT', fact.id)
                  const cleanAttr = scrubUuidText(fact.attributeKey)
                  const rejectErrId = `${uid}-rej-err-${factRef}`
                  const rejectDraft = rejectDraftByFactId[fact.id] ?? ''
                  const hasRejectErr = Boolean(rejectErrorByFactId[fact.id])

                  return (
                    <tr key={factRef} data-candidate-row={factRef} data-candidate-status={fact.status} className="bg-surface">
                      <td className="px-3 py-2.5 align-top">
                        <label
                          data-checkbox-hitarea=""
                          className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-[var(--radius-control)] hover:bg-surface-hover"
                        >
                          <input
                            type="checkbox"
                            data-candidate-checkbox={factRef}
                            checked={selectedSet.has(fact.id)}
                            disabled={fact.status !== 'pending' || readOnlyLocked || busy}
                            aria-label={copy.candidates.selectRowAria.replace('{attr}', cleanAttr)}
                            onChange={(e) => handleToggleCandidateSelection(fact.id, e.target.checked)}
                            className="size-4 accent-brand"
                          />
                        </label>
                      </td>

                      <td className="px-3.5 py-3 align-top [overflow-wrap:anywhere]">
                        <p className="font-mono text-xs text-ink-subtle">{factRef}</p>
                        <p className="font-mono text-xs font-semibold text-brand">{cleanAttr}</p>
                        <p className="mt-0.5 font-medium text-ink">{shownFactValue(scrubUuidText(fact.valueDisplay), locale)}</p>
                        {fact.subjectLabel ? <p className="mt-0.5 text-xs text-ink-muted">{scrubUuidText(fact.subjectLabel)}</p> : null}
                      </td>

                      <td className="px-3.5 py-3 align-top [overflow-wrap:anywhere]">
                        <p className="text-xs font-medium text-ink">{sourceName(fact.sourceLabel)}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {isSoleEvidenceFact(fact) ? (
                            <span className="inline-flex items-center rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
                              {copy.candidates.soleEvidenceBadge}
                            </span>
                          ) : fact.evidenceCount === 0 ? null : (
                            <span className="inline-flex items-center rounded-full bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">
                              {copy.candidates.multiEvidenceUnit.replace('{count}', String(fact.evidenceCount))}
                            </span>
                          )}
                          {fact.evidenceMissing ? (
                            <span className="inline-flex items-center rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger">
                              {copy.candidates.evidenceMissingBadge}
                            </span>
                          ) : null}
                        </div>
                        {fact.evidenceDocumentRef ? (
                          <p className="mt-1 font-mono text-xs text-ink-muted">
                            {copy.candidates.evidenceRefPrefix}
                            {scrubUuidText(fact.evidenceDocumentRef)}
                          </p>
                        ) : null}
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        <span
                          className={
                            fact.status === 'confirmed'
                              ? 'inline-flex items-center rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok'
                              : fact.status === 'rejected'
                                ? 'inline-flex items-center rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger'
                                : fact.status === 'unverified'
                                  ? 'inline-flex items-center rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn'
                                  : 'inline-flex items-center rounded-full bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info'
                          }
                        >
                          {copy.candidates.status[fact.status]}
                        </span>
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        {fact.status === 'pending' ? (
                          <div className="min-w-56 space-y-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                data-reject-reason-input={factRef}
                                value={rejectDraft}
                                disabled={readOnlyLocked || busy}
                                placeholder={copy.candidates.rejectPlaceholder}
                                aria-label={copy.candidates.rejectInputAria.replace('{attr}', cleanAttr)}
                                aria-invalid={hasRejectErr ? 'true' : undefined}
                                aria-describedby={hasRejectErr ? rejectErrId : undefined}
                                onChange={(e) => {
                                  const val = e.target.value
                                  setRejectDraftByFactId((prev) => ({ ...prev, [fact.id]: val }))
                                  if (hasRejectErr && validateRejectionReason(val)) {
                                    setRejectErrorByFactId((prev) => ({ ...prev, [fact.id]: false }))
                                  }
                                }}
                                className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs text-ink focus:border-brand focus:outline-none"
                              />
                              <Button
                                type="button"
                                variant="outline"
                                data-action="reject-candidate"
                                data-fact-ref={factRef}
                                disabled={readOnlyLocked || busy}
                                onClick={() => void handleRejectCandidate(fact.id)}
                                className="min-h-11"
                              >
                                {copy.candidates.rejectButton}
                              </Button>
                            </div>
                            {hasRejectErr ? (
                              <p id={rejectErrId} role="alert" data-reject-reason-error={factRef} className="text-xs font-medium text-danger">
                                {copy.candidates.rejectErrorMissing}
                              </p>
                            ) : null}
                          </div>
                        ) : fact.status === 'rejected' && fact.rejectionReason ? (
                          <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                            {copy.candidates.rejectedReasonPrefix}
                            {scrubUuidText(fact.rejectionReason)}
                          </p>
                        ) : (
                          <span className="text-xs text-ink-subtle">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 6. 唯一证据引用影响核对与证据缺失双路径处置 */}
      {soleEvidenceFacts.length > 0 ? (
        <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink">{copy.soleImpact.heading}</h2>
            <p className="type-body text-ink-muted">{copy.soleImpact.subtitle}</p>
          </div>

          <div className="space-y-4">
            {soleEvidenceFacts.map((fact) => {
              const factRef = formatReferenceBadge('FCT', fact.id)
              const impact = impactByFactId[fact.id] ?? { factId: fact.id, pages: [], quotes: [] }
              const hasAnyImpact = impact.pages.length > 0 || impact.quotes.length > 0
              const rebindInputId = `${uid}-evd-${factRef}`
              const rebindErrId = `${uid}-evd-err-${factRef}`
              const evdDraft = evidenceInputByFactId[fact.id] ?? ''
              const hasEvdErr = Boolean(evidenceErrorByFactId[fact.id])

              return (
                <article
                  key={factRef}
                  data-sole-evidence-panel={factRef}
                  className="space-y-3.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-mono text-xs text-ink-subtle">{factRef}</span>
                      {' · '}
                      <span className="font-mono text-xs font-semibold text-brand">{scrubUuidText(fact.attributeKey)}</span>
                      {' · '}
                      <span className="text-sm font-medium text-ink">{shownFactValue(scrubUuidText(fact.valueDisplay), locale)}</span>
                    </div>
                    {fact.evidenceDocumentRef && !fact.evidenceMissing ? (
                      <span className="font-mono text-xs font-medium text-ok">
                        {copy.candidates.evidenceRefPrefix}
                        {scrubUuidText(fact.evidenceDocumentRef)}
                      </span>
                    ) : null}
                  </div>

                  {!hasAnyImpact ? (
                    <p data-sole-impact-empty={factRef} className="rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs text-ink-muted">
                      {copy.soleImpact.emptyHonest}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                        <p className="text-xs font-semibold text-ink">{copy.soleImpact.pagesTitle}</p>
                        {impact.pages.length === 0 ? (
                          <p className="text-xs text-ink-subtle">—</p>
                        ) : (
                          <ul className="space-y-1.5 text-xs">
                            {impact.pages.map((p) => {
                              const safePageRef = formatReferenceBadge('PAG', p.pageRef)
                              return (
                                <li key={`${safePageRef}-${scrubUuidText(p.route)}`} className="[overflow-wrap:anywhere]">
                                  <span className="font-mono font-medium text-brand">{scrubUuidText(p.route)}</span>
                                  {' · '}
                                  <span className="text-ink">{scrubUuidText(p.titleLabel)}</span>
                                  {p.versionLabel ? (
                                    <span className="text-ink-muted">
                                      {' ('}
                                      {copy.soleImpact.versionPrefix}
                                      {scrubUuidText(p.versionLabel)}
                                      {')'}
                                    </span>
                                  ) : null}
                                </li>
                              )
                            })}
                          </ul>
                        )}
                      </div>

                      <div className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                        <p className="text-xs font-semibold text-ink">{copy.soleImpact.quotesTitle}</p>
                        {impact.quotes.length === 0 ? (
                          <p className="text-xs text-ink-subtle">—</p>
                        ) : (
                          <ul className="space-y-1.5 text-xs">
                            {impact.quotes.map((q) => {
                              const safeQuoteRef = formatReferenceBadge('QTE', q.quoteRef)
                              return (
                                <li key={`${safeQuoteRef}-${scrubUuidText(q.quoteNumber)}`} className="[overflow-wrap:anywhere]">
                                  <span className="font-mono font-medium text-ink">{scrubUuidText(q.quoteNumber)}</span>
                                  {q.buyerLabel ? <span className="text-ink-muted">{` · ${scrubUuidText(q.buyerLabel)}`}</span> : null}
                                  {q.statusLabel ? <span className="font-mono text-ink-subtle">{` · ${scrubUuidText(q.statusLabel)}`}</span> : null}
                                </li>
                              )
                            })}
                          </ul>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 证据文件缺失或失效时提供两条显式处置路径 */}
                  {fact.evidenceMissing && fact.status !== 'unverified' && fact.status !== 'rejected' ? (
                    <div className="space-y-3 rounded-[var(--radius-control)] border border-warn/40 bg-surface p-3.5">
                      <p className="text-xs font-semibold text-warn">{copy.soleImpact.missingAlertTitle}</p>

                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div className="min-w-0 space-y-2">
                          <label htmlFor={rebindInputId} className="block text-xs font-medium text-ink">
                            {copy.soleImpact.rebindLabel}
                          </label>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              id={rebindInputId}
                              type="text"
                              data-rebind-evidence-input={factRef}
                              value={evdDraft}
                              disabled={readOnlyLocked || busy}
                              placeholder={copy.soleImpact.rebindPlaceholder}
                              aria-invalid={hasEvdErr ? 'true' : undefined}
                              aria-describedby={hasEvdErr ? rebindErrId : undefined}
                              onChange={(e) => {
                                const val = e.target.value
                                setEvidenceInputByFactId((prev) => ({ ...prev, [fact.id]: val }))
                                if (hasEvdErr && validateNewEvidenceCode(val)) {
                                  setEvidenceErrorByFactId((prev) => ({ ...prev, [fact.id]: false }))
                                }
                              }}
                              className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none"
                            />
                            <Button
                              type="button"
                              variant="default"
                              data-action="submit-new-evidence"
                              data-fact-ref={factRef}
                              disabled={readOnlyLocked || busy}
                              onClick={() => void handleSubmitNewEvidence(fact.id)}
                              className="ui-press-primary min-h-11"
                            >
                              {copy.soleImpact.rebindButton}
                            </Button>
                          </div>
                          {hasEvdErr ? (
                            <p id={rebindErrId} role="alert" data-rebind-evidence-error={factRef} className="text-xs font-medium text-danger">
                              {copy.soleImpact.rebindError}
                            </p>
                          ) : null}
                        </div>

                        <div className="min-w-0 space-y-2">
                          <p className="text-xs font-medium text-ink">{copy.soleImpact.downgradeLabel}</p>
                          <Button
                            type="button"
                            variant="outline"
                            data-action="open-downgrade-dialog"
                            data-fact-ref={factRef}
                            disabled={readOnlyLocked || busy}
                            onClick={() => setDowngradeTargetId(fact.id)}
                            className="min-h-11"
                          >
                            {copy.soleImpact.downgradeButton}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        </section>
      ) : null}

      <DowngradeUnverifiedDialog
        locale={locale}
        open={downgradeTargetId !== null}
        targetFact={downgradeTargetFact}
        impact={downgradeTargetImpact}
        submitting={busy}
        copy={copy}
        onClose={() => {
          if (!busy) setDowngradeTargetId(null)
        }}
        onConfirmDowngrade={() => void handleConfirmDowngradeToUnverified()}
      />
    </div>
  )
}
