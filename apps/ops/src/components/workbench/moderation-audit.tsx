'use client'

import Link from 'next/link'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { AbuseEnforcementPanel } from '../enforcement/abuse-enforcement-panel'
import type { EnforcementActionRecord, KybCaseVersionSnapshot } from '../enforcement/enforcement-kyb-model'
import { KybConflictResolverPanel } from '../enforcement/kyb-conflict-resolver-panel'
import { type OpsAbuseReportRecord, OpsClientApiError, type OpsLiveSectionData, submitOpsReportResolutionClientRequest } from './ops-live-client'
import { KpiCard, OpsDrawerDialog, OpsModalDialog, type OpsWorkbenchCopy, PolicyNotice, ResponsiveTable, StatusBadge } from './primitives'

const FALLBACK_OPS_STAFF_ID = 'e1000000-0000-4000-8000-000000000001'
const CJK_RE = /[\u4e00-\u9fff]/
const UUID_TEST_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const shortRef = (id: string | null | undefined, prefix: string) => (id ? `${prefix}-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}` : null)

export async function commitOpsTrustSafetyEnforcement(
  input: {
    readonly tenantUuid: string
    readonly reportId?: string | null
    readonly level: string
    readonly policyCode: string
    readonly merchantNotice: string
    readonly receiptRef: string
  },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  const operation = input.level === 'L3_SUSPEND' || input.level === 'L4_BAN' ? 'request_freeze' : 'warn'
  const cleanReceipt = input.receiptRef.replace(/[^A-Za-z0-9_.:-]/g, '-')
  const idempotencyKey = `ops-ts-enf-${cleanReceipt}-${Date.now()}`.slice(0, 96)
  const res = await fetchImpl('/api/ops/enforcement', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operation,
      tenantId: input.tenantUuid,
      ...(input.reportId ? { reportId: input.reportId } : {}),
      policyCode: input.policyCode,
      merchantNotice: input.merchantNotice,
      reason: input.merchantNotice,
      idempotencyKey,
    }),
  })
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { code?: string; error?: string }
    throw new OpsClientApiError(res.status, json.code ?? json.error ?? 'request_failed')
  }
}

