'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildSettlementCsvPreview,
  buildWorkspaceRef,
  filterSettlementItems,
  formatMinorAmount,
  formatUtcTimestamp,
  isExplicitlyForbiddenExportRole,
  type NormalizedSettlementItem,
  normalizeExportJobPayload,
  normalizeSettlementItem,
  normalizeSettlementsListPayload,
  type ReconExportLifecyclePhase,
  type ReconExportReceipt,
  type ReconFilterCriteria,
  type ReconPeriodFilter,
  type SettlementReportItemInput,
  SUPPORTED_FILTER_CURRENCIES,
  summarizeSettlementsByCurrency,
  withUnknownFee,
} from './recon-exports-model'

type ListLoadPhase = 'idle' | 'loading' | 'ready' | 'error'

export interface ReconExportsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceRef?: string
  readonly actorRole?: string
  readonly autoFetch?: boolean
  readonly initialSettlements?: readonly SettlementReportItemInput[]
  readonly initialExternalGatewayConnected?: boolean
  readonly initialPastExports?: readonly PastExport[]
}

/** One stored export, as listSettlementExports returns it. */
export interface PastExport {
  readonly exportId: string
  readonly rowCount: number
  readonly checksumDigest: string
  readonly generatedAt: string
  readonly csv: string | null
}

function downloadCsvFile(filename: string, content: string): void {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const objectUrl = URL.createObjectURL(new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(objectUrl)
}

const EXPORT_PHASE_BADGE_CLASS: Readonly<Record<ReconExportLifecyclePhase, string>> = {
  ready: 'border-info/30 bg-info-soft text-info',
  generating: 'border-warn/30 bg-warn-soft text-warn',
  completed: 'border-ok/30 bg-ok-soft text-ok',
  forbidden: 'border-danger/30 bg-danger-soft text-danger',
  failed: 'border-danger/30 bg-danger-soft text-danger',
}

function interpolateTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, val] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(val))
  }
  return out
}

