'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import {
  fetchOpsQueuePageClientRequest,
  type OpsAbuseReportRecord,
  OpsClientApiError,
  type OpsLiveReadState,
  type OpsOverviewLiveMetrics,
  type OpsOverviewQueueRow,
  type OpsQueuePagePayload,
} from '../workbench/ops-live-client'
import { type BadgeTone, ResponsiveTable, StatusBadge } from '../workbench/primitives'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import {
  claimOpsTicket,
  computeFiveQueueCounts,
  computeMalaysiaSlaStatus,
  createOpsTicketRecord,
  formatMalaysiaDateTime,
  type MalaysiaSlaSnapshot,
  type MalaysiaSlaState,
  MIN_DISPOSITION_REASON_LENGTH,
  markOpsTicketWaitingMerchant,
  OPS_FIVE_QUEUE_KEYS,
  type OpsEmailChannelMode,
  type OpsFiveQueueKey,
  type OpsTicketLifecycleStatus,
  type OpsTicketRecord,
  type OpsTicketStore,
  reopenOpsTicket,
  replyOpsTicket,
  resolveOpsTicket,
  retryOpsTicketEmail,
  transferOpsTicket,
} from './queues-tickets-model'

type QueuesCopy = typeof zhCopy

const SLA_STATE_TONE: Record<MalaysiaSlaState, BadgeTone> = {
  normal: 'ok',
  expiring_soon: 'warn',
  overdue: 'danger',
}

const LIFECYCLE_STATUS_TONE: Record<OpsTicketLifecycleStatus, BadgeTone> = {
  unassigned: 'neutral',
  in_progress: 'info',
  replied: 'ok',
  waiting_merchant: 'warn',
  resolved: 'ok',
}

type DispositionMode = 'reply' | 'transfer' | 'waiting_merchant' | 'resolve'

const DISPOSITION_MODES: readonly DispositionMode[] = ['reply', 'transfer', 'waiting_merchant', 'resolve']
const DEFAULT_FIVE_QUEUE_PAGE_SIZE = 20

const CJK_RE = /[\u4e00-\u9fff]/

function sanitizeTextForLocale(text: string | null | undefined, isEn: boolean, fallback: string): string {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (trimmed === '') return fallback
  if (isEn && CJK_RE.test(trimmed)) return fallback
  return trimmed
}

function formatSlaSummaryText(sla: MalaysiaSlaSnapshot, copy: QueuesCopy): string {
  if (sla.state === 'expiring_soon') {
    return copy.sla.expiringSoonMinutes.replace('{minutes}', String(sla.remainingBusinessMinutes))
  }
  if (sla.state === 'normal') {
    const mins = sla.remainingBusinessMinutes
    if (mins >= 60) {
      const hours = Math.floor(mins / 60)
      const rem = mins % 60
      return copy.sla.remainingHoursMinutes.replace('{hours}', String(hours)).replace('{minutes}', String(rem))
    }
    return copy.sla.remainingMinutesOnly.replace('{minutes}', String(mins))
  }
  const over = sla.overdueBusinessMinutes
  if (over <= 0) {
    return copy.sla.overdueBoundary
  }
  if (over >= 60) {
    const hours = Math.floor(over / 60)
    const rem = over % 60
    return copy.sla.overdueHoursMinutes.replace('{hours}', String(hours)).replace('{minutes}', String(rem))
  }
  return copy.sla.overdueMinutesOnly.replace('{minutes}', String(over))
}

export interface FiveQueuesPanelProps {
  readonly locale: string
  readonly isLiveConnected?: boolean
  readonly items?: readonly OpsTicketRecord[]
  readonly liveReports?: readonly OpsAbuseReportRecord[]
  readonly liveOverviewMetrics?: OpsOverviewLiveMetrics
  readonly defaultQueue?: OpsFiveQueueKey
  readonly pageSize?: number
  readonly nowMs?: number
  readonly queuePageFetcher?: typeof fetch
}

const FIVE_QUEUE_TO_OVERVIEW_ID = {
  kyb_verification: 'kyb',
  abuse_risk: 'trust-safety',
  merchant_support: 'billing-dispute',
  chargeback_dispute: 'high-risk-payout',
  privacy_compliance: 'compliance-dsar',
} as const

function mapOverviewRowsToTickets(qKey: OpsFiveQueueKey, rows: readonly OpsOverviewQueueRow[], isEn: boolean): readonly OpsTicketRecord[] {
  return rows.map((row) =>
    createOpsTicketRecord({
      ticketId: row.ticketLabel,
      tenantId: 'tenant-lookup',
      queue: qKey,
      subject: row.awaitingSecond ? `${row.subjectLabel} · ${isEn ? 'Waiting for a second staff member' : '等待第二人复核'}` : row.subjectLabel,
      createdAt: row.oldestIso,
      status: row.ownerLabel ? 'in_progress' : 'unassigned',
      assigneeStaffId: row.ownerLabel,
      assigneeDisplayName: row.ownerLabel,
    }),
  )
}