export function TrustSafetyWorkbench({ wb, locale = 'zh-CN', liveData }: { wb: OpsWorkbenchCopy; locale?: string; liveData?: OpsLiveSectionData }) {
  const ts = wb.trustSafety
  const isLive = Boolean(liveData?.connected)
  const isEn = locale === 'en'
  const liveBadge = isEn ? 'Live DB' : '真库已连接'

  const [category, setCategory] = useState('all')
  const [priority, setPriority] = useState('all')
  const [query, setQuery] = useState('')
  const [actionHint, setActionHint] = useState('')

  const [liveReports, setLiveReports] = useState<readonly OpsAbuseReportRecord[]>(liveData?.reports ?? [])
  const [selectedReportId, setSelectedReportId] = useState<string | null>(() => liveData?.reports?.[0]?.id ?? null)

  const [resolveModalOpen, setResolveModalOpen] = useState(false)
  const [nextStatus, setNextStatus] = useState<'IN_REVIEW' | 'ACTIONED' | 'DISMISSED'>('IN_REVIEW')
  const [resolveReason, setResolveReason] = useState('')
  const [resolutionNote, setResolutionNote] = useState('')
  const [emergencyOfflineTenant, setEmergencyOfflineTenant] = useState(false)
  const [resolveError, setResolveError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (liveData?.reports) {
      setLiveReports(liveData.reports)
      setSelectedReportId((prev) => {
        if (prev && liveData.reports?.some((item) => item.id === prev)) return prev
        return liveData.reports?.[0]?.id ?? null
      })
    }
  }, [liveData?.reports])

  const catId = useId()
  const prioId = useId()
  const searchId = useId()
  const resolveReasonId = useId()
  const resolutionNoteId = useId()
  const emergencyCheckId = useId()
  const resolveErrorId = useId()
  const resolveReasonRef = useRef<HTMLTextAreaElement>(null)

  const hasFilter = category !== 'all' || priority !== 'all' || query.trim() !== ''

  const filteredReports = isLive
    ? liveReports.filter((item) => {
        if (category !== 'all' && !item.category.toLowerCase().includes(category.toLowerCase())) {
          return false
        }
        if (priority !== 'all') {
          if (priority === 'p0' && item.source !== 'SITE_FOOTER') return false
          if (priority === 'open' && item.status !== 'NEW' && item.status !== 'IN_REVIEW') return false
        }
        const q = query.trim().toLowerCase()
        if (q) {
          const hay =
            `${shortRef(item.id, 'RPT') ?? ''} ${item.source} ${item.category} ${item.targetUrl} ${item.tenantLegalName ?? ''} ${item.tenantSlug ?? ''}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
    : []

  const selectedReport = isLive ? (filteredReports.find((item) => item.id === selectedReportId) ?? filteredReports[0] ?? null) : null
  const isReadOnlyStaff = Boolean(liveData?.staff?.isQaReadOnly || liveData?.staff?.opsRole === 'OPS_READONLY')
  const canMutateSelected = Boolean(!isReadOnlyStaff && selectedReport && selectedReport.status !== 'ACTIONED' && selectedReport.status !== 'DISMISSED')
  const currentStaffId = liveData?.staff?.staffId ?? FALLBACK_OPS_STAFF_ID
  const currentStaffDisplayName = liveData?.staff?.displayName

  const resolveLiveTenantUuid = (target: string): string | null => {
    const trimmed = target.trim()
    if (!trimmed) return selectedReport?.tenantId ?? null
    if (UUID_TEST_RE.test(trimmed)) return trimmed.toLowerCase()
    const lower = trimmed.toLowerCase()
    const upper = trimmed.toUpperCase()
    const fromReport = liveReports.find((r) => r.tenantId && ((r.tenantSlug && r.tenantSlug.toLowerCase() === lower) || shortRef(r.tenantId, 'TNT') === upper))
    if (fromReport?.tenantId) return fromReport.tenantId
    const fromTenants = liveData?.tenants?.find((t) => t.slug.toLowerCase() === lower || shortRef(t.tenantId, 'TNT') === upper)
    if (fromTenants?.tenantId) return fromTenants.tenantId
    return selectedReport?.tenantId ?? null
  }

  const handleLiveEnforcementCommitted = async (record: EnforcementActionRecord): Promise<void> => {
    const tenantUuid = resolveLiveTenantUuid(record.tenantTarget)
    if (!tenantUuid) {
      setActionHint(
        isEn
          ? 'Unable to resolve target tenant in live database; open /enforcement to select from directory.'
          : '未能解析目标租户真库标识，请打开 /enforcement 专页选择租户执行。',
      )
      return
    }
    try {
      await commitOpsTrustSafetyEnforcement({
        tenantUuid,
        reportId: record.reportId && UUID_TEST_RE.test(record.reportId) ? record.reportId : null,
        level: record.level,
        policyCode: record.policyCode,
        merchantNotice: record.merchantNotice,
        receiptRef: record.receiptRef,
      })
      setActionHint(isEn ? `Enforcement ${record.receiptRef} persisted to PostgreSQL.` : `违规处置 ${record.receiptRef} 已落库并写入审计日志。`)
    } catch (error) {
      const code = error instanceof OpsClientApiError ? error.code : 'request_failed'
      setActionHint(isEn ? `Failed to persist enforcement (${code}).` : `违规处置落库失败（${code}）。`)
    }
  }

  const liveRows = isLive
    ? filteredReports.map((item) => {
        const isSelected = selectedReport?.id === item.id
        const rowShortId = shortRef(item.id, 'RPT') ?? item.id.slice(0, 8)
        const statusTone = item.status === 'ACTIONED' ? 'danger' : item.status === 'DISMISSED' ? 'neutral' : item.status === 'IN_REVIEW' ? 'warn' : 'info'
        const displayTenant =
          item.tenantLegalName && !(isEn && CJK_RE.test(item.tenantLegalName)) ? item.tenantLegalName : (item.tenantSlug ?? wb.common.emptyDash)
        return {
          id: rowShortId,
          cells: [
            <button
              key={`pick-${rowShortId}`}
              type="button"
              onClick={() => setSelectedReportId(item.id)}
              aria-pressed={isSelected}
              className="ui-interactive inline-flex min-h-11 items-center text-left font-medium text-brand underline-offset-2 hover:underline"
            >
              {`${item.id.slice(0, 8)} · ${item.source}`}
            </button>,
            item.category,
            <StatusBadge key={`src-${rowShortId}`} tone="info">
              {item.source}
            </StatusBadge>,
            <div key={`target-${rowShortId}`} className="space-y-0.5">
              <p className="font-medium text-ink">{displayTenant}</p>
              <p className="break-all text-xs text-ink-muted">{item.targetUrl}</p>
            </div>,
            <StatusBadge key={`st-${rowShortId}`} tone={statusTone}>
              {item.status}
            </StatusBadge>,
          ],
        }
      })
    : undefined

  const openResolveModal = (targetStatus: 'IN_REVIEW' | 'ACTIONED' | 'DISMISSED', withTakedown = false) => {
    if (!selectedReport || !canMutateSelected) {
      setActionHint(isEn ? 'Select an open abuse report (NEW or IN_REVIEW) to process.' : '请先选择一条待处理的举报工单（NEW 或 IN_REVIEW）。')
      return
    }
    setNextStatus(targetStatus)
    setEmergencyOfflineTenant(withTakedown && Boolean(selectedReport.tenantId))
    setResolveReason('')
    setResolutionNote('')
    setResolveError('')
    setResolveModalOpen(true)
  }

  const handleResolveSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedReport) return
    const trimmedReason = resolveReason.trim()
    const trimmedNote = resolutionNote.trim()
    if (trimmedReason.length < 4) {
      setResolveError(isEn ? 'Audit reason must be at least 4 characters.' : '审计原因不得少于 4 个字符。')
      resolveReasonRef.current?.focus()
      return
    }
    if ((nextStatus === 'ACTIONED' || nextStatus === 'DISMISSED') && trimmedNote.length === 0) {
      setResolveError(isEn ? 'Resolution note is required when closing a report.' : '结案或驳回举报时必须填写处置结论说明。')
      return
    }
    setResolveError('')
    setSubmitting(true)
    try {
      const result = await submitOpsReportResolutionClientRequest(selectedReport.id, {
        nextStatus,
        reason: trimmedReason,
        resolutionNote: nextStatus === 'ACTIONED' || nextStatus === 'DISMISSED' ? trimmedNote : undefined,
        emergencyOfflineTenant: nextStatus === 'ACTIONED' ? emergencyOfflineTenant : false,
      })
      setLiveReports((prev) => prev.map((row) => (row.id === result.report.id ? result.report : row)))
      setActionHint(
        isEn
          ? `Report ${result.report.id.slice(0, 8)} updated to ${result.report.status}.`
          : `举报工单 ${result.report.id.slice(0, 8)} 已更新为 ${result.report.status} 并写入审计日志。`,
      )
      setResolveModalOpen(false)
    } catch (error) {
      const code = error instanceof OpsClientApiError ? error.code : 'request_failed'
      setResolveError(isEn ? `Failed to update report (${code}).` : `举报工单处置失败（${code}）。`)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-5">
      <PolicyNotice tone="info">{ts.banner}</PolicyNotice>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor={catId} className="block text-xs font-medium text-ink-muted">
              {ts.categoryLabel}
            </label>
            <select
              id={catId}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(ts.categoryOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={prioId} className="block text-xs font-medium text-ink-muted">
              {ts.priorityLabel}
            </label>
            <select
              id={prioId}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(ts.priorityOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              {ts.searchLabel}
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={ts.searchPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>
            {hasFilter
              ? wb.common.filterActiveHint
              : isLive
                ? isEn
                  ? `${filteredReports.length} abuse reports loaded`
                  : `已加载 ${filteredReports.length} 条举报与安全工单`
                : ts.emptyRow}
          </span>
          <div className="flex items-center gap-2">
            {hasFilter ? (
              <button
                type="button"
                onClick={() => {
                  setCategory('all')
                  setPriority('all')
                  setQuery('')
                }}
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line px-3 text-xs text-ink hover:bg-surface-hover"
              >
                {wb.common.resetFilters}
              </button>
            ) : null}
            <StatusBadge tone={isLive ? 'ok' : 'pending'}>{isLive ? liveBadge : wb.common.pendingBadge}</StatusBadge>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.5fr_1fr]">
        <div className="min-w-0">
          <ResponsiveTable
            caption={ts.tableCaption}
            columns={[ts.cols.caseId, ts.cols.category, ts.cols.priority, ts.cols.target, ts.cols.status]}
            emptyMessage={ts.emptyRow}
            rows={liveRows}
          />
        </div>

        <aside className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-sm font-semibold text-ink">{ts.guideTitle}</h2>
          <p className="text-sm leading-6 text-ink-muted">{ts.guideBody}</p>
          <div className="flex flex-wrap gap-2">
            <StatusBadge tone="info">{ts.badges.pendingReview}</StatusBadge>
            <StatusBadge tone="warn">{ts.badges.supplementHeld}</StatusBadge>
            <StatusBadge tone="danger">{ts.badges.legalEscalated}</StatusBadge>
          </div>
          {isLive && selectedReport ? (
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink">
              <p className="font-medium">{`${selectedReport.id.slice(0, 8)} · ${selectedReport.source} · ${selectedReport.category} (${selectedReport.status})`}</p>
              <p className="mt-1 break-all text-ink-muted">{selectedReport.targetUrl}</p>
              {selectedReport.resolutionNote ? <p className="mt-1 text-ink-muted">{selectedReport.resolutionNote}</p> : null}
            </div>
          ) : null}
          {isLive ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={!canMutateSelected}
                onClick={() => openResolveModal('ACTIONED', true)}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-3 text-xs font-medium text-danger hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-50"
              >
                {ts.actions.takedown}
              </button>
              <button
                type="button"
                disabled={!canMutateSelected}
                onClick={() => openResolveModal('IN_REVIEW', false)}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {ts.actions.requestSupplement}
              </button>
              <button
                type="button"
                disabled={!canMutateSelected}
                onClick={() => openResolveModal('DISMISSED', false)}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {ts.actions.dismiss}
              </button>
              <button
                type="button"
                disabled={!canMutateSelected}
                onClick={() => openResolveModal('ACTIONED', false)}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {ts.actions.escalate}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(
                [
                  ['takedown', ts.actions.takedown],
                  ['supplement', ts.actions.requestSupplement],
                  ['dismiss', ts.actions.dismiss],
                  ['escalate', ts.actions.escalate],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-disabled="true"
                  onClick={() => setActionHint(ts.actions.disabledHint)}
                  className="inline-flex min-h-11 cursor-not-allowed items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 text-xs font-medium text-ink-muted"
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {isLive ? (
            <Link
              href="/enforcement"
              className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {isEn ? 'Open enforcement console' : '打开违规处置专页'}
            </Link>
          ) : null}
          <p role="status" aria-live="polite" className="text-xs text-ink-muted">
            {actionHint ||
              (isLive
                ? isEn
                  ? 'Select a report row to triage, action, or dismiss with immutable audit logging.'
                  : '选择左侧举报工单即可执行接手核查、联动站点下线结案或驳回，全程写入不可篡改审计表。'
                : ts.actions.disabledHint)}
          </p>
        </aside>
      </div>

      <AbuseEnforcementPanel
        locale={locale}
        currentStaffId={currentStaffId}
        currentStaffDisplayName={currentStaffDisplayName}
        defaultTenantTarget={selectedReport?.tenantSlug ?? shortRef(selectedReport?.tenantId, 'TNT') ?? ''}
        defaultTenantDisplayName={selectedReport?.tenantLegalName ?? null}
        linkedReportId={selectedReport?.id ?? null}
        isLiveConnected={isLive}
        onEnforcementCommitted={isLive ? handleLiveEnforcementCommitted : undefined}
      />

      {isLive ? (
        <OpsModalDialog
          open={resolveModalOpen}
          onClose={() => setResolveModalOpen(false)}
          modalId="report-resolve"
          title={isEn ? `Process abuse report (${nextStatus})` : `处置举报工单（${nextStatus}）`}
          subtitle={selectedReport ? `${selectedReport.source} · ${selectedReport.category} · ${selectedReport.targetUrl}` : ''}
          closeLabel={wb.common.close}
        >
          <form onSubmit={handleResolveSubmit} className="space-y-4" noValidate>
            <div>
              <label htmlFor={resolveReasonId} className="block text-xs font-medium text-ink-muted">
                {isEn ? 'Audit reason (min 4 characters)' : '审计原因（至少 4 个字符）'}
              </label>
              <textarea
                ref={resolveReasonRef}
                id={resolveReasonId}
                name="reason"
                rows={2}
                required
                aria-invalid={resolveError ? 'true' : 'false'}
                aria-describedby={resolveError ? resolveErrorId : undefined}
                value={resolveReason}
                onChange={(e) => setResolveReason(e.target.value)}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            {nextStatus === 'ACTIONED' || nextStatus === 'DISMISSED' ? (
              <div>
                <label htmlFor={resolutionNoteId} className="block text-xs font-medium text-ink-muted">
                  {isEn ? 'Resolution note (persisted to abuse_report.resolution_note)' : '处置结论说明（落库至 resolution_note）'}
                </label>
                <textarea
                  id={resolutionNoteId}
                  name="resolutionNote"
                  rows={3}
                  required
                  value={resolutionNote}
                  onChange={(e) => setResolutionNote(e.target.value)}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                />
              </div>
            ) : null}

            {nextStatus === 'ACTIONED' && selectedReport?.tenantId ? (
              <div className="flex items-center gap-2">
                <input
                  id={emergencyCheckId}
                  type="checkbox"
                  checked={emergencyOfflineTenant}
                  onChange={(e) => setEmergencyOfflineTenant(e.target.checked)}
                  className="size-4 rounded border-line"
                />
                <label htmlFor={emergencyCheckId} className="text-xs text-ink">
                  {isEn
                    ? 'Atomically take down tenant site (site_status = OFFLINE) in the same transaction'
                    : '在同一事务中联动将该涉事租户站点应急下线（site_status = OFFLINE）'}
                </label>
              </div>
            ) : null}

            {resolveError ? (
              <p id={resolveErrorId} role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                {resolveError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                data-safe-cancel=""
                // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe cancel button in confirmation modal
                autoFocus
                onClick={() => setResolveModalOpen(false)}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {wb.common.cancel}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
              >
                {isEn ? 'Confirm disposition' : '确认提交处置'}
              </button>
            </div>
          </form>
        </OpsModalDialog>
      ) : null}
    </div>
  )
}

export function KybWorkbench({
  wb,
  locale,
  initialKybCase = null,
  serverKybCase = null,
  screeningProviderConnected = true,
  liveData,
}: {
  wb: OpsWorkbenchCopy
  locale?: string
  initialKybCase?: KybCaseVersionSnapshot | null
  serverKybCase?: KybCaseVersionSnapshot | null
  screeningProviderConnected?: boolean
  liveData?: OpsLiveSectionData
}) {
  const kyb = wb.kyb
  const resolvedLocale = locale ?? (wb.common.pendingBadge === 'Pending connection' ? 'en' : 'zh-CN')
  const isEn = resolvedLocale === 'en'
  const isLive = Boolean(liveData?.connected)
  const [queueFilter, setQueueFilter] = useState('all')
  const [screeningFilter, setScreeningFilter] = useState('all')
  const [checklistOpen, setChecklistOpen] = useState(false)

  const queueId = useId()
  const screeningId = useId()

  const kybFigures = liveData?.figures?.kyb
  const filteredKybRows = kybFigures?.rows.filter((row) => {
    if (queueFilter !== 'all' && row.queueKind !== queueFilter) return false
    if (screeningFilter !== 'all' && row.screeningKind !== screeningFilter) return false
    return true
  })

  const liveTableRows = filteredKybRows?.map((row) => {
    const safeEntity = isEn && CJK_RE.test(row.entityName) ? row.tenantSlug : row.entityName
    const statusTone = row.statusCode === 'NEEDS_INFO' ? 'warn' : row.queueKind === 'high-risk-payout' ? 'danger' : 'info'
    return {
      id: row.ticketCode,
      cells: [
        <Link
          key="case"
          href={row.queueKind === 'high-risk-payout' ? '/chargeback-cases' : `/kyb/${row.id.slice(4)}`}
          className="font-medium text-accent underline"
        >
          {row.ticketCode}
        </Link>,
        safeEntity,
        isEn ? row.triggerLabelEn : row.triggerLabelZh,
        row.screeningLabel,
        formatOpsMalaysiaDateTime(row.openedAtIso),
        <StatusBadge key={row.ticketCode} tone={statusTone}>
          {row.statusCode}
        </StatusBadge>,
      ],
    }
  })

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <KpiCard
          label={kyb.kpis.pendingKyb.label}
          value={isLive ? String(liveData?.overviewMetrics?.queueCounts.kyb ?? 0) : wb.common.emptyDash}
          badge={isLive ? (isEn ? 'Live DB' : '真库已连接') : wb.common.pendingBadge}
          hint={kyb.kpis.pendingKyb.hint}
        />
        <KpiCard
          label={kyb.kpis.highRiskPayout.label}
          value={isLive ? String(liveData?.overviewMetrics?.queueCounts['high-risk-payout'] ?? 0) : wb.common.emptyDash}
          badge={isLive ? (isEn ? 'Live DB' : '真库已连接') : wb.common.pendingBadge}
          hint={kyb.kpis.highRiskPayout.hint}
        />
        <KpiCard
          label={kyb.kpis.supplementHeld.label}
          value={isLive ? String(kybFigures?.supplementHeldCount ?? 0) : wb.common.emptyDash}
          badge={isLive ? (isEn ? 'Live DB' : '真库已连接') : wb.common.pendingBadge}
          hint={kyb.kpis.supplementHeld.hint}
        />
      </div>

      <section className="rounded-[var(--radius-card)] border border-warn/25 bg-warn-soft p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-2">
            <h2 className="text-sm font-semibold text-ink">{kyb.holdCardTitle}</h2>
            <p className="text-sm leading-6 text-ink-muted">{kyb.holdCardBody}</p>
            <div className="flex flex-wrap gap-2">
              <StatusBadge tone="warn">{kyb.holdBadges.waitingDocs}</StatusBadge>
              <StatusBadge tone="danger">{kyb.holdBadges.unapproved}</StatusBadge>
              <StatusBadge tone="info">{kyb.holdBadges.linkHeld}</StatusBadge>
            </div>
          </div>
          <button
            type="button"
            data-ops-drawer-trigger="kyb-checklist"
            onClick={() => setChecklistOpen(true)}
            className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {kyb.checklistButton}
          </button>
        </div>
      </section>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor={queueId} className="block text-xs font-medium text-ink-muted">
              {kyb.queueLabel}
            </label>
            <select
              id={queueId}
              value={queueFilter}
              onChange={(e) => setQueueFilter(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(kyb.queueOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={screeningId} className="block text-xs font-medium text-ink-muted">
              {kyb.screeningLabel}
            </label>
            <select
              id={screeningId}
              value={screeningFilter}
              onChange={(e) => setScreeningFilter(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(kyb.screeningOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <ResponsiveTable
        caption={kyb.tableCaption}
        columns={[kyb.cols.ticket, kyb.cols.entity, kyb.cols.trigger, kyb.cols.screening, kyb.cols.sla, kyb.cols.status]}
        emptyMessage={kyb.emptyRow}
        rows={liveTableRows}
      />

      {isLive && !initialKybCase ? (
        <section
          data-kyb-conflict-panel=""
          data-kyb-live-case-links=""
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-ink">{isEn ? 'Versioned KYB case review' : '企业验证乐观锁版本复核'}</h2>
              <p className="mt-1 text-xs leading-5 text-ink-muted">
                {isEn
                  ? 'Open any active KYB case below to review full entity evidence, sanctions checks, and optimistic version locks.'
                  : '点击下方任一待审企业验证短号，进入专页核验主体证照、制裁筛查与乐观锁版本判定。'}
              </p>
            </div>
            <StatusBadge tone="ok">{isEn ? 'Live DB' : '真库已连接'}</StatusBadge>
          </div>
          {(filteredKybRows ?? []).filter((row) => row.queueKind !== 'high-risk-payout').length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {(filteredKybRows ?? [])
                .filter((row) => row.queueKind !== 'high-risk-payout')
                .map((row) => {
                  const safeEntity = isEn && CJK_RE.test(row.entityName) ? row.tenantSlug : row.entityName
                  return (
                    <Link
                      key={`review-${row.ticketCode}`}
                      href={`/kyb/${encodeURIComponent(row.ticketCode)}`}
                      className="ui-interactive ui-press-outline inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      <span className="text-brand underline-offset-2">{row.ticketCode}</span>
                      <span className="text-ink-muted">{safeEntity}</span>
                    </Link>
                  )
                })}
            </div>
          ) : (
            <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs text-ink-muted">
              {isEn ? '0 open KYB review cases in the current scope.' : '当前范围内暂无待复核的企业验证案件。'}
            </p>
          )}
        </section>
      ) : (
        <KybConflictResolverPanel
          locale={resolvedLocale}
          currentStaffId={liveData?.staff?.staffId ?? FALLBACK_OPS_STAFF_ID}
          currentStaffDisplayName={liveData?.staff?.displayName}
          initialCase={initialKybCase}
          serverCase={serverKybCase}
          screeningProviderConnected={screeningProviderConnected}
          isLiveConnected={isLive}
        />
      )}

      <OpsDrawerDialog
        open={checklistOpen}
        onClose={() => setChecklistOpen(false)}
        drawerId="kyb-checklist"
        title={kyb.drawer.title}
        subtitle={kyb.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <ol className="list-decimal space-y-3 pl-5 text-sm leading-6 text-ink">
          <li>{kyb.drawer.items.item1}</li>
          <li>{kyb.drawer.items.item2}</li>
          <li>{kyb.drawer.items.item3}</li>
          <li>{kyb.drawer.items.item4}</li>
        </ol>
      </OpsDrawerDialog>
    </div>
  )
}

export function AuditWorkbench({ wb, locale = 'zh-CN', liveData }: { wb: OpsWorkbenchCopy; locale?: string; liveData?: OpsLiveSectionData }) {
  const au = wb.audit
  const isLive = Boolean(liveData?.connected)
  const isEn = locale === 'en'
  const liveBadge = isEn ? 'Live DB' : '真库已连接'

  const [timeRange, setTimeRange] = useState('24h')
  const [actor, setActor] = useState('')
  const [eventType, setEventType] = useState('all')
  const [requestId, setRequestId] = useState('')
  const [exportNotice, setExportNotice] = useState('')
  const [scopeOpen, setScopeOpen] = useState(false)

  const timeId = useId()
  const actorId = useId()
  const eventTypeId = useId()
  const reqId = useId()

  const hasFilter = timeRange !== '24h' || actor.trim() !== '' || eventType !== 'all' || requestId.trim() !== ''

  const filteredLogs = isLive
    ? (liveData?.auditLogs ?? []).filter((row) => {
        if (timeRange === '24h' || timeRange === '7d' || timeRange === '30d') {
          const windowMs = timeRange === '24h' ? 24 * 3600_000 : timeRange === '7d' ? 7 * 24 * 3600_000 : 30 * 24 * 3600_000
          const createdMs = Date.parse(row.createdAt)
          if (Number.isFinite(createdMs) && Date.now() - createdMs > windowMs) {
            return false
          }
        }
        const actorQuery = actor.trim().toLowerCase()
        if (actorQuery) {
          const hay = `${row.staffId ?? ''} ${row.actorId ?? ''} ${shortRef(row.staffId ?? row.actorId, 'STF') ?? ''} ${row.actorType}`.toLowerCase()
          if (!hay.includes(actorQuery)) return false
        }
        if (eventType !== 'all' && !row.action.toLowerCase().includes(eventType.toLowerCase())) {
          return false
        }
        const reqQuery = requestId.trim().toLowerCase()
        if (reqQuery) {
          const hay = `${row.requestId ?? ''} ${row.action} ${row.targetId ?? ''}`.toLowerCase()
          if (!hay.includes(reqQuery)) return false
        }
        return true
      })
    : []

  const liveRows = isLive
    ? filteredLogs.map((row) => ({
        id: row.id,
        cells: [
          formatOpsMalaysiaDateTime(row.createdAt),
          // 显示短号；完整编号留在提示里，便于核对与检索。
          <span key="actor" title={row.staffId ?? row.actorId ?? undefined}>
            {shortRef(row.staffId ?? row.actorId, 'STF') ?? row.actorType}
          </span>,
          <span key="tenant" title={row.tenantId ?? undefined}>
            {shortRef(row.tenantId, 'TNT') ?? wb.common.emptyDash}
          </span>,
          row.action,
          [row.targetType, row.accessReason].filter(Boolean).join(' · ') || wb.common.emptyDash,
          row.requestId ?? wb.common.emptyDash,
        ],
      }))
    : undefined

  return (
    <div className="space-y-5">
      <PolicyNotice tone="warn">{au.dualEventBanner}</PolicyNotice>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <label htmlFor={timeId} className="block text-xs font-medium text-ink-muted">
              {au.timeLabel}
            </label>
            <select
              id={timeId}
              value={timeRange}
              onChange={(e) => setTimeRange(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(au.timeOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={actorId} className="block text-xs font-medium text-ink-muted">
              {au.actorLabel}
            </label>
            <input
              id={actorId}
              type="text"
              value={actor}
              onChange={(e) => setActor(e.target.value)}
              placeholder={au.actorPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={eventTypeId} className="block text-xs font-medium text-ink-muted">
              {au.eventTypeLabel}
            </label>
            <select
              id={eventTypeId}
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(au.eventTypeOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={reqId} className="block text-xs font-medium text-ink-muted">
              {au.requestIdLabel}
            </label>
            <input
              id={reqId}
              type="search"
              value={requestId}
              onChange={(e) => setRequestId(e.target.value)}
              placeholder={au.requestIdPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-2">
            {isLive ? (
              // 导出在员工审计页完成（记录理由、生成脱敏 CSV）。
              <Link
                href="/staff-audit"
                data-ops-action="export-audit"
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {au.exportButton}
              </Link>
            ) : (
              <button
                type="button"
                data-ops-action="export-audit"
                aria-disabled="true"
                onClick={() => setExportNotice(au.exportEmptyNotice)}
                className="inline-flex min-h-11 cursor-not-allowed items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 text-sm font-medium text-ink-muted"
              >
                {au.exportButton}
              </button>
            )}
            <button
              type="button"
              data-ops-drawer-trigger="audit-export-scope"
              onClick={() => setScopeOpen(true)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {au.exportScopeButton}
            </button>
            {hasFilter ? (
              <button
                type="button"
                onClick={() => {
                  setTimeRange('24h')
                  setActor('')
                  setEventType('all')
                  setRequestId('')
                }}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 text-xs font-medium text-brand hover:text-brand-strong"
              >
                {wb.common.resetFilters}
              </button>
            ) : null}
          </div>
          <StatusBadge tone={isLive ? 'ok' : 'pending'}>{isLive ? liveBadge : wb.common.pendingBadge}</StatusBadge>
        </div>

        <p data-ops-audit-status="" role="status" aria-live="polite" className="mt-2.5 text-xs text-ink-muted">
          {exportNotice ||
            (isLive
              ? isEn
                ? `${filteredLogs.length} immutable audit_log rows loaded from app_platform.`
                : `已从 app_platform 真库加载 ${filteredLogs.length} 条不可篡改审计记录。`
              : au.exportEmptyNotice)}
        </p>
      </section>

      <ResponsiveTable
        caption={au.tableCaption}
        columns={[au.cols.time, au.cols.actor, au.cols.tenant, au.cols.eventType, au.cols.summary, au.cols.requestId]}
        emptyMessage={au.emptyRow}
        rows={liveRows}
      />

      <OpsDrawerDialog
        open={scopeOpen}
        onClose={() => setScopeOpen(false)}
        drawerId="audit-export-scope"
        title={au.drawer.title}
        subtitle={au.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <dl className="space-y-4 text-sm">
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <dt className="text-xs font-medium text-ink-muted">{au.drawer.fieldsLabel}</dt>
            <dd className="mt-1 text-ink">{au.drawer.fieldsValue}</dd>
          </div>
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <dt className="text-xs font-medium text-ink-muted">{au.drawer.scopeLabel}</dt>
            <dd className="mt-1 text-ink">{au.drawer.scopeValue}</dd>
          </div>
        </dl>
      </OpsDrawerDialog>
    </div>
  )
}
