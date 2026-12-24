'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import {
  type ActiveTargetField,
  applyDryRunOverlayToPreview,
  buildDryRunRequestPayload,
  buildFailedRowsRetryPayload,
  buildInitialImportRequestPayload,
  type CsvParseErrorCode,
  evaluateMappedCsvRows,
  formatTemplate,
  IMPORT_TARGET_FIELDS,
  type ImportApiOutcome,
  type ImportPreviewMessages,
  type ImportResultRow,
  type ImportTargetField,
  inferInitialColumnMapping,
  MAX_CSV_BYTES,
  type MappedContactFields,
  parseCsvText,
  parseImportApiResponse,
  reconcileInitialImportResults,
  reconcileRetryImportResults,
  type ServerRowOutcome,
  scrubUuidText,
  validateColumnMapping,
  validateDataSource,
} from './import-preview-model'
import { type ImportReceiptSummary, ImportResultsTable, PreviewStructuredTable } from './import-preview-table'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export interface ImportPreviewWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceRef: string
}

interface CsvColumnSlot {
  readonly slotKey: string
  readonly colIndex: number
  readonly headerName: string
}

/** The commit answers with counts; its header says which submitted rows (1-based) were skipped. */
function withRowOutcomes(
  outcome: Extract<ImportApiOutcome, { kind: 'ok' }> & { readonly skippedPositions: ReadonlySet<number> | null },
  submitted: readonly { readonly rowNumber: number; readonly fields: MappedContactFields }[],
): Extract<ImportApiOutcome, { kind: 'ok' }> {
  const skipped = outcome.skippedPositions
  if (outcome.rows || !skipped) return outcome
  return {
    ...outcome,
    rows: submitted.map((row, i) => ({
      rowNumber: row.rowNumber,
      email: row.fields.email,
      status: skipped.has(i + 1) ? 'skipped_duplicate' : 'imported',
      reasonCode: skipped.has(i + 1) ? 'existing_contact' : null,
      reason: null,
    })),
  }
}