export function FiveQueuesPanel({
  locale,
  isLiveConnected = false,
  items,
  liveReports,
  liveOverviewMetrics,
  defaultQueue = 'kyb_verification',
  pageSize = DEFAULT_FIVE_QUEUE_PAGE_SIZE,
  nowMs,
  queuePageFetcher,
}: FiveQueuesPanelProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const fq = copy.fiveQueues
  const queryFailedBadge = isEn ? 'Query failed' : '查询失败'
  const initialPagination = liveOverviewMetrics?.queuePagination
  const [activeQueue, setActiveQueue] = useState<OpsFiveQueueKey>(() => initialPagination?.panelQueue ?? defaultQueue)
  const [livePages, setLivePages] = useState<Partial<Record<OpsFiveQueueKey, OpsQueuePagePayload>>>(() =>
    initialPagination ? { [initialPagination.panelQueue]: initialPagination } : {},
  )
  const [localPages, setLocalPages] = useState<Partial<Record<OpsFiveQueueKey, number>>>({})
  const [pagingQueue, setPagingQueue] = useState<OpsFiveQueueKey | null>(null)
  const [paginationError, setPaginationError] = useState<string>('')

  useEffect(() => {
    if (initialPagination) {
      setActiveQueue(initialPagination.panelQueue)
      setLivePages((prev) => ({ ...prev, [initialPagination.panelQueue]: initialPagination }))
    }
  }, [initialPagination])

  const hasExplicitItems = items !== undefined
  const openReports = (liveReports ?? []).filter((report) => report.status === 'NEW' || report.status === 'IN_REVIEW')

  const derivedLiveTickets: readonly OpsTicketRecord[] =
    !hasExplicitItems && isLiveConnected
      ? liveOverviewMetrics
        ? OPS_FIVE_QUEUE_KEYS.flatMap((qKey) => {
            const ovId = FIVE_QUEUE_TO_OVERVIEW_ID[qKey]
            const readState = liveOverviewMetrics.queueReadStates?.[ovId] ?? 'verified'
            if (readState !== 'verified') return []
            const paged = livePages[qKey]
            const sourceRows = paged ? paged.items : liveOverviewMetrics.queueRows[ovId]
            return mapOverviewRowsToTickets(qKey, sourceRows, isEn)
          })
        : openReports.map((report) =>
            createOpsTicketRecord({
              ticketId: report.id,
              tenantId: report.tenantId ?? 'tenant-unlinked',
              queue: 'abuse_risk',
              subject: `${report.category} · ${report.targetUrl}`,
              createdAt: report.receivedAt,
              status: report.status === 'IN_REVIEW' ? 'in_progress' : 'unassigned',
              assigneeStaffId: report.assigneeId,
              assigneeDisplayName: report.assigneeId,
            }),
          )
      : []

  // 队列里显示的是短单号；支持工单与审核条目用真实链接打开对应页面
  const liveHrefs = new Map<string, string | undefined>([
    ...Object.values(liveOverviewMetrics?.queueRows ?? {}).flatMap((rows) => rows.map((row) => [row.ticketLabel, row.href] as const)),
    ...Object.values(livePages).flatMap((p) => (p ? p.items.map((row) => [row.ticketLabel, row.href] as const) : [])),
  ])

  const effectiveItems = hasExplicitItems ? items : derivedLiveTickets
  const effectiveConnected = hasExplicitItems || isLiveConnected
  const connectedQueues = hasExplicitItems
    ? undefined
    : isLiveConnected && liveOverviewMetrics
      ? new Set<OpsFiveQueueKey>(
          OPS_FIVE_QUEUE_KEYS.filter((qKey) => (liveOverviewMetrics.queueReadStates?.[FIVE_QUEUE_TO_OVERVIEW_ID[qKey]] ?? 'verified') === 'verified'),
        )
      : isLiveConnected && liveReports !== undefined
        ? new Set<OpsFiveQueueKey>(['abuse_risk'])
        : new Set<OpsFiveQueueKey>()

  const baseQueueCounts = computeFiveQueueCounts({
    connected: effectiveConnected,
    items: effectiveItems,
    connectedQueues,
  })

  const resolveFiveQueueReadState = (qKey: OpsFiveQueueKey): OpsLiveReadState | 'pending' => {
    if (hasExplicitItems) return 'verified'
    if (!isLiveConnected) return 'pending'
    if (liveOverviewMetrics) return liveOverviewMetrics.queueReadStates?.[FIVE_QUEUE_TO_OVERVIEW_ID[qKey]] ?? 'verified'
    return connectedQueues?.has(qKey) ? 'verified' : 'pending'
  }

  const queueCounts =
    !hasExplicitItems && isLiveConnected && liveOverviewMetrics
      ? (Object.fromEntries(
          OPS_FIVE_QUEUE_KEYS.map((qKey) => {
            const ovId = FIVE_QUEUE_TO_OVERVIEW_ID[qKey]
            const readState = resolveFiveQueueReadState(qKey)
            if (readState === 'verified') {
              const paged = livePages[qKey]
              const uncapped = paged ? paged.totalCount : liveOverviewMetrics.queueCounts[ovId]
              return [qKey, { connected: true, count: uncapped, badgeText: String(uncapped) }]
            }
            return [qKey, { connected: false, count: null, badgeText: '—' }]
          }),
        ) as typeof baseQueueCounts)
      : baseQueueCounts

  const effectiveNowMs = nowMs ?? Date.now()
  const activeTabCopy = fq.tabs[activeQueue]
  const activeQueueCountInfo = queueCounts[activeQueue]
  const activeQueueReadState = resolveFiveQueueReadState(activeQueue)
  const allActiveItems = effectiveItems.filter((item) => item.queue === activeQueue && item.status !== 'resolved')

  const isLiveOverviewMode = !hasExplicitItems && isLiveConnected && Boolean(liveOverviewMetrics)
  const activeLivePage = livePages[activeQueue]
  const safePageSize = Math.max(1, Math.trunc(pageSize))
  const effectivePageSize = isLiveOverviewMode ? (activeLivePage?.pageSize ?? safePageSize) : safePageSize
  const activeTotalCount = activeQueueCountInfo.count ?? 0
  const rawLocalPage = localPages[activeQueue] ?? 1
  const totalPages = isLiveOverviewMode
    ? (activeLivePage?.totalPages ?? Math.max(1, Math.ceil(activeTotalCount / effectivePageSize)))
    : Math.max(1, Math.ceil(allActiveItems.length / effectivePageSize))
  const currentPage = isLiveOverviewMode ? (activeLivePage?.page ?? 1) : Math.min(rawLocalPage, totalPages)

  const visibleActiveItems = isLiveOverviewMode ? allActiveItems : allActiveItems.slice((currentPage - 1) * effectivePageSize, currentPage * effectivePageSize)

  const hasPrevious = isLiveOverviewMode ? (activeLivePage ? activeLivePage.hasPrevious : currentPage > 1) : currentPage > 1
  const hasMore = isLiveOverviewMode ? (activeLivePage ? activeLivePage.hasMore : activeTotalCount > visibleActiveItems.length) : currentPage < totalPages
  const showFiveQueuePagination = activeQueueCountInfo.connected && (activeTotalCount > effectivePageSize || currentPage > 1)
  const rangeStart = activeTotalCount === 0 || visibleActiveItems.length === 0 ? 0 : (currentPage - 1) * effectivePageSize + 1
  const rangeEnd = visibleActiveItems.length === 0 ? 0 : rangeStart + visibleActiveItems.length - 1

  const handleFiveQueuePageChange = async (targetQueue: OpsFiveQueueKey, targetPage: number) => {
    if (targetPage < 1) return
    if (!isLiveOverviewMode) {
      setLocalPages((prev) => ({ ...prev, [targetQueue]: targetPage }))
      return
    }
    if (pagingQueue !== null) return
    setPagingQueue(targetQueue)
    setPaginationError('')
    try {
      const payload = await fetchOpsQueuePageClientRequest(
        {
          queue: targetQueue,
          page: targetPage,
          pageSize: effectivePageSize,
        },
        queuePageFetcher,
      )
      setLivePages((prev) => ({ ...prev, [targetQueue]: payload }))
    } catch (error) {
      const code = error instanceof OpsClientApiError ? error.code : 'request_failed'
      setPaginationError(isEn ? `Failed to load queue page (${code}).` : `队列分页加载失败（${code}）。`)
    } finally {
      setPagingQueue(null)
    }
  }

  const tableRows = activeQueueCountInfo.connected
    ? visibleActiveItems.map((item) => {
        const sla = computeMalaysiaSlaStatus({
          dueAt: item.slaDueAt,
          nowMs: effectiveNowMs,
        })
        const ownerText = sanitizeTextForLocale(item.assigneeDisplayName, isEn, fq.unassignedOwner)
        return {
          id: item.ticketId,
          cells: [
            <a
              key={`link-${item.ticketId}`}
              href={liveHrefs.get(item.ticketId) ?? `/tickets/${encodeURIComponent(item.ticketId)}?tenantId=${encodeURIComponent(item.tenantId)}`}
              className="ui-interactive inline-flex min-h-11 items-center font-medium text-brand underline-offset-2 hover:underline [overflow-wrap:anywhere]"
            >
              {item.ticketId}
            </a>,
            <span key={`subj-${item.ticketId}`} className="block [overflow-wrap:anywhere]">
              {/* a company under verification is named as registered, in either interface language */}
              {item.queue === 'kyb_verification' ? item.subject : sanitizeTextForLocale(item.subject, isEn, item.ticketId)}
            </span>,
            <span key={`created-${item.ticketId}`} className="whitespace-nowrap text-xs text-ink-muted">
              {formatMalaysiaDateTime(item.createdAt)}
            </span>,
            <div key={`sla-${item.ticketId}`} className="space-y-1">
              <span data-queue-item-sla-state={sla.state} className="inline-flex">
                <StatusBadge tone={SLA_STATE_TONE[sla.state]}>{formatSlaSummaryText(sla, copy)}</StatusBadge>
              </span>
              <p className="text-xs text-ink-muted">
                {copy.sla.dueAtPrefix} {sla.dueAtKlFormatted}
              </p>
            </div>,
            <span key={`owner-${item.ticketId}`} className="text-xs font-medium text-ink">
              {ownerText}
            </span>,
          ],
        }
      })
    : undefined

  return (
    <section
      data-five-queues-panel=""
      aria-labelledby="ops-five-queues-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0">
        <h3 id="ops-five-queues-heading" className="text-base font-semibold text-ink">
          {fq.sectionTitle}
        </h3>
        <p className="mt-1 text-sm text-ink-muted">{fq.sectionSubtitle}</p>
      </div>

      <fieldset className="grid grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2 lg:grid-cols-5">
        <legend className="sr-only">{fq.sectionTitle}</legend>
        {OPS_FIVE_QUEUE_KEYS.map((queueKey) => {
          const tabCopy = fq.tabs[queueKey]
          const countEntry = queueCounts[queueKey]
          const selected = activeQueue === queueKey
          return (
            <button
              key={queueKey}
              type="button"
              data-five-queue-tab={queueKey}
              aria-pressed={selected}
              onClick={() => {
                setPaginationError('')
                setActiveQueue(queueKey)
              }}
              className={`ui-interactive flex min-h-11 min-w-0 flex-col items-start gap-2 rounded-[var(--radius-card)] border p-3.5 text-left shadow-[var(--shadow-card)] ${
                selected ? 'border-brand bg-brand-soft/60 text-ink' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-semibold text-ink">{tabCopy.label}</span>
                <StatusBadge tone={countEntry.connected ? 'ok' : resolveFiveQueueReadState(queueKey) === 'query_failed' ? 'danger' : 'pending'}>
                  {countEntry.connected
                    ? fq.liveSourceBadge
                    : resolveFiveQueueReadState(queueKey) === 'query_failed'
                      ? queryFailedBadge
                      : fq.pendingSourceBadge}
                </StatusBadge>
              </div>
              <span data-five-queue-count={queueKey} className="type-metric text-ink">
                {countEntry.badgeText}
              </span>
              <span className="text-xs text-ink-muted">{tabCopy.targetHint}</span>
            </button>
          )
        })}
      </fieldset>

      <div data-five-queue-active={activeQueue} className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-semibold text-ink">{activeTabCopy.label}</h4>
              <StatusBadge tone="info">{activeTabCopy.targetHint}</StatusBadge>
            </div>
            <p className="mt-1 text-sm text-ink-muted">{activeTabCopy.policy}</p>
          </div>
          {activeTabCopy.href.startsWith('/') ? (
            <a
              href={activeTabCopy.href}
              className="ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {fq.openTicketAction}
            </a>
          ) : null}
        </div>

        <ResponsiveTable
          caption={`${fq.sectionTitle} · ${activeTabCopy.label}`}
          columns={[fq.cols.ticketId, fq.cols.subject, fq.cols.createdAt, fq.cols.sla, fq.cols.assignee]}
          emptyMessage={
            activeQueueCountInfo.connected
              ? fq.emptyConnected
              : activeQueueReadState === 'query_failed'
                ? isEn
                  ? 'Live database query failed; queue count cannot be verified.'
                  : '实时数据库查询失败，暂无法核验当前队列工单。'
                : fq.emptyDisconnected
          }
          rows={tableRows}
        />

        {showFiveQueuePagination ? (
          <div
            data-five-queue-pagination={activeQueue}
            data-five-queue-page={String(currentPage)}
            data-five-queue-total={String(activeTotalCount)}
            className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3"
          >
            <p className="text-xs text-ink-muted">
              {isEn
                ? `Showing ${rangeStart}-${rangeEnd} of ${activeTotalCount} · Page ${currentPage} of ${totalPages}`
                : `显示第 ${rangeStart}-${rangeEnd} 条 / 共 ${activeTotalCount} 条 · 第 ${currentPage} / ${totalPages} 页`}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-five-queue-page-action="prev"
                disabled={!hasPrevious || pagingQueue === activeQueue}
                onClick={() => {
                  void handleFiveQueuePageChange(activeQueue, currentPage - 1)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isEn ? 'Previous page' : '上一页'}
              </button>
              <button
                type="button"
                data-five-queue-page-action="next"
                disabled={!hasMore || pagingQueue === activeQueue}
                onClick={() => {
                  void handleFiveQueuePageChange(activeQueue, currentPage + 1)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isEn ? 'Next page' : '下一页'}
              </button>
            </div>
          </div>
        ) : null}

        {paginationError ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
            {paginationError}
          </p>
        ) : null}
      </div>
    </section>
  )
}

export interface TicketDispositionPanelProps {
  readonly locale: string
  readonly ticketId: string
  readonly tenantId?: string
  readonly initialTicket?: OpsTicketRecord
  readonly ticketStore?: OpsTicketStore
  readonly currentStaffId?: string
  readonly currentStaffDisplayName?: string
  readonly emailChannelMode?: OpsEmailChannelMode
  readonly nowMs?: number
}

export function TicketDispositionPanel({
  locale,
  ticketId,
  tenantId = 'tenant-lookup',
  initialTicket,
  ticketStore,
  currentStaffId = 'e1000000-0000-4000-8000-000000000099',
  currentStaffDisplayName,
  emailChannelMode = 'unconfigured',
  nowMs,
}: TicketDispositionPanelProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const dp = copy.disposition

  const hasProvidedClock = Boolean(ticketStore || initialTicket)
  const resolvedStaffName = sanitizeTextForLocale(currentStaffDisplayName, isEn, dp.defaultCurrentStaff)

  const [ticket, setTicket] = useState<OpsTicketRecord>(() => {
    if (ticketStore) return ticketStore.getSnapshot()
    if (initialTicket) return initialTicket
    return createOpsTicketRecord({
      ticketId,
      tenantId,
      queue: 'merchant_support',
      subject: ticketId,
      createdAt: '2026-12-15T09:00:00+08:00',
    })
  })

  // 记录坐席打开页面时读取到的乐观锁版本号，用于并发领取冲突核验
  const [readVersion, setReadVersion] = useState<number>(() => {
    if (ticketStore) return ticketStore.getSnapshot().version
    if (initialTicket) return initialTicket.version
    return 1
  })

  useEffect(() => {
    if (ticketStore) {
      const snap = ticketStore.getSnapshot()
      setTicket(snap)
      setReadVersion(snap.version)
    } else if (initialTicket) {
      setTicket(initialTicket)
      setReadVersion(initialTicket.version)
    }
  }, [ticketStore, initialTicket])

  const [mode, setMode] = useState<DispositionMode>('reply')
  const [claimConflictHolder, setClaimConflictHolder] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState('')
  const [immutableAlertVisible, setImmutableAlertVisible] = useState(false)

  // 回复表单状态
  const [replyText, setReplyText] = useState('')
  const [replyTextError, setReplyTextError] = useState(false)

  // 转交表单状态
  const [transferTarget, setTransferTarget] = useState('')
  const [transferTargetError, setTransferTargetError] = useState(false)
  const [transferReason, setTransferReason] = useState('')
  const [transferReasonError, setTransferReasonError] = useState(false)

  // 等待商户补充说明
  const [waitingNote, setWaitingNote] = useState('')

  // 结案摘要表单状态
  const [resolutionText, setResolutionText] = useState('')
  const [resolutionError, setResolutionError] = useState(false)

  const replyFieldId = useId()
  const replyErrorId = useId()
  const transferTargetId = useId()
  const transferTargetErrorId = useId()
  const transferReasonId = useId()
  const transferReasonErrorId = useId()
  const waitingNoteId = useId()
  const resolutionFieldId = useId()
  const resolutionErrorId = useId()

  const replyTextareaRef = useRef<HTMLTextAreaElement>(null)
  const transferTargetRef = useRef<HTMLInputElement>(null)
  const transferReasonRef = useRef<HTMLTextAreaElement>(null)
  const resolutionTextareaRef = useRef<HTMLTextAreaElement>(null)

  const effectiveNowMs = nowMs ?? Date.now()
  const slaSnapshot = hasProvidedClock
    ? computeMalaysiaSlaStatus({
        dueAt: ticket.slaDueAt,
        nowMs: effectiveNowMs,
      })
    : null

  const isClosed = ticket.status === 'resolved'
  const isEmailDegraded =
    ticket.inAppNotificationWritten && (ticket.emailNotificationState === 'degraded_unconfigured' || ticket.emailNotificationState === 'degraded_send_failed')

  const handleClaimClick = () => {
    setStatusNotice('')
    setImmutableAlertVisible(false)

    const result = ticketStore
      ? ticketStore.claim({
          staffId: currentStaffId,
          staffDisplayName: resolvedStaffName,
          expectedVersion: readVersion,
          nowMs: effectiveNowMs,
        })
      : claimOpsTicket(ticket, {
          staffId: currentStaffId,
          staffDisplayName: resolvedStaffName,
          expectedVersion: readVersion,
          nowMs: effectiveNowMs,
        })

    if (!result.ok) {
      setTicket(result.currentTicket)
      setReadVersion(result.currentTicket.version)
      if (result.errorCode === 'already_claimed_conflict') {
        const holder = sanitizeTextForLocale(result.holderDisplayName ?? result.currentTicket.assigneeDisplayName, isEn, dp.defaultHolderFallback)
        setClaimConflictHolder(holder)
        return
      }
      if (result.errorCode === 'ticket_closed_immutable') {
        setImmutableAlertVisible(true)
      }
      return
    }

    setClaimConflictHolder(null)
    setTicket(result.ticket)
    setReadVersion(result.ticket.version)
    setStatusNotice(dp.claimSuccessNotice)
  }

  const handleReplySubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setStatusNotice('')
    if (isClosed) {
      setImmutableAlertVisible(true)
      return
    }
    if (replyText.trim() === '') {
      setReplyTextError(true)
      replyTextareaRef.current?.focus()
      return
    }
    setReplyTextError(false)

    const result = ticketStore
      ? ticketStore.reply({
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          replyBody: replyText,
          emailChannelMode,
          nowMs: effectiveNowMs,
        })
      : replyOpsTicket(ticket, {
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          replyBody: replyText,
          emailChannelMode,
          nowMs: effectiveNowMs,
        })

    if (!result.ok) {
      setTicket(result.currentTicket)
      if (result.errorCode === 'ticket_closed_immutable') setImmutableAlertVisible(true)
      return
    }

    setTicket(result.ticket)
    setReadVersion(result.ticket.version)
    setReplyText('')
    setStatusNotice(dp.replyForm.successNotice)
  }

  const handleTransferSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setStatusNotice('')
    if (isClosed) {
      setImmutableAlertVisible(true)
      return
    }
    const targetTrimmed = transferTarget.trim()
    const reasonTrimmed = transferReason.trim()
    const badTarget = targetTrimmed === ''
    const badReason = reasonTrimmed.length < MIN_DISPOSITION_REASON_LENGTH

    setTransferTargetError(badTarget)
    setTransferReasonError(badReason)

    if (badTarget) {
      transferTargetRef.current?.focus()
      return
    }
    if (badReason) {
      transferReasonRef.current?.focus()
      return
    }

    const result = ticketStore
      ? ticketStore.transfer({
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          targetStaffId: targetTrimmed,
          targetDisplayName: targetTrimmed,
          reason: reasonTrimmed,
          nowMs: effectiveNowMs,
        })
      : transferOpsTicket(ticket, {
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          targetStaffId: targetTrimmed,
          targetDisplayName: targetTrimmed,
          reason: reasonTrimmed,
          nowMs: effectiveNowMs,
        })

    if (!result.ok) {
      setTicket(result.currentTicket)
      if (result.errorCode === 'ticket_closed_immutable') setImmutableAlertVisible(true)
      return
    }

    setTicket(result.ticket)
    setReadVersion(result.ticket.version)
    setTransferTarget('')
    setTransferReason('')
    setStatusNotice(dp.transferForm.successTemplate.replace('{target}', targetTrimmed))
  }

  const handleWaitingSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setStatusNotice('')
    if (isClosed) {
      setImmutableAlertVisible(true)
      return
    }

    const result = ticketStore
      ? ticketStore.markWaitingMerchant({
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          note: waitingNote,
          nowMs: effectiveNowMs,
        })
      : markOpsTicketWaitingMerchant(ticket, {
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          note: waitingNote,
          nowMs: effectiveNowMs,
        })

    if (!result.ok) {
      setTicket(result.currentTicket)
      if (result.errorCode === 'ticket_closed_immutable') setImmutableAlertVisible(true)
      return
    }

    setTicket(result.ticket)
    setReadVersion(result.ticket.version)
    setWaitingNote('')
    setStatusNotice(dp.waitingForm.successNotice)
  }

  const handleResolveSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setStatusNotice('')
    if (isClosed) {
      setImmutableAlertVisible(true)
      return
    }

    if (resolutionText.trim().length < MIN_DISPOSITION_REASON_LENGTH) {
      setResolutionError(true)
      resolutionTextareaRef.current?.focus()
      return
    }
    setResolutionError(false)

    const result = ticketStore
      ? ticketStore.resolve({
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          resolutionSummary: resolutionText,
          emailChannelMode,
          nowMs: effectiveNowMs,
        })
      : resolveOpsTicket(ticket, {
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          resolutionSummary: resolutionText,
          emailChannelMode,
          nowMs: effectiveNowMs,
        })

    if (!result.ok) {
      setTicket(result.currentTicket)
      if (result.errorCode === 'resolution_required') {
        setResolutionError(true)
        resolutionTextareaRef.current?.focus()
      } else if (result.errorCode === 'ticket_closed_immutable') {
        setImmutableAlertVisible(true)
      }
      return
    }

    setTicket(result.ticket)
    setReadVersion(result.ticket.version)
    setResolutionText('')
    setStatusNotice(dp.resolveForm.successNotice)
  }

  const handleReopenAttempt = () => {
    setStatusNotice('')
    const result = ticketStore
      ? ticketStore.reopen({ actorStaffId: currentStaffId, nowMs: effectiveNowMs })
      : reopenOpsTicket(ticket, { actorStaffId: currentStaffId, nowMs: effectiveNowMs })

    if (!result.ok && result.errorCode === 'ticket_closed_immutable') {
      setTicket(result.currentTicket)
      setImmutableAlertVisible(true)
    }
  }

  const handleRetryEmailOnly = () => {
    setStatusNotice('')
    const result = ticketStore
      ? ticketStore.retryEmail({
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          emailChannelMode,
          nowMs: effectiveNowMs,
        })
      : retryOpsTicketEmail(ticket, {
          actorStaffId: currentStaffId,
          actorDisplayName: resolvedStaffName,
          emailChannelMode,
          nowMs: effectiveNowMs,
        })

    if (!result.ok) return
    setTicket(result.ticket)
    if (result.ticket.emailNotificationState === 'sent') {
      setStatusNotice(dp.emailDegraded.retrySuccessNotice)
    } else {
      setStatusNotice(dp.emailDegraded.retryStillDegradedNotice.replace('{count}', String(result.ticket.emailRetryCount)))
    }
  }

  const assigneeDisplay = sanitizeTextForLocale(ticket.assigneeDisplayName, isEn, dp.unassignedValue)

  return (
    <section
      data-ticket-disposition-panel={ticketId}
      data-ticket-lifecycle-status={ticket.status}
      data-ticket-version={String(ticket.version)}
      aria-labelledby="ops-ticket-disposition-heading"
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="ops-ticket-disposition-heading" className="text-base font-semibold text-ink">
            {dp.panelTitle}
          </h2>
          <p className="mt-1 text-sm text-ink-muted">{dp.panelSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={LIFECYCLE_STATUS_TONE[ticket.status]}>{dp.lifecycleStatuses[ticket.status]}</StatusBadge>
          {slaSnapshot ? (
            <span data-ticket-sla-state={slaSnapshot.state} className="inline-flex">
              <StatusBadge tone={SLA_STATE_TONE[slaSnapshot.state]}>{formatSlaSummaryText(slaSnapshot, copy)}</StatusBadge>
            </span>
          ) : (
            <StatusBadge tone="pending">{copy.sla.pendingSla}</StatusBadge>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4 sm:grid-cols-3">
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-ink-muted">{dp.assigneeLabel}</p>
          <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{assigneeDisplay}</p>
        </div>

        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-ink-muted">{dp.versionLabel}</p>
          <p className="text-sm font-medium text-ink">v{ticket.version}</p>
        </div>

        <div className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
          {ticket.assigneeStaffId === currentStaffId ? (
            <StatusBadge tone="ok">{dp.claimedBySelfBadge}</StatusBadge>
          ) : (
            <button
              type="button"
              data-ticket-disposition-action="claim"
              aria-disabled={isClosed ? 'true' : undefined}
              onClick={handleClaimClick}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {dp.claimButton}
            </button>
          )}
        </div>
      </div>

      <p className="text-xs text-ink-muted">
        {copy.sla.scheduleHint}
        {slaSnapshot ? ` · ${copy.sla.dueAtPrefix} ${slaSnapshot.dueAtKlFormatted}` : ''}
      </p>

      {claimConflictHolder ? (
        <div
          role="alert"
          data-ticket-claim-conflict=""
          className="rounded-[var(--radius-card)] border border-warn/25 bg-warn-soft px-4 py-3 text-sm font-medium text-ink"
        >
          {dp.claimConflictTemplate.replace('{holder}', claimConflictHolder)}
        </div>
      ) : null}

      {isEmailDegraded ? (
        <div
          role="alert"
          data-ticket-email-degraded={ticket.emailNotificationState}
          className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft px-4 py-3.5 text-ink"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-danger">{dp.emailDegraded.title}</p>
              <p className="mt-1 text-sm leading-6 text-ink">
                {ticket.emailNotificationState === 'degraded_unconfigured' ? dp.emailDegraded.unconfiguredBody : dp.emailDegraded.failedBody}
              </p>
            </div>
            <button
              type="button"
              data-ticket-disposition-action="retry-email-only"
              onClick={handleRetryEmailOnly}
              className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-4 text-sm font-medium text-danger hover:bg-surface-hover"
            >
              {dp.emailDegraded.retryOnlyButton}
            </button>
          </div>
        </div>
      ) : null}

      {statusNotice ? (
        <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3.5 py-2.5 text-xs font-medium text-info">
          {statusNotice}
        </p>
      ) : null}

      {isClosed ? (
        <div data-ticket-closed-banner="" className="space-y-3 rounded-[var(--radius-card)] border border-ok/25 bg-ok-soft p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink">{dp.closedBanner.title}</p>
              <p className="mt-1 text-sm text-ink-muted">{dp.closedBanner.body}</p>
            </div>
            <button
              type="button"
              data-ticket-disposition-action="reopen"
              aria-disabled="true"
              onClick={handleReopenAttempt}
              className="ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 text-xs font-medium text-ink-muted"
            >
              {dp.closedBanner.reopenDisabledButton}
            </button>
          </div>
          {ticket.resolutionSummary ? (
            <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
              <p className="text-xs font-medium text-ink-muted">{dp.closedBanner.summaryLabel}</p>
              <p className="mt-1 text-sm text-ink [overflow-wrap:anywhere]">
                {sanitizeTextForLocale(ticket.resolutionSummary, isEn, dp.resolveForm.successNotice)}
              </p>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-4">
          <fieldset className="grid grid-cols-1 gap-2.5 border-0 p-0 sm:grid-cols-2 lg:grid-cols-4">
            <legend className="sr-only">{dp.modesLegend}</legend>
            {DISPOSITION_MODES.map((item) => {
              const active = mode === item
              return (
                <button
                  key={item}
                  type="button"
                  data-disposition-mode={item}
                  aria-pressed={active}
                  onClick={() => setMode(item)}
                  className={`ui-interactive flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3.5 py-2 text-sm font-medium ${
                    active ? 'border-brand bg-brand-soft/60 text-ink' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                  }`}
                >
                  {dp.modes[item]}
                </button>
              )
            })}
          </fieldset>

          {mode === 'reply' ? (
            <form onSubmit={handleReplySubmit} className="space-y-3" noValidate>
              <div>
                <label htmlFor={replyFieldId} className="block text-xs font-medium text-ink-muted">
                  {dp.replyForm.label}
                </label>
                <textarea
                  ref={replyTextareaRef}
                  id={replyFieldId}
                  name="dispositionReplyBody"
                  rows={3}
                  required
                  aria-invalid={replyTextError ? 'true' : 'false'}
                  aria-describedby={replyTextError ? replyErrorId : undefined}
                  value={replyText}
                  onChange={(e) => {
                    setReplyText(e.target.value)
                    if (replyTextError && e.target.value.trim() !== '') setReplyTextError(false)
                  }}
                  placeholder={dp.replyForm.placeholder}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5 text-sm text-ink placeholder:text-ink-subtle"
                />
                {replyTextError ? (
                  <p id={replyErrorId} role="alert" className="mt-1 text-xs text-danger">
                    {dp.replyForm.errorRequired}
                  </p>
                ) : null}
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  data-ticket-disposition-action="submit-reply"
                  className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {dp.replyForm.submitButton}
                </button>
              </div>
            </form>
          ) : null}

          {mode === 'transfer' ? (
            <form onSubmit={handleTransferSubmit} className="space-y-3" noValidate>
              <div>
                <label htmlFor={transferTargetId} className="block text-xs font-medium text-ink-muted">
                  {dp.transferForm.targetLabel}
                </label>
                <input
                  ref={transferTargetRef}
                  id={transferTargetId}
                  name="transferTargetStaff"
                  type="text"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={transferTargetError ? 'true' : 'false'}
                  aria-describedby={transferTargetError ? transferTargetErrorId : undefined}
                  value={transferTarget}
                  onChange={(e) => {
                    setTransferTarget(e.target.value)
                    if (transferTargetError && e.target.value.trim() !== '') setTransferTargetError(false)
                  }}
                  placeholder={dp.transferForm.targetPlaceholder}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5 text-sm text-ink placeholder:text-ink-subtle"
                />
                {transferTargetError ? (
                  <p id={transferTargetErrorId} role="alert" className="mt-1 text-xs text-danger">
                    {dp.transferForm.targetError}
                  </p>
                ) : null}
              </div>

              <div>
                <label htmlFor={transferReasonId} className="block text-xs font-medium text-ink-muted">
                  {dp.transferForm.reasonLabel}
                </label>
                <textarea
                  ref={transferReasonRef}
                  id={transferReasonId}
                  name="transferReason"
                  rows={3}
                  required
                  aria-invalid={transferReasonError ? 'true' : 'false'}
                  aria-describedby={transferReasonError ? transferReasonErrorId : undefined}
                  value={transferReason}
                  onChange={(e) => {
                    setTransferReason(e.target.value)
                    if (transferReasonError && e.target.value.trim().length >= MIN_DISPOSITION_REASON_LENGTH) {
                      setTransferReasonError(false)
                    }
                  }}
                  placeholder={dp.transferForm.reasonPlaceholder}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5 text-sm text-ink placeholder:text-ink-subtle"
                />
                {transferReasonError ? (
                  <p id={transferReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                    {dp.transferForm.reasonError}
                  </p>
                ) : null}
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  data-ticket-disposition-action="submit-transfer"
                  className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {dp.transferForm.submitButton}
                </button>
              </div>
            </form>
          ) : null}

          {mode === 'waiting_merchant' ? (
            <form onSubmit={handleWaitingSubmit} className="space-y-3" noValidate>
              <div>
                <label htmlFor={waitingNoteId} className="block text-xs font-medium text-ink-muted">
                  {dp.waitingForm.noteLabel}
                </label>
                <textarea
                  id={waitingNoteId}
                  name="waitingMerchantNote"
                  rows={3}
                  value={waitingNote}
                  onChange={(e) => setWaitingNote(e.target.value)}
                  placeholder={dp.waitingForm.notePlaceholder}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5 text-sm text-ink placeholder:text-ink-subtle"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  data-ticket-disposition-action="submit-waiting-merchant"
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {dp.waitingForm.submitButton}
                </button>
              </div>
            </form>
          ) : null}

          {mode === 'resolve' ? (
            <form onSubmit={handleResolveSubmit} className="space-y-3" noValidate>
              <div>
                <label htmlFor={resolutionFieldId} className="block text-xs font-medium text-ink-muted">
                  {dp.resolveForm.summaryLabel}
                </label>
                <textarea
                  ref={resolutionTextareaRef}
                  id={resolutionFieldId}
                  name="resolutionSummary"
                  rows={3}
                  required
                  aria-invalid={resolutionError ? 'true' : 'false'}
                  aria-describedby={resolutionError ? resolutionErrorId : undefined}
                  value={resolutionText}
                  onChange={(e) => {
                    setResolutionText(e.target.value)
                    if (resolutionError && e.target.value.trim().length >= MIN_DISPOSITION_REASON_LENGTH) {
                      setResolutionError(false)
                    }
                  }}
                  placeholder={dp.resolveForm.summaryPlaceholder}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5 text-sm text-ink placeholder:text-ink-subtle"
                />
                {resolutionError ? (
                  <p id={resolutionErrorId} role="alert" className="mt-1 text-xs text-danger">
                    {dp.resolveForm.summaryError}
                  </p>
                ) : null}
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  data-ticket-disposition-action="submit-resolve"
                  className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {dp.resolveForm.submitButton}
                </button>
              </div>
            </form>
          ) : null}
        </div>
      )}

      {immutableAlertVisible ? (
        <div
          role="alert"
          data-ticket-immutable-alert=""
          className="rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
        >
          {dp.closedBanner.immutableErrorAlert}
        </div>
      ) : null}
    </section>
  )
}