export function ReconExportsWorkbench({
  locale,
  workspaceRef,
  actorRole,
  autoFetch = true,
  initialSettlements = [],
  initialExternalGatewayConnected = false,
  initialPastExports = [],
}: ReconExportsWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const safeWorkspaceRef = useMemo(
    () => (workspaceRef && /^WSP-[A-Z0-9]{6}$/.test(workspaceRef) ? workspaceRef : buildWorkspaceRef(workspaceRef)),
    [workspaceRef],
  )

  const normalizedRoleScope = typeof actorRole === 'string' ? actorRole.trim().toLowerCase() : ''
  const roleForbidden = isExplicitlyForbiddenExportRole(actorRole)

  const [httpForbidden, setHttpForbidden] = useState(false)
  const [externalGatewayConnected, setExternalGatewayConnected] = useState(initialExternalGatewayConnected)
  const [listPhase, setListPhase] = useState<ListLoadPhase>(() => (autoFetch && !roleForbidden ? 'loading' : 'ready'))

  const normalizedInitial = useMemo(
    () => initialSettlements.map((item) => normalizeSettlementItem(item, { externalGatewayConnected: initialExternalGatewayConnected })),
    [initialSettlements, initialExternalGatewayConnected],
  )

  const [settlements, setSettlements] = useState<readonly NormalizedSettlementItem[]>(normalizedInitial)
  const [filter, setFilter] = useState<ReconFilterCriteria>({
    periodType: 'all',
    currency: 'ALL',
    billingPeriod: '',
  })

  const [exportPhase, setExportPhase] = useState<ReconExportLifecyclePhase>('ready')
  const [activeJobRef, setActiveJobRef] = useState<string | null>(null)
  const [pollingStatus, setPollingStatus] = useState(false)
  const [latestReceipt, setLatestReceipt] = useState<ReconExportReceipt | null>(null)

  const [pastExports, setPastExports] = useState<readonly PastExport[]>(initialPastExports)
  const listReqSeqRef = useRef(0)
  const exportInFlightRef = useRef(false)
  const exportPhaseRef = useRef<ReconExportLifecyclePhase>('ready')
  const pollInFlightRef = useRef(false)
  const fallbackItemsRef = useRef<readonly NormalizedSettlementItem[]>(normalizedInitial)
  fallbackItemsRef.current = normalizedInitial

  const isForbidden = roleForbidden || httpForbidden
  const effectiveExportPhase: ReconExportLifecyclePhase = isForbidden ? 'forbidden' : exportPhase

  const baseId = useId()
  const forbiddenHeadingId = `${baseId}-forbidden-heading`
  const filtersHeadingId = `${baseId}-filters-heading`
  const periodSelectId = `${baseId}-period-type`
  const currencySelectId = `${baseId}-currency`
  const billingInputId = `${baseId}-billing-period`
  const summariesHeadingId = `${baseId}-summaries-heading`
  const exportHeadingId = `${baseId}-export-heading`
  const settlementsHeadingId = `${baseId}-settlements-heading`
  const settlementsCaptionId = `${baseId}-settlements-caption`
  const csvPreviewHeadingId = `${baseId}-csv-preview-heading`
  const csvPreviewCaptionId = `${baseId}-csv-preview-caption`

  const loadSettlements = useCallback(
    async (activeFilter?: ReconFilterCriteria, _roleScope?: string) => {
      if (roleForbidden || !runtimeFetch) {
        setListPhase('ready')
        return
      }

      const seq = listReqSeqRef.current + 1
      listReqSeqRef.current = seq
      setListPhase('loading')

      const query = new URLSearchParams()
      if (activeFilter && activeFilter.periodType !== 'all') {
        query.set('periodType', activeFilter.periodType)
      }
      if (activeFilter && activeFilter.currency !== 'ALL') {
        query.set('currency', activeFilter.currency)
      }
      if (activeFilter?.billingPeriod.trim()) {
        query.set('billingPeriod', activeFilter.billingPeriod.trim())
      }
      const qs = query.toString()
      const endpoint = qs ? `/api/finance/settlements?${qs}` : '/api/finance/settlements'

      try {
        const res = await runtimeFetch(endpoint, {
          method: 'GET',
          headers: { accept: 'application/json' },
        })
        if (listReqSeqRef.current !== seq) return

        if (res.status === 403) {
          setHttpForbidden(true)
          setListPhase('ready')
          return
        }

        // 外部收单网关未接通（404 / 501 / 503）：诚实降级为站内账本流水预览，绝不伪造外部银行清算流水号。
        if (res.status === 404 || res.status === 501 || res.status === 503) {
          setExternalGatewayConnected(false)
          setSettlements(fallbackItemsRef.current)
          setListPhase('ready')
          return
        }

        if (!res.ok) {
          setListPhase('error')
          return
        }

        const payload: unknown = await res.json().catch(() => ({}))
        if (listReqSeqRef.current !== seq) return

        const normalized = normalizeSettlementsListPayload(payload, { defaultExternalConnected: false })
        setExternalGatewayConnected(normalized.externalGatewayConnected)
        setSettlements(normalized.items)
        setListPhase('ready')
      } catch {
        if (listReqSeqRef.current !== seq) return
        setListPhase('error')
      }
    },
    [roleForbidden, runtimeFetch],
  )

  useEffect(() => {
    setHttpForbidden(false)
    if (!autoFetch || roleForbidden) {
      setSettlements(fallbackItemsRef.current)
      setListPhase('ready')
      return
    }
    void loadSettlements(undefined, normalizedRoleScope)
  }, [autoFetch, roleForbidden, normalizedRoleScope, loadSettlements])

  const filteredItems = useMemo(() => filterSettlementItems(settlements, filter), [settlements, filter])
  const currencySummaries = useMemo(() => summarizeSettlementsByCurrency(filteredItems), [filteredItems])

  const csvHeaders = useMemo(
    () => [
      copy.csvPreview.headers.reportRef,
      copy.csvPreview.headers.periodType,
      copy.csvPreview.headers.billingPeriod,
      copy.csvPreview.headers.currency,
      copy.csvPreview.headers.grossAmount,
      copy.csvPreview.headers.refundAmount,
      copy.csvPreview.headers.feeAmount,
      copy.csvPreview.headers.netAmount,
      copy.csvPreview.headers.counterparty,
      copy.csvPreview.headers.clearingSource,
    ],
    [copy],
  )

  const csvPreview = useMemo(
    () =>
      buildSettlementCsvPreview(filteredItems, {
        headers: csvHeaders,
        periodLabels: copy.settlements.periodBadges,
        internalLedgerLabel: copy.settlements.clearingInternalOnly,
        unknownFee: copy.settlements.unknownFee,
      }),
    [filteredItems, csvHeaders, copy],
  )

  const keyedPreviewRows = useMemo(() => {
    const seenRowKeys = new Map<string, number>()
    return csvPreview.previewRows.map((row) => {
      const baseKey = `${row[0] ?? 'row'}-${row[2] ?? ''}-${row[3] ?? ''}`
      const occurrence = (seenRowKeys.get(baseKey) ?? 0) + 1
      seenRowKeys.set(baseKey, occurrence)
      const rowKey = occurrence === 1 ? baseKey : `${baseKey}-${occurrence}`
      const cells = csvPreview.headers.map((header, idx) => ({
        colKey: `${rowKey}-${header}`,
        value: row[idx] ?? '',
      }))
      return { rowKey, cells }
    })
  }, [csvPreview])

  const executeExportRequest = useCallback(async () => {
    if (isForbidden || exportInFlightRef.current || exportPhaseRef.current === 'generating') {
      return
    }
    if (filteredItems.length === 0) {
      return
    }

    exportInFlightRef.current = true
    exportPhaseRef.current = 'generating'
    setExportPhase('generating')

    const filterSnapshot: ReconFilterCriteria = {
      periodType: filter.periodType,
      currency: filter.currency,
      billingPeriod: filter.billingPeriod,
    }
    const internalLedgerOnly = !externalGatewayConnected

    if (!runtimeFetch) {
      const localOutcome = normalizeExportJobPayload({
        httpStatus: 200,
        payload: { status: 'completed' },
        fallbackPreview: csvPreview,
        filterSnapshot,
        internalLedgerOnly,
      })
      exportInFlightRef.current = false
      if (localOutcome.state === 'completed') {
        setLatestReceipt(localOutcome.receipt)
        setActiveJobRef(null)
        exportPhaseRef.current = 'completed'
        setExportPhase('completed')
      }
      return
    }

    try {
      const res = await runtimeFetch('/api/finance/settlements/exports', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          periodType: filterSnapshot.periodType,
          currency: filterSnapshot.currency,
          billingPeriod: filterSnapshot.billingPeriod,
          rowCount: csvPreview.totalRowCount,
          checksumDigest: csvPreview.checksumDigest,
        }),
      })

      if (res.status === 403) {
        exportInFlightRef.current = false
        exportPhaseRef.current = 'ready'
        setExportPhase('ready')
        setHttpForbidden(true)
        return
      }

      // Every failure, 404 and 503 included, is shown as failed: no receipt exists for a file the server did not produce.
      if (res.status >= 500 || !res.ok) {
        exportInFlightRef.current = false
        exportPhaseRef.current = 'failed'
        setExportPhase('failed')
        return
      }

      const payload: unknown = await res.json().catch(() => ({}))
      const outcome = normalizeExportJobPayload({
        httpStatus: res.status,
        payload,
        fallbackPreview: csvPreview,
        filterSnapshot,
        internalLedgerOnly,
      })

      exportInFlightRef.current = false
      if (outcome.state === 'generating') {
        setActiveJobRef(outcome.exportRef)
        exportPhaseRef.current = 'generating'
        setExportPhase('generating')
        return
      }
      if (outcome.state === 'completed') {
        setLatestReceipt(outcome.receipt)
        setActiveJobRef(null)
        exportPhaseRef.current = 'completed'
        setExportPhase('completed')
        const saved = payload as { exportId?: string; csv?: string }
        const { receipt } = outcome
        if (saved.exportId) {
          const entry: PastExport = {
            exportId: receipt.exportRef,
            rowCount: receipt.rowCount,
            checksumDigest: receipt.checksumDigest,
            generatedAt: receipt.generatedAt,
            csv: saved.csv ?? null,
          }
          setPastExports((current) => [entry, ...current].slice(0, 20))
        }
        return
      }
      exportPhaseRef.current = 'failed'
      setExportPhase('failed')
    } catch {
      exportInFlightRef.current = false
      exportPhaseRef.current = 'failed'
      setExportPhase('failed')
    }
  }, [csvPreview, externalGatewayConnected, filter, filteredItems.length, isForbidden, runtimeFetch])

  const handleRetryExport = useCallback(() => {
    if (exportInFlightRef.current) return
    exportPhaseRef.current = 'ready'
    void executeExportRequest()
  }, [executeExportRequest])

  const handlePollExportStatus = useCallback(async () => {
    if (!activeJobRef || pollInFlightRef.current || !runtimeFetch) return
    pollInFlightRef.current = true
    setPollingStatus(true)

    const filterSnapshot: ReconFilterCriteria = {
      periodType: filter.periodType,
      currency: filter.currency,
      billingPeriod: filter.billingPeriod,
    }

    try {
      const res = await runtimeFetch(`/api/finance/settlements/exports/${encodeURIComponent(activeJobRef)}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })

      if (res.status === 403) {
        pollInFlightRef.current = false
        setPollingStatus(false)
        exportPhaseRef.current = 'ready'
        setExportPhase('ready')
        setHttpForbidden(true)
        return
      }

      if (res.status >= 500 || !res.ok) {
        pollInFlightRef.current = false
        setPollingStatus(false)
        exportPhaseRef.current = 'failed'
        setExportPhase('failed')
        return
      }

      const payload: unknown = await res.json().catch(() => ({}))
      const outcome = normalizeExportJobPayload({
        httpStatus: res.status,
        payload,
        fallbackPreview: csvPreview,
        filterSnapshot,
        internalLedgerOnly: !externalGatewayConnected,
      })

      pollInFlightRef.current = false
      setPollingStatus(false)

      if (outcome.state === 'generating') {
        setActiveJobRef(outcome.exportRef)
        exportPhaseRef.current = 'generating'
        setExportPhase('generating')
        return
      }
      if (outcome.state === 'completed') {
        setLatestReceipt(outcome.receipt)
        setActiveJobRef(null)
        exportPhaseRef.current = 'completed'
        setExportPhase('completed')
        return
      }
      exportPhaseRef.current = 'failed'
      setExportPhase('failed')
    } catch {
      pollInFlightRef.current = false
      setPollingStatus(false)
      exportPhaseRef.current = 'failed'
      setExportPhase('failed')
    }
  }, [activeJobRef, csvPreview, externalGatewayConnected, filter, runtimeFetch])

  const handleDownloadCsv = useCallback(() => {
    if (!latestReceipt) return
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return
    const blob = new Blob([`\uFEFF${latestReceipt.csvContent}`], { type: 'text/csv;charset=utf-8' })
    const objectUrl = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = latestReceipt.downloadFilename
    anchor.click()
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl)
    }
  }, [latestReceipt])

  const handleResetFilters = useCallback(() => {
    setFilter({
      periodType: 'all',
      currency: 'ALL',
      billingPeriod: '',
    })
  }, [])

  return (
    <div data-workbench="finance-recon-exports" data-export-phase={effectiveExportPhase} className="w-full min-w-0 space-y-6">
      {/* 顶栏工作区标识与刷新入口 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-3 py-1 text-xs font-medium text-ink">
            {copy.headerBar.roleBadgeLabel}
          </span>
          <span className="font-mono text-xs text-ink-muted">
            {copy.headerBar.workspaceRefLabel}: {safeWorkspaceRef}
          </span>
        </div>

        {!isForbidden ? (
          <Button
            type="button"
            variant="outline"
            data-action="refresh-settlements"
            disabled={listPhase === 'loading'}
            onClick={() => void loadSettlements(filter, normalizedRoleScope)}
            className="min-h-11"
          >
            {listPhase === 'loading' ? copy.headerBar.refreshingBtn : copy.headerBar.refreshBtn}
          </Button>
        ) : null}
      </div>

      {/* 财务角色门禁阻断态（403 非财务/所有者角色） */}
      {isForbidden ? (
        <section
          aria-labelledby={forbiddenHeadingId}
          data-state="export-forbidden"
          role="alert"
          className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-danger/30 bg-surface px-2.5 py-0.5 text-xs font-semibold text-danger">
              {copy.forbidden.badge}
            </span>
            <h2 id={forbiddenHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.forbidden.title}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.forbidden.description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.forbidden.backToQuotesBtn}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet" className="min-h-11">
                {copy.forbidden.openWalletBtn}
              </Link>
            </Button>
          </div>
        </section>
      ) : (
        <>
          {/* 外部支付通道未接通诚实说明（严禁伪造外部银行清算流水号） */}
          {!externalGatewayConnected ? (
            <div
              data-state="external-gateway-unconnected"
              role="status"
              className="space-y-1.5 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-surface px-2.5 py-0.5 text-xs font-semibold text-warn">
                  {copy.honestyNotice.badge}
                </span>
                <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{copy.honestyNotice.title}</p>
              </div>
              <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.honestyNotice.body}</p>
            </div>
          ) : null}

          {/* 1. 对账周期、币种与账期多维筛选表单 */}
          <section
            aria-labelledby={filtersHeadingId}
            className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id={filtersHeadingId} className="type-h2 text-ink">
                {copy.filters.heading}
              </h2>
              <Button type="button" variant="outline" data-action="reset-filters" onClick={handleResetFilters} className="min-h-11">
                {copy.filters.resetBtn}
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={periodSelectId} className="text-sm font-medium text-ink">
                  {copy.filters.periodTypeLabel}
                </label>
                <select
                  id={periodSelectId}
                  name="periodType"
                  value={filter.periodType}
                  onChange={(e) => {
                    const nextVal = e.target.value as ReconPeriodFilter
                    setFilter((prev) => ({
                      ...prev,
                      periodType: nextVal === 'daily' || nextVal === 'monthly' ? nextVal : 'all',
                    }))
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand"
                >
                  <option value="all">{copy.filters.periodTypes.all}</option>
                  <option value="daily">{copy.filters.periodTypes.daily}</option>
                  <option value="monthly">{copy.filters.periodTypes.monthly}</option>
                </select>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={currencySelectId} className="text-sm font-medium text-ink">
                  {copy.filters.currencyLabel}
                </label>
                <select
                  id={currencySelectId}
                  name="currency"
                  value={filter.currency}
                  onChange={(e) => {
                    const nextCurrency = e.target.value
                    setFilter((prev) => ({ ...prev, currency: nextCurrency }))
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand"
                >
                  {SUPPORTED_FILTER_CURRENCIES.map((code) => (
                    <option key={code} value={code}>
                      {code === 'ALL' ? copy.filters.currencyAll : code}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={billingInputId} className="text-sm font-medium text-ink">
                  {copy.filters.billingPeriodLabel}
                </label>
                <input
                  id={billingInputId}
                  name="billingPeriod"
                  type="text"
                  value={filter.billingPeriod}
                  placeholder={copy.filters.billingPeriodPlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    const nextPeriod = e.target.value
                    setFilter((prev) => ({ ...prev, billingPeriod: nextPeriod }))
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand"
                />
              </div>
            </div>
          </section>

          {/* 2. 分币种最小货币单位 BigInt 无损汇总 */}
          <section
            aria-labelledby={summariesHeadingId}
            data-section="currency-summaries"
            className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
          >
            <div className="space-y-1">
              <h2 id={summariesHeadingId} className="type-h2 text-ink">
                {copy.summaries.heading}
              </h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.summaries.description}</p>
            </div>

            {currencySummaries.length === 0 ? (
              <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
                {copy.summaries.empty}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {currencySummaries.map((bucket) => (
                  <article
                    key={bucket.currency}
                    data-slot="currency-summary-card"
                    data-currency={bucket.currency}
                    className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
                      <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 font-mono text-xs font-semibold text-ink">
                        {bucket.currency}
                      </span>
                      <span className="text-xs text-ink-muted tabular-nums">
                        {copy.summaries.reportCountLabel}: {bucket.reportCount} · {copy.summaries.txnCountLabel}: {bucket.transactionCount}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <DataRow label={copy.summaries.grossLabel} value={formatMinorAmount(bucket.grossMinor, bucket.currency, locale)} />
                      <DataRow label={copy.summaries.refundLabel} value={formatMinorAmount(bucket.refundMinor, bucket.currency, locale)} />
                      <DataRow
                        label={copy.summaries.feeLabel}
                        value={withUnknownFee(formatMinorAmount(bucket.feeMinor, bucket.currency, locale), bucket, copy.settlements.unknownFee, 'fee')}
                      />
                      <DataRow
                        label={copy.summaries.netLabel}
                        value={withUnknownFee(formatMinorAmount(bucket.netMinor, bucket.currency, locale), bucket, copy.settlements.unknownFee, 'net')}
                      />
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* 3. 导出全生命周期控制与核验回执面板 */}
          <section
            aria-labelledby={exportHeadingId}
            className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id={exportHeadingId} className="type-h2 text-ink">
                    {copy.exportLifecycle.heading}
                  </h2>
                  <span
                    data-slot="export-phase-badge"
                    className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${EXPORT_PHASE_BADGE_CLASS[effectiveExportPhase]}`}
                  >
                    {copy.exportLifecycle.phases[effectiveExportPhase]}
                  </span>
                </div>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.exportLifecycle.description}</p>
              </div>

              <Button
                type="button"
                data-action="generate-export"
                disabled={exportPhase === 'generating' || filteredItems.length === 0}
                aria-busy={exportPhase === 'generating' ? 'true' : 'false'}
                onClick={() => void executeExportRequest()}
                className="min-h-11"
              >
                {exportPhase === 'generating' ? copy.exportLifecycle.generatingBtn : copy.exportLifecycle.generateBtn}
              </Button>
            </div>

            {exportPhase === 'generating' ? (
              <div data-state="export-generating" role="status" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{copy.exportLifecycle.generatingTitle}</p>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.exportLifecycle.generatingBody}</p>
                </div>
                {activeJobRef ? (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="font-mono text-xs font-medium text-ink">
                      {copy.exportLifecycle.jobRefLabel}: {activeJobRef}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      data-action="poll-export-status"
                      disabled={pollingStatus}
                      onClick={() => void handlePollExportStatus()}
                      className="min-h-11"
                    >
                      {pollingStatus ? copy.exportLifecycle.pollingStatusBtn : copy.exportLifecycle.pollStatusBtn}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {exportPhase === 'failed' ? (
              <div
                data-state="export-failed"
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-semibold text-danger [overflow-wrap:anywhere]">{copy.exportLifecycle.failedTitle}</p>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.exportLifecycle.failedBody}</p>
                </div>
                <Button type="button" variant="outline" data-action="retry-export" onClick={handleRetryExport} className="min-h-11">
                  {copy.exportLifecycle.retryBtn}
                </Button>
              </div>
            ) : null}

            {exportPhase === 'completed' && latestReceipt ? (
              <div data-section="export-receipt" role="status" className="space-y-3.5 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-ok/30 bg-surface px-2.5 py-0.5 text-xs font-semibold text-ok">
                      {copy.exportLifecycle.receipt.badge}
                    </span>
                    <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{copy.exportLifecycle.receipt.title}</p>
                  </div>
                  <Button
                    type="button"
                    data-action="download-csv"
                    data-download-filename={latestReceipt.downloadFilename}
                    onClick={handleDownloadCsv}
                    className="min-h-11"
                  >
                    {copy.exportLifecycle.receipt.downloadCsvBtn}
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <DataRow label={copy.exportLifecycle.receipt.exportRefLabel} value={latestReceipt.exportRef} />
                  <DataRow label={copy.exportLifecycle.receipt.rowCountLabel} value={String(latestReceipt.rowCount)} />
                  <DataRow label={copy.exportLifecycle.receipt.checksumLabel} value={latestReceipt.checksumDigest} />
                  <DataRow
                    label={copy.exportLifecycle.receipt.generatedAtLabel}
                    value={<ReaderTime value={formatUtcTimestamp(latestReceipt.generatedAt, locale, latestReceipt.generatedAt)} />}
                  />
                  <DataRow
                    label={copy.exportLifecycle.receipt.sourceScopeLabel}
                    value={
                      latestReceipt.internalLedgerOnly
                        ? copy.exportLifecycle.receipt.sourceInternalLedger
                        : copy.exportLifecycle.receipt.sourceExternalConnected
                    }
                    className="sm:col-span-2"
                  />
                </div>
              </div>
            ) : null}
          </section>

          <section data-section="export-history" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 md:p-5">
            <div className="space-y-1">
              <h2 className="type-h2 text-ink">{copy.history.heading}</h2>
              <p className="type-body text-ink-muted">{copy.history.description}</p>
            </div>
            {pastExports.length === 0 ? (
              <p className="type-body text-ink-muted">{copy.history.empty}</p>
            ) : (
              <ul className="space-y-3">
                {pastExports.map((entry) => (
                  <li
                    key={entry.exportId}
                    data-past-export={entry.exportId}
                    className="flex min-w-0 flex-col gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <p className="font-mono type-body-strong text-ink">{entry.exportId}</p>
                      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                        <ReaderTime value={formatUtcTimestamp(entry.generatedAt, locale, entry.generatedAt)} /> ·{' '}
                        {interpolateTemplate(copy.history.rows, { count: entry.rowCount })} · {entry.checksumDigest}
                      </p>
                    </div>
                    {entry.csv === null ? (
                      <p className="type-caption text-ink-muted">{copy.history.noFile}</p>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        data-action="download-past-export"
                        onClick={() => downloadCsvFile(`recon-${entry.exportId}.csv`, entry.csv ?? '')}
                        className="min-h-11"
                      >
                        {copy.exportLifecycle.receipt.downloadCsvBtn}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 4. 日结 / 月结对账报表列表（1440px 语义化表格 + 390px 移动卡片化） */}
          <section
            aria-labelledby={settlementsHeadingId}
            className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
          >
            <div className="space-y-1">
              <h2 id={settlementsHeadingId} className="type-h2 text-ink">
                {copy.settlements.heading}
              </h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.settlements.description}</p>
            </div>

            {listPhase === 'loading' ? (
              <p role="status" className="text-sm text-ink-muted">
                {copy.settlements.loading}
              </p>
            ) : listPhase === 'error' ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
                {copy.settlements.loadError}
              </p>
            ) : filteredItems.length === 0 ? (
              <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
                {copy.settlements.empty}
              </p>
            ) : (
              <div className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line bg-canvas">
                <table data-slot="settlements-table" className="block w-full min-w-0 border-collapse text-left md:table">
                  <caption id={settlementsCaptionId} className="sr-only">
                    {copy.settlements.table.caption}
                  </caption>
                  <thead className="hidden border-b border-line bg-surface-muted md:table-header-group">
                    <tr>
                      <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                        {copy.settlements.table.colRefPeriod}
                      </th>
                      <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                        {copy.settlements.table.colCycleCurrency}
                      </th>
                      <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                        {copy.settlements.table.colGrossRefund}
                      </th>
                      <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                        {copy.settlements.table.colFeeNet}
                      </th>
                      <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                        {copy.settlements.table.colCounterparty}
                      </th>
                      <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                        {copy.settlements.table.colClearingSource}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="block divide-y divide-line md:table-row-group">
                    {filteredItems.map((item) => (
                      <tr
                        key={item.shortRef}
                        data-slot="settlement-row"
                        data-settlement-ref={item.shortRef}
                        data-period-type={item.periodType}
                        className="block space-y-2.5 p-4 hover:bg-surface-hover md:table-row md:space-y-0 md:p-0"
                      >
                        <th scope="row" className="block min-w-0 align-top font-normal md:table-cell md:px-4 md:py-3.5">
                          <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.settlements.table.colRefPeriod}</span>
                          <div className="space-y-1">
                            <span className="block font-mono text-sm font-medium text-ink">{item.shortRef}</span>
                            <span className="block font-mono text-xs text-ink-muted">{item.billingPeriod}</span>
                          </div>
                        </th>

                        <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                          <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.settlements.table.colCycleCurrency}</span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 text-xs font-medium text-ink">
                              {copy.settlements.periodBadges[item.periodType]}
                            </span>
                            <span className="font-mono text-xs font-semibold text-ink">{item.currency}</span>
                            <span className="text-xs text-ink-muted tabular-nums">
                              ({item.transactionCount} {copy.settlements.table.txnCountSuffix})
                            </span>
                          </div>
                        </td>

                        <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                          <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.settlements.table.colGrossRefund}</span>
                          <div className="space-y-1 text-xs tabular-nums">
                            <p className="text-ink">
                              {copy.settlements.table.grossPrefix}:{' '}
                              <span className="font-semibold">{formatMinorAmount(item.grossMinor, item.currency, locale)}</span>
                            </p>
                            <p className="text-ink-muted">
                              {copy.settlements.table.refundPrefix}:{' '}
                              <span className="font-medium">{formatMinorAmount(item.refundMinor, item.currency, locale)}</span>
                            </p>
                          </div>
                        </td>

                        <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                          <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.settlements.table.colFeeNet}</span>
                          <div className="space-y-1 text-xs tabular-nums">
                            <p className="text-ink-muted">
                              {copy.settlements.table.feePrefix}:{' '}
                              <span className="font-medium">
                                {withUnknownFee(formatMinorAmount(item.feeMinor, item.currency, locale), item, copy.settlements.unknownFee, 'fee')}
                              </span>
                            </p>
                            <p className="text-ink">
                              {copy.settlements.table.netPrefix}:{' '}
                              <span className="font-semibold">
                                {withUnknownFee(formatMinorAmount(item.netMinor, item.currency, locale), item, copy.settlements.unknownFee, 'net')}
                              </span>
                            </p>
                          </div>
                        </td>

                        <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                          <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.settlements.table.colCounterparty}</span>
                          <span className="block text-xs text-ink [overflow-wrap:anywhere]">{item.counterpartyLabel}</span>
                        </td>

                        <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                          <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.settlements.table.colClearingSource}</span>
                          <span className="block text-xs text-ink-muted [overflow-wrap:anywhere]">
                            {item.externalClearingRef ?? copy.settlements.clearingInternalOnly}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 5. CSV 表头与前 20 行结构化安全预览（自动单引号转义 = / + / - / @） */}
          <section
            aria-labelledby={csvPreviewHeadingId}
            data-section="csv-preview"
            className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <h2 id={csvPreviewHeadingId} className="type-h2 text-ink">
                  {copy.csvPreview.heading}
                </h2>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.csvPreview.description}</p>
              </div>
              <div data-slot="csv-preview-meta" className="text-xs text-ink-muted tabular-nums">
                <span>
                  {interpolateTemplate(copy.csvPreview.metaShowing, {
                    shown: csvPreview.previewRows.length,
                    total: csvPreview.totalRowCount,
                  })}
                </span>
                {csvPreview.truncatedCount > 0 ? (
                  <span className="block text-warn">{interpolateTemplate(copy.csvPreview.metaTruncated, { truncated: csvPreview.truncatedCount })}</span>
                ) : null}
              </div>
            </div>

            {keyedPreviewRows.length === 0 ? (
              <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
                {copy.csvPreview.empty}
              </p>
            ) : (
              <div className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line bg-canvas">
                <table data-slot="csv-preview-table" className="w-full min-w-0 border-collapse text-left text-xs">
                  <caption id={csvPreviewCaptionId} className="sr-only">
                    {copy.csvPreview.caption}
                  </caption>
                  <thead className="border-b border-line bg-surface-muted">
                    <tr>
                      {csvPreview.headers.map((header) => (
                        <th key={header} scope="col" className="whitespace-nowrap px-3 py-2.5 font-semibold text-ink-muted">
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line font-mono">
                    {keyedPreviewRows.map((entry) => (
                      <tr key={entry.rowKey} data-slot="csv-preview-row" className="hover:bg-surface-hover">
                        {entry.cells.map((cell) => (
                          <td key={cell.colKey} className="px-3 py-2 text-ink [overflow-wrap:anywhere]">
                            {cell.value}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