export function ImportPreviewWorkbench({ locale, workspaceRef }: ImportPreviewWorkbenchProps) {
  const copy: ImportPreviewMessages = locale === 'en' ? en : zhCN
  const rawUid = useId()
  const cleanUid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '') || 'wb'

  const [pickerKey, setPickerKey] = useState(0)
  const [sourceFileLabel, setSourceFileLabel] = useState<string | null>(null)
  const [pasteDraft, setPasteDraft] = useState('')
  const [parseError, setParseError] = useState<CsvParseErrorCode | 'MULTI_FILE_REJECTED' | null>(null)

  const [csvHeaders, setCsvHeaders] = useState<readonly string[]>([])
  const [csvRows, setCsvRows] = useState<readonly (readonly string[])[]>([])
  const [columnMapping, setColumnMapping] = useState<ImportTargetField[]>([])

  const [dataSource, setDataSource] = useState('')
  const [dataSourceBlurred, setDataSourceBlurred] = useState(false)
  const [dataSourceForceError, setDataSourceForceError] = useState(false)

  const [dryRunServerRows, setDryRunServerRows] = useState<readonly ServerRowOutcome[] | null>(null)
  const [dryRunBannerText, setDryRunBannerText] = useState<string | null>(null)

  const [resultRows, setResultRows] = useState<readonly ImportResultRow[] | null>(null)
  const [draftEdits, setDraftEdits] = useState<Record<number, Partial<MappedContactFields>>>({})
  const [receipt, setReceipt] = useState<ImportReceiptSummary | null>(null)
  const [retryBlockedAlert, setRetryBlockedAlert] = useState(false)

  const [busyAction, setBusyAction] = useState<'dryRun' | 'import' | 'retry' | null>(null)
  const [permissionBlocked, setPermissionBlocked] = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [degradedStatus, setDegradedStatus] = useState<404 | 501 | 503 | null>(null)
  const [invalidPayloadBanner, setInvalidPayloadBanner] = useState(false)

  const pendingControllerRef = useRef<AbortController | null>(null)
  const busy = busyAction !== null

  useEffect(() => {
    return () => {
      pendingControllerRef.current?.abort()
      pendingControllerRef.current = null
    }
  }, [])

  const columnSlots = useMemo<readonly CsvColumnSlot[]>(
    () =>
      csvHeaders.map((headerName, colIndex) => ({
        slotKey: `csv-col-${colIndex + 1}`,
        colIndex,
        headerName,
      })),
    [csvHeaders],
  )

  const mappingCheck = useMemo(() => validateColumnMapping(columnMapping, csvHeaders.length), [columnMapping, csvHeaders.length])

  // 即使列映射尚未通过校验，也始终保留前 20 行结构化预览及操作按钮（点击时拦截非法映射并提示错误，避免界面跳变）
  const evaluated = useMemo(() => {
    if (csvRows.length === 0) return null
    return evaluateMappedCsvRows(csvRows, columnMapping)
  }, [csvRows, columnMapping])

  const effectivePreviewRows = useMemo(() => {
    if (!evaluated) return []
    return applyDryRunOverlayToPreview(evaluated.previewRows, dryRunServerRows)
  }, [evaluated, dryRunServerRows])

  const dataSourceCheck = useMemo(() => validateDataSource(dataSource), [dataSource])
  const dataSourceErrorText =
    !dataSourceCheck.ok && (dataSourceForceError || (dataSourceBlurred && dataSource.length > 0))
      ? copy.mapping.dataSourceErrors[dataSourceCheck.errorCode]
      : undefined

  function applyRawCsv(rawText: string, originLabel: string) {
    if (permissionBlocked || pendingControllerRef.current) return
    const parsed = parseCsvText(rawText)
    if (!parsed.ok) {
      setParseError(parsed.errorCode)
      setCsvHeaders([])
      setCsvRows([])
      setColumnMapping([])
      setDryRunServerRows(null)
      setDryRunBannerText(null)
      setResultRows(null)
      setDraftEdits({})
      setReceipt(null)
      return
    }
    setParseError(null)
    setSourceFileLabel(scrubUuidText(originLabel))
    setCsvHeaders(parsed.headers)
    setCsvRows(parsed.rows)
    // A contact has nowhere to keep a note, so a note column starts unmapped and is not offered.
    setColumnMapping(inferInitialColumnMapping(parsed.headers).map((field) => (field === 'sourceNote' ? 'ignore' : field)))
    setDryRunServerRows(null)
    setDryRunBannerText(null)
    setResultRows(null)
    setDraftEdits({})
    setReceipt(null)
    setRetryBlockedAlert(false)
    setDegradedStatus(null)
    setInvalidPayloadBanner(false)
    setSessionExpired(false)
  }

  async function handleFilesSelected(files: FileList) {
    if (permissionBlocked || pendingControllerRef.current) return
    if (files.length !== 1) {
      setParseError('MULTI_FILE_REJECTED')
      setPickerKey((k) => k + 1)
      return
    }
    const selected = files[0]
    if (!selected || selected.size === 0 || !selected.name.toLowerCase().endsWith('.csv')) {
      setParseError('EMPTY_CSV')
      setPickerKey((k) => k + 1)
      return
    }
    if (selected.size > MAX_CSV_BYTES) {
      setParseError('BYTE_LIMIT_EXCEEDED')
      setPickerKey((k) => k + 1)
      return
    }
    try {
      const bytes = await selected.arrayBuffer()
      const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      applyRawCsv(decoded, selected.name)
    } catch {
      setParseError('MALFORMED_CSV')
      setPickerKey((k) => k + 1)
    }
  }

  function handleResetBatch() {
    if (permissionBlocked || pendingControllerRef.current) return
    setPickerKey((k) => k + 1)
    setSourceFileLabel(null)
    setPasteDraft('')
    setParseError(null)
    setCsvHeaders([])
    setCsvRows([])
    setColumnMapping([])
    setDryRunServerRows(null)
    setDryRunBannerText(null)
    setResultRows(null)
    setDraftEdits({})
    setReceipt(null)
    setRetryBlockedAlert(false)
    setDegradedStatus(null)
    setInvalidPayloadBanner(false)
  }

  function handleChangeMapping(colIndex: number, nextTarget: ImportTargetField) {
    if (permissionBlocked || pendingControllerRef.current) return
    setColumnMapping((prev) => {
      const copyArr = Array.from({ length: csvHeaders.length }, (_, idx) => prev[idx] ?? 'ignore')
      copyArr[colIndex] = nextTarget
      return copyArr
    })
    setDryRunServerRows(null)
    setDryRunBannerText(null)
    setResultRows(null)
    setDraftEdits({})
    setReceipt(null)
  }

  async function sendImportRequest(url: string, body: string, actionKind: 'dryRun' | 'import' | 'retry') {
    const controller = new AbortController()
    pendingControllerRef.current = controller
    setBusyAction(actionKind)
    setSessionExpired(false)
    setDegradedStatus(null)
    setInvalidPayloadBanner(false)

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        mode: 'same-origin',
        body,
        signal: controller.signal,
      })
      const json = await response.json().catch(() => null)
      if (pendingControllerRef.current !== controller) return null
      const skippedRows = response.headers?.get('x-import-skipped-rows')
      return {
        ...parseImportApiResponse(response.status, json),
        skippedPositions: skippedRows == null ? null : new Set(skippedRows.split(',').map(Number)),
      }
    } catch {
      if (controller.signal.aborted) return null
      return { kind: 'degraded' as const, httpStatus: 503 as const, skippedPositions: null }
    } finally {
      if (pendingControllerRef.current === controller) {
        pendingControllerRef.current = null
        setBusyAction(null)
      }
    }
  }

  async function handleDryRun() {
    if (permissionBlocked || pendingControllerRef.current || csvHeaders.length === 0) return
    if (!mappingCheck.ok || !evaluated) return
    if (!dataSourceCheck.ok) {
      setDataSourceForceError(true)
      return
    }

    const built = buildDryRunRequestPayload(evaluated.allRows, dataSource)
    if (!built.ok) {
      if (built.errorCode === 'BYTE_LIMIT_EXCEEDED') setParseError('BYTE_LIMIT_EXCEEDED')
      if (built.errorCode === 'INVALID_SOURCE') setDataSourceForceError(true)
      return
    }

    const outcome = await sendImportRequest(built.url, built.body, 'dryRun')
    if (!outcome) return

    switch (outcome.kind) {
      case 'unauthenticated':
        setSessionExpired(true)
        break
      case 'forbidden':
        setPermissionBlocked(true)
        setDryRunBannerText(null)
        break
      case 'degraded':
        setDegradedStatus(outcome.httpStatus)
        setDryRunBannerText(null)
        break
      case 'payload_too_large':
      case 'invalid_input':
        setInvalidPayloadBanner(true)
        break
      case 'ok':
        setDryRunServerRows(outcome.rows)
        setDryRunBannerText(
          formatTemplate(copy.preview.dryRunPassBanner, {
            imported: outcome.imported,
            skipped: outcome.skipped,
          }),
        )
        break
    }
  }

  async function handleSubmitImport() {
    if (permissionBlocked || pendingControllerRef.current || csvHeaders.length === 0) return
    if (!mappingCheck.ok || !evaluated) return
    if (!dataSourceCheck.ok) {
      setDataSourceForceError(true)
      return
    }

    const built = buildInitialImportRequestPayload(evaluated.allRows, dataSource)
    if (!built.ok) {
      if (built.errorCode === 'BYTE_LIMIT_EXCEEDED') setParseError('BYTE_LIMIT_EXCEEDED')
      if (built.errorCode === 'INVALID_SOURCE') setDataSourceForceError(true)
      return
    }

    if (built.submittedRows.length === 0) {
      const localOnly = reconcileInitialImportResults(evaluated.allRows, [], null)
      setResultRows(localOnly.rows)
      setDraftEdits({})
      setReceipt(null)
      return
    }

    const outcome = await sendImportRequest(built.url, built.body, 'import')
    if (!outcome) return

    switch (outcome.kind) {
      case 'unauthenticated':
        setSessionExpired(true)
        break
      case 'forbidden':
        setPermissionBlocked(true)
        setReceipt(null)
        break
      case 'degraded':
        setDegradedStatus(outcome.httpStatus)
        setReceipt(null)
        break
      case 'payload_too_large':
      case 'invalid_input':
        setInvalidPayloadBanner(true)
        break
      case 'ok': {
        const reconciled = reconcileInitialImportResults(evaluated.allRows, built.submittedRows, withRowOutcomes(outcome, built.submittedRows))
        setResultRows(reconciled.rows)
        setDraftEdits({})
        setRetryBlockedAlert(false)
        setReceipt({
          newlyImported: reconciled.importedCount,
          newlySkipped: reconciled.skippedCount,
          totalImported: reconciled.importedCount,
          remainingFailed: reconciled.failedCount,
          batchRef: reconciled.batchRef,
        })
        break
      }
    }
  }

  function handleDraftFieldChange(rowNumber: number, field: ActiveTargetField, value: string) {
    if (permissionBlocked || pendingControllerRef.current) return
    setDraftEdits((prev) => ({
      ...prev,
      [rowNumber]: {
        ...prev[rowNumber],
        [field]: value,
      },
    }))
    setRetryBlockedAlert(false)
    setResultRows((prev) => {
      if (!prev) return prev
      return prev.map((row) => {
        if (row.rowNumber !== rowNumber || !row.fieldErrors[field]) return row
        const nextErrors = { ...row.fieldErrors }
        delete nextErrors[field]
        return { ...row, fieldErrors: nextErrors }
      })
    })
  }

  async function executeFailedRetry(targetRowNumber?: number) {
    if (permissionBlocked || pendingControllerRef.current || !resultRows) return
    if (!dataSourceCheck.ok) {
      setDataSourceForceError(true)
      return
    }

    const built = buildFailedRowsRetryPayload({
      resultRows,
      draftEdits,
      dataSourceRaw: dataSource,
      targetRowNumber,
    })

    if (!built.ok) {
      setResultRows(built.updatedRows)
      if (built.errorCode === 'STILL_INVALID_ROWS') {
        setRetryBlockedAlert(true)
      } else if (built.errorCode === 'BYTE_LIMIT_EXCEEDED') {
        setInvalidPayloadBanner(true)
      }
      return
    }

    setRetryBlockedAlert(false)
    const outcome = await sendImportRequest(built.url, built.body, 'retry')
    if (!outcome) return

    switch (outcome.kind) {
      case 'unauthenticated':
        setSessionExpired(true)
        setReceipt(null)
        break
      case 'forbidden':
        setPermissionBlocked(true)
        setReceipt(null)
        break
      case 'degraded':
        setDegradedStatus(outcome.httpStatus)
        setReceipt(null)
        break
      case 'payload_too_large':
      case 'invalid_input':
        setInvalidPayloadBanner(true)
        setReceipt(null)
        break
      case 'ok': {
        const reconciled = reconcileRetryImportResults(built.updatedRows, built.retryRows, withRowOutcomes(outcome, built.retryRows))
        setResultRows(reconciled.rows)
        setDraftEdits((prev) => {
          const next = { ...prev }
          for (const row of reconciled.rows) {
            if (row.status !== 'validation_failed') {
              delete next[row.rowNumber]
            }
          }
          return next
        })
        setReceipt({
          newlyImported: reconciled.newlyImportedCount,
          newlySkipped: reconciled.newlySkippedCount,
          totalImported: reconciled.totalImportedCount,
          remainingFailed: reconciled.remainingFailedCount,
          batchRef: reconciled.batchRef,
        })
        break
      }
    }
  }

  const uploadHeadingId = `upload-heading-${cleanUid}`
  const mappingHeadingId = `mapping-heading-${cleanUid}`
  const conflictingColSet = new Set(mappingCheck.conflictingColumnIndices)

  return (
    <div className="min-w-0 space-y-6" data-workspace-ref={workspaceRef}>
      {/* 步骤指示条 */}
      <ol className="grid grid-cols-1 gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-3 sm:grid-cols-2 lg:grid-cols-4">
        <li className="min-w-0 rounded-[var(--radius-control)] bg-surface-muted px-3 py-2 type-caption font-medium text-ink">{copy.steps.upload}</li>
        <li
          aria-current={csvHeaders.length > 0 && !resultRows ? 'step' : undefined}
          className={`min-w-0 rounded-[var(--radius-control)] px-3 py-2 type-caption font-medium ${
            csvHeaders.length > 0 && !resultRows ? 'bg-brand-soft text-brand' : 'bg-surface-muted text-ink-muted'
          }`}
        >
          {copy.steps.mapping}
        </li>
        <li
          className={`min-w-0 rounded-[var(--radius-control)] px-3 py-2 type-caption font-medium ${
            evaluated && !resultRows ? 'bg-brand-soft text-brand' : 'bg-surface-muted text-ink-muted'
          }`}
        >
          {copy.steps.preview}
        </li>
        <li
          aria-current={resultRows ? 'step' : undefined}
          className={`min-w-0 rounded-[var(--radius-control)] px-3 py-2 type-caption font-medium ${
            resultRows ? 'bg-brand-soft text-brand' : 'bg-surface-muted text-ink-muted'
          }`}
        >
          {copy.steps.results}
        </li>
      </ol>

      {/* 403 无权导入只读阻断态 */}
      {permissionBlocked ? (
        <div
          data-slot="forbidden-readonly-banner"
          role="alert"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-danger bg-danger-soft p-4 text-ink shadow-[var(--shadow-card)]"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
            <Icon name="alertTriangle" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="type-h3 text-danger [overflow-wrap:anywhere]">{copy.banners.forbiddenTitle}</h2>
            <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.forbiddenBody}</p>
          </div>
        </div>
      ) : null}

      {/* 401 会话过期提醒（保留草稿） */}
      {sessionExpired ? (
        <div
          data-slot="session-expired-banner"
          role="alert"
          className="space-y-3 rounded-[var(--radius-card)] border border-warn bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 space-y-1">
            <h2 className="type-h3 text-warn [overflow-wrap:anywhere]">{copy.banners.sessionExpiredTitle}</h2>
            <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.sessionExpiredBody}</p>
          </div>
          <Button asChild variant="outline" className="min-h-11">
            <a href="/login">{copy.banners.signInLink}</a>
          </Button>
        </div>
      ) : null}

      {/* 404 / 501 / 503 诚实降级并保留修正草稿态 */}
      {degradedStatus ? (
        <div
          data-slot="degraded-draft-banner"
          data-http-status={String(degradedStatus)}
          role="alert"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-warn bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)]"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
            <Icon name="alertTriangle" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="type-h3 text-warn [overflow-wrap:anywhere]">
              {degradedStatus === 404 ? copy.banners.degraded404Title : degradedStatus === 501 ? copy.banners.degraded501Title : copy.banners.degraded503Title}
            </h2>
            <p className="type-body text-ink [overflow-wrap:anywhere]">
              {degradedStatus === 404 ? copy.banners.degraded404Body : degradedStatus === 501 ? copy.banners.degraded501Body : copy.banners.degraded503Body}
            </p>
          </div>
        </div>
      ) : null}

      {invalidPayloadBanner ? (
        <div role="alert" className="rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3.5 type-body text-ink [overflow-wrap:anywhere]">
          {copy.banners.invalidRequestBody}
        </div>
      ) : null}

      {/* 步骤 1：CSV 上传或粘贴区 */}
      <section
        aria-labelledby={uploadHeadingId}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={uploadHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.upload.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.upload.sectionDescription}</p>
          </div>
          {sourceFileLabel ? (
            <Button type="button" variant="outline" className="min-h-11" disabled={busy || permissionBlocked} onClick={handleResetBatch}>
              {copy.upload.resetFile}
            </Button>
          ) : null}
        </div>

        <UploadDropzone
          key={pickerKey}
          state={parseError ? 'error' : sourceFileLabel ? 'done' : 'default'}
          title={sourceFileLabel ? copy.upload.dropChosen : copy.upload.dropTitle}
          inputLabel={copy.upload.dropInputLabel}
          hint={copy.upload.dropHint}
          accept=".csv,text/csv"
          disabled={busy || permissionBlocked}
          onFilesSelected={(files) => {
            void handleFilesSelected(files)
          }}
        />

        {sourceFileLabel ? (
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
            {copy.upload.loadedFileMeta}: <span className="font-medium text-ink">{sourceFileLabel}</span>
          </p>
        ) : null}

        {parseError ? (
          <div role="alert" className="flex items-start gap-2 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3 text-ink">
            <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
              <Icon name="alertTriangle" size={16} />
            </span>
            <p className="min-w-0 type-body [overflow-wrap:anywhere]">{copy.parseErrors[parseError]}</p>
          </div>
        ) : null}

        <div className="space-y-2.5 border-t border-line pt-4">
          <Textarea
            name="csv-paste-input"
            data-field="csv-paste-input"
            label={copy.upload.pasteLabel}
            hint={copy.upload.pasteHint}
            placeholder={copy.upload.pastePlaceholder}
            value={pasteDraft}
            disabled={busy || permissionBlocked}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setPasteDraft(e.currentTarget.value)}
          />
          <Button
            type="button"
            variant="outline"
            data-action="apply-pasted-csv"
            className="min-h-11"
            disabled={busy || permissionBlocked || !pasteDraft.trim()}
            onClick={() => applyRawCsv(pasteDraft, copy.upload.pastedSourceName)}
          >
            {copy.upload.applyPaste}
          </Button>
        </div>
      </section>

      {/* 步骤 2：列映射配置与数据来源 */}
      {columnSlots.length > 0 ? (
        <section
          aria-labelledby={mappingHeadingId}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
        >
          <div className="min-w-0 space-y-1">
            <h2 id={mappingHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.mapping.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.mapping.sectionDescription}</p>
          </div>

          {!mappingCheck.ok ? (
            <div
              data-slot="mapping-error-alert"
              role="alert"
              className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3.5 text-ink"
            >
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                <Icon name="alertTriangle" size={16} />
              </span>
              <div className="min-w-0 space-y-1">
                {mappingCheck.missingRequired.length > 0 ? <p className="type-body [overflow-wrap:anywhere]">{copy.mapping.missingRequiredAlert}</p> : null}
                {mappingCheck.duplicateTargets.length > 0 ? <p className="type-body [overflow-wrap:anywhere]">{copy.mapping.duplicateConflictAlert}</p> : null}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {columnSlots.map((slot) => {
              const selectId = `${cleanUid}-map-col-${slot.colIndex}`
              const errId = `${selectId}-conflict`
              const sampleVal = csvRows[0]?.[slot.colIndex]?.trim() ?? ''
              const isConflicting = conflictingColSet.has(slot.colIndex)
              const selectedTarget = columnMapping[slot.colIndex] ?? 'ignore'

              return (
                <div
                  key={slot.slotKey}
                  className={`flex min-w-0 flex-col gap-1.5 rounded-[var(--radius-control)] border p-3 ${
                    isConflicting ? 'border-danger bg-danger-soft/20' : 'border-line bg-surface-muted/40'
                  }`}
                >
                  <label htmlFor={selectId} className="type-body-strong text-ink [overflow-wrap:anywhere]">
                    {formatTemplate(copy.mapping.columnHeaderTemplate, {
                      index: slot.colIndex + 1,
                      name: slot.headerName,
                    })}
                  </label>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.mapping.samplePrefix}
                    {sampleVal || copy.mapping.sampleEmpty}
                  </p>
                  <select
                    id={selectId}
                    name={`mapping-col-${slot.colIndex}`}
                    data-mapping-col={slot.colIndex}
                    value={selectedTarget}
                    disabled={busy || permissionBlocked}
                    aria-invalid={isConflicting ? 'true' : undefined}
                    aria-describedby={isConflicting ? errId : undefined}
                    onChange={(e) => handleChangeMapping(slot.colIndex, e.currentTarget.value as ImportTargetField)}
                    className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted aria-invalid:border-danger"
                  >
                    {IMPORT_TARGET_FIELDS.filter((target) => target !== 'sourceNote').map((target) => (
                      <option key={target} value={target}>
                        {copy.mapping.targetFields[target]}
                      </option>
                    ))}
                  </select>
                  {isConflicting ? (
                    <p id={errId} className="type-caption text-danger [overflow-wrap:anywhere]">
                      {copy.mapping.conflictFieldHint}
                    </p>
                  ) : null}
                </div>
              )
            })}
          </div>

          <div className="border-t border-line pt-4">
            <Input
              name="data-source"
              data-field="data-source"
              label={copy.mapping.dataSourceLabel}
              placeholder={copy.mapping.dataSourcePlaceholder}
              hint={copy.mapping.dataSourceHint}
              error={dataSourceErrorText}
              required
              autoComplete="off"
              spellCheck={false}
              value={dataSource}
              disabled={busy || permissionBlocked}
              onChange={(e) => {
                setDataSource(e.currentTarget.value)
                setDataSourceForceError(false)
              }}
              onBlur={() => setDataSourceBlurred(true)}
            />
          </div>
        </section>
      ) : null}

      {/* 步骤 3：前 20 行结构化预览 */}
      {evaluated ? (
        <PreviewStructuredTable
          copy={copy}
          previewRows={effectivePreviewRows}
          totalRowCount={evaluated.totalRowCount}
          previewTruncated={evaluated.previewTruncated}
          validRowCount={evaluated.validRowCount}
          duplicateRowCount={evaluated.duplicateRowCount}
          invalidRowCount={evaluated.invalidRowCount}
          busy={busy}
          busyAction={busyAction}
          permissionBlocked={permissionBlocked}
          dryRunBannerText={dryRunBannerText}
          onDryRun={() => void handleDryRun()}
          onSubmitImport={() => void handleSubmitImport()}
        />
      ) : null}

      {/* 步骤 4：逐行导入结果与失败行单独重试 */}
      {resultRows ? (
        <ImportResultsTable
          copy={copy}
          rows={resultRows}
          draftEdits={draftEdits}
          busy={busy}
          busyAction={busyAction}
          permissionBlocked={permissionBlocked}
          receipt={receipt}
          retryBlockedAlert={retryBlockedAlert}
          onDraftFieldChange={handleDraftFieldChange}
          onRetryAllFailed={() => void executeFailedRetry()}
          onRetrySingleRow={(rowNum) => void executeFailedRetry(rowNum)}
        />
      ) : null}
    </div>
  )
}
