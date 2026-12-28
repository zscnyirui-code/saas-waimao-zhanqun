'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildDeliveryResendEndpoint,
  buildInquiryDeliveriesEndpoint,
  buildSnapshotWithRecountedRecords,
  formatTemplateMessage,
  INQUIRIES_LIST_ENDPOINT,
  type InquirySummaryOption,
  type NormalizedDeliveryRecord,
  type NotificationRecoveryMessages,
  type ParsedInquiryDeliveriesSnapshot,
  parseDeliveriesSnapshotPayload,
  parseInquiriesListPayload,
  parseResendQueueResponse,
  type QueuedResendReceipt,
  type RecoveryActorRole,
  shouldRenderRecoveryPanel,
  toShortEntityRef,
  validateFallbackEmail,
} from './notification-recovery-model'

export interface InquiryNotificationRecoveryWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialInquiryId?: string | null
  readonly initialActorRole?: RecoveryActorRole
  readonly initialMailChannelConfigured?: boolean
  readonly initialInquiries?: readonly InquirySummaryOption[]
  readonly initialSnapshot?: ParsedInquiryDeliveriesSnapshot | null
}

type WorkbenchLoadState = 'loading' | 'ready' | 'empty_inquiries' | 'error'
type FieldErrorCode = 'EMPTY' | 'INVALID_FORMAT'

function getStatusPillClass(status: NormalizedDeliveryRecord['status']): string {
  switch (status) {
    case 'delivered':
    case 'sent':
      return 'border-success/30 bg-success-soft text-success'
    case 'queued':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'failed':
    case 'bounced':
    case 'complained':
      return 'border-danger/30 bg-danger-soft text-danger'
  }
}

function getChannelDisplay(channel: string, copy: NotificationRecoveryMessages): string {
  const normalized = channel.trim().toUpperCase()
  if (normalized === 'IN_APP' || normalized === 'INAPP') return copy.channels.inApp
  return copy.channels.email
}

export function InquiryNotificationRecoveryWorkbench({
  locale,
  initialInquiryId = null,
  initialActorRole = 'admin',
  initialMailChannelConfigured,
  initialInquiries = [],
  initialSnapshot = null,
}: InquiryNotificationRecoveryWorkbenchProps) {
  const copy: NotificationRecoveryMessages = locale === 'en' ? enMessages : zhMessages
  const baseDomId = useId()

  const [inquiries, setInquiries] = useState<readonly InquirySummaryOption[]>(initialInquiries)
  const [selectedInquiryId, setSelectedInquiryId] = useState<string | null>(initialSnapshot?.inquiryId ?? initialInquiryId)
  const [snapshot, setSnapshot] = useState<ParsedInquiryDeliveriesSnapshot | null>(initialSnapshot)
  const [loadState, setLoadState] = useState<WorkbenchLoadState>(initialSnapshot ? 'ready' : 'loading')
  const [isRefreshing, setIsRefreshing] = useState(false)

  const [channelUnconfigured, setChannelUnconfigured] = useState<boolean>(
    initialSnapshot ? !initialSnapshot.mailChannelConfigured : initialMailChannelConfigured === false,
  )
  const [permissionReadonly, setPermissionReadonly] = useState<boolean>(initialSnapshot ? !initialSnapshot.canResend : initialActorRole === 'viewer')
  // the data call was refused: nothing was read, so nothing can be called healthy
  const [refused, setRefused] = useState(false)

  const [fallbackDrafts, setFallbackDrafts] = useState<Readonly<Record<string, string>>>({})
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, FieldErrorCode | undefined>>>({})
  const [submittingKeys, setSubmittingKeys] = useState<Readonly<Record<string, boolean>>>({})
  const [refusal, setRefusal] = useState<string | null>(null)
  const [queuedReceipt, setQueuedReceipt] = useState<QueuedResendReceipt | null>(null)
  const [resendFailed, setResendFailed] = useState(false)

  // 同步响应外部传入的新快照引用（用于服务端切换与多态重渲染）
  const [trackedInitialSnapshot, setTrackedInitialSnapshot] = useState(initialSnapshot)
  if (initialSnapshot !== trackedInitialSnapshot) {
    setTrackedInitialSnapshot(initialSnapshot)
    setSnapshot(initialSnapshot)
    setSelectedInquiryId(initialSnapshot?.inquiryId ?? initialInquiryId)
    setLoadState(initialSnapshot ? 'ready' : 'loading')
    setChannelUnconfigured(initialSnapshot ? !initialSnapshot.mailChannelConfigured : initialMailChannelConfigured === false)
    setPermissionReadonly(initialSnapshot ? !initialSnapshot.canResend : initialActorRole === 'viewer')
    setQueuedReceipt(null)
    setResendFailed(false)
    setFieldErrors({})
    setFallbackDrafts({})
    setSubmittingKeys({})
  }

  // 防连点同步互斥锁
  const inFlightKeysRef = useRef<Set<string>>(new Set())

  const loadDeliveriesForInquiry = useCallback(
    async (targetInquiryId: string | null, signal?: AbortSignal) => {
      setIsRefreshing(true)
      setResendFailed(false)

      try {
        let activeId = targetInquiryId?.trim() || null
        if (!activeId) {
          const listRes = await fetch(INQUIRIES_LIST_ENDPOINT, {
            method: 'GET',
            headers: { accept: 'application/json' },
            signal,
          })
          if (signal?.aborted) return

          if (listRes.status === 403) {
            setRefused(true)
            setPermissionReadonly(true)
            setSnapshot(
              parseDeliveriesSnapshotPayload({ items: [] }, 'readonly-inquiry', {
                actorRole: 'viewer',
                forceMailChannelConfigured: initialMailChannelConfigured,
              }),
            )
            setLoadState('ready')
            return
          }
          if (listRes.status === 404 || listRes.status === 501 || listRes.status === 503) {
            setChannelUnconfigured(true)
            setSnapshot(
              parseDeliveriesSnapshotPayload({ items: [], mailChannelConfigured: false }, 'unconfigured-inquiry', {
                actorRole: initialActorRole,
                forceMailChannelConfigured: false,
              }),
            )
            setLoadState('ready')
            return
          }
          if (!listRes.ok) {
            setLoadState('error')
            return
          }

          const listJson = (await listRes.json().catch(() => null)) as unknown
          if (signal?.aborted) return
          const parsedInquiries = parseInquiriesListPayload(listJson)
          setInquiries(parsedInquiries)
          const first = parsedInquiries[0]
          if (!first) {
            setLoadState('empty_inquiries')
            return
          }
          activeId = first.rawId
          setSelectedInquiryId(activeId)
        }

        const delivRes = await fetch(buildInquiryDeliveriesEndpoint(activeId), {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal,
        })
        if (signal?.aborted) return

        if (delivRes.status === 403) {
          setRefused(true)
          setPermissionReadonly(true)
          const fallbackSnap = parseDeliveriesSnapshotPayload({ inquiryId: activeId, items: [], actorRole: 'viewer' }, activeId, {
            actorRole: 'viewer',
            forceMailChannelConfigured: initialMailChannelConfigured,
          })
          setSnapshot(fallbackSnap)
          setLoadState('ready')
          return
        }

        if (delivRes.status === 404 || delivRes.status === 501 || delivRes.status === 503) {
          setChannelUnconfigured(true)
          const fallbackSnap = parseDeliveriesSnapshotPayload({ inquiryId: activeId, items: [], mailChannelConfigured: false }, activeId, {
            actorRole: initialActorRole,
            forceMailChannelConfigured: false,
          })
          setSnapshot(fallbackSnap)
          setLoadState('ready')
          return
        }

        if (!delivRes.ok) {
          setLoadState('error')
          return
        }

        const delivJson = (await delivRes.json().catch(() => null)) as unknown
        if (signal?.aborted) return

        const parsed = parseDeliveriesSnapshotPayload(delivJson, activeId, {
          actorRole: initialActorRole,
          forceMailChannelConfigured: initialMailChannelConfigured,
        })
        setSnapshot(parsed)
        setChannelUnconfigured(!parsed.mailChannelConfigured)
        setPermissionReadonly(!parsed.canResend)
        setLoadState('ready')
      } catch {
        if (!signal?.aborted) {
          setLoadState('error')
        }
      } finally {
        if (!signal?.aborted) {
          setIsRefreshing(false)
        }
      }
    },
    [initialActorRole, initialMailChannelConfigured],
  )

  useEffect(() => {
    if (initialSnapshot) return
    const controller = new AbortController()
    void loadDeliveriesForInquiry(initialInquiryId, controller.signal)
    return () => controller.abort()
  }, [initialInquiryId, initialSnapshot, loadDeliveriesForInquiry])

  const controlsLocked = channelUnconfigured || permissionReadonly

  const executeResend = async (record: NormalizedDeliveryRecord, mode: 'original' | 'fallback') => {
    if (!snapshot || controlsLocked) return

    let requestedEmail = record.targetEmail
    if (mode === 'fallback') {
      const draft = fallbackDrafts[record.safeKey] ?? ''
      const check = validateFallbackEmail(draft)
      if (!check.ok) {
        setFieldErrors((prev) => ({ ...prev, [record.safeKey]: check.reason }))
        return
      }
      requestedEmail = check.email
      setFieldErrors((prev) => ({ ...prev, [record.safeKey]: undefined }))
    }

    if (inFlightKeysRef.current.has(record.safeKey)) {
      return
    }

    inFlightKeysRef.current.add(record.safeKey)
    setSubmittingKeys((prev) => ({ ...prev, [record.safeKey]: true }))
    setResendFailed(false)
    setRefusal(null)

    try {
      const endpoint = buildDeliveryResendEndpoint(snapshot.inquiryId, record.rawId)
      const payloadBody = mode === 'fallback' ? { mode: 'fallback', fallbackEmail: requestedEmail } : { mode: 'original' }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(payloadBody),
      })

      if (response.status === 501 || response.status === 503) {
        setChannelUnconfigured(true)
        setQueuedReceipt(null)
        return
      }

      if (response.status === 404 || response.status === 409) {
        const reason = ((await response.json().catch(() => null)) as { reason?: string } | null)?.reason ?? 'gone'
        setQueuedReceipt(null)
        setRefusal(reason in copy.banners.refused ? reason : 'gone')
        return
      }

      if (response.status === 403) {
        // not read-only: a sales member has this inquiry to claim before answering it
        const reason = ((await response.json().catch(() => null)) as { reason?: string } | null)?.reason
        if (reason === 'claim_first') {
          setQueuedReceipt(null)
          setRefusal(reason)
          return
        }
        setPermissionReadonly(true)
        setQueuedReceipt(null)
        return
      }

      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null
      const errObj = json && typeof json.error === 'object' && json.error !== null ? (json.error as Record<string, unknown>) : null
      const errCode = typeof errObj?.code === 'string' ? errObj.code : ''

      if (errCode === 'mail_channel_unconfigured' || errCode === 'not_implemented' || errCode === 'service_unavailable') {
        setChannelUnconfigured(true)
        setQueuedReceipt(null)
        return
      }

      if (!response.ok || (json && json.ok === false)) {
        setResendFailed(true)
        return
      }

      const parsedResult = parseResendQueueResponse(json, record, mode, requestedEmail)
      if (parsedResult.channelReportedUnconfigured) {
        setChannelUnconfigured(true)
        setQueuedReceipt(null)
        return
      }

      setSnapshot((prev) => {
        if (!prev) return prev
        const updatedList = prev.records.map((item) => (item.safeKey === record.safeKey ? parsedResult.updatedRecord : item))
        return buildSnapshotWithRecountedRecords({
          inquiryId: prev.inquiryId,
          inquiryShortRef: prev.inquiryShortRef,
          actorRole: prev.actorRole,
          canResend: prev.canResend,
          mailChannelConfigured: prev.mailChannelConfigured,
          records: updatedList,
        })
      })
      const outcome = (json?.delivery as { status?: string } | undefined)?.status
      setQueuedReceipt({ ...parsedResult.receipt, outcome: outcome === 'sent' || outcome === 'failed' ? outcome : 'queued' })
      setResendFailed(false)
      // the server has already tried to send: show the rows it holds now
      if (outcome === 'sent' || outcome === 'failed') await loadDeliveriesForInquiry(snapshot.inquiryId)
    } catch {
      setResendFailed(true)
    } finally {
      inFlightKeysRef.current.delete(record.safeKey)
      setSubmittingKeys((prev) => ({ ...prev, [record.safeKey]: false }))
    }
  }

  if (loadState === 'loading') {
    return (
      <section aria-busy="true" aria-label={copy.states.loadingTitle} className="min-w-0 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <SkeletonTable rows={4} columns={5} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
      </section>
    )
  }

  if (loadState === 'empty_inquiries') {
    return (
      <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
        <div role="status" className="flex items-start gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
            <Icon name="mail" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
            <h2 className="type-h2 text-ink">{copy.states.emptyInquiriesTitle}</h2>
            <p className="type-body text-ink-muted">{copy.states.emptyInquiriesDescription}</p>
          </div>
        </div>
      </section>
    )
  }

  if (loadState === 'error' || !snapshot) {
    return (
      <section className="min-w-0 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
        <div role="alert" className="space-y-4">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <h2 className="type-h2 text-ink">{copy.states.loadErrorTitle}</h2>
              <p className="type-body text-ink-muted">{copy.states.loadErrorDescription}</p>
            </div>
          </div>
          <div>
            <Button
              type="button"
              variant="default"
              data-recovery-action="reload"
              className="ui-press-primary min-h-11"
              disabled={isRefreshing}
              onClick={() => void loadDeliveriesForInquiry(selectedInquiryId)}
            >
              {isRefreshing ? copy.selector.reloading : copy.states.retryLoad}
            </Button>
          </div>
        </div>
      </section>
    )
  }

  const showRecoveryPanel = shouldRenderRecoveryPanel(snapshot)
  const failedRecords = snapshot.records.filter((r) => r.isRecoverableFailure)
  const selectedOptionKey = inquiries.find((opt) => opt.rawId === selectedInquiryId)?.safeKey ?? ''
  const activeInquiryDisplayRef = snapshot.inquiryShortRef || toShortEntityRef(snapshot.inquiryId, 'INQ')

  return (
    <div className="min-w-0 space-y-6">
      {/* 询盘范围栏与刷新按钮 */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
          <span className="type-caption font-medium text-ink-muted">{copy.selector.label}</span>
          {inquiries.length > 1 ? (
            <select
              aria-label={copy.selector.label}
              value={selectedOptionKey}
              onChange={(e) => {
                const chosen = inquiries.find((opt) => opt.safeKey === e.target.value)
                if (chosen) {
                  setSelectedInquiryId(chosen.rawId)
                  setQueuedReceipt(null)
                  setResendFailed(false)
                  setRefusal(null)
                  void loadDeliveriesForInquiry(chosen.rawId)
                }
              }}
              className="min-h-11 max-w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
            >
              {inquiries.map((opt) => (
                <option key={opt.safeKey} value={opt.safeKey}>
                  {opt.shortRef} · {opt.buyerDisplay}
                </option>
              ))}
            </select>
          ) : (
            <span className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm font-medium text-ink">
              {activeInquiryDisplayRef}
            </span>
          )}
        </div>

        <Button
          type="button"
          variant="outline"
          data-recovery-action="refresh"
          className="ui-press-outline min-h-11"
          disabled={isRefreshing}
          aria-busy={isRefreshing ? 'true' : undefined}
          onClick={() => void loadDeliveriesForInquiry(snapshot.inquiryId)}
        >
          {isRefreshing ? copy.selector.reloading : copy.selector.reload}
        </Button>
      </section>

      {/* 诚实只读降级横幅：外发邮件通道未配置/未接通 */}
      {channelUnconfigured ? (
        <section
          data-mail-channel-state="unconfigured"
          role="status"
          className="min-w-0 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)] sm:p-5"
        >
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-warn">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-warn">
                {copy.banners.unconfiguredBadge}
              </span>
              <h2 className="type-h3 text-ink">{copy.banners.unconfiguredTitle}</h2>
              <p className="type-body text-ink-muted">{copy.banners.unconfiguredDescription}</p>
            </div>
          </div>
        </section>
      ) : null}

      {/* 权限只读横幅：403 或只读角色 */}
      {permissionReadonly ? (
        <section
          data-permission-state="readonly"
          role="status"
          className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4 text-ink shadow-[var(--shadow-card)] sm:p-5"
        >
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-ink-muted">
              <Icon name="clock" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 type-caption font-medium text-ink-muted">
                {copy.banners.readonlyBadge}
              </span>
              <h2 className="type-h3 text-ink">{copy.banners.readonlyTitle}</h2>
              <p className="type-body text-ink-muted">{copy.banners.readonlyDescription}</p>
            </div>
          </div>
        </section>
      ) : null}

      {/* 诚实入队回执横幅 */}
      {queuedReceipt?.outcome === 'failed' ? (
        <section
          data-recovery-error="send-refused"
          role="alert"
          className="min-w-0 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-ink shadow-[var(--shadow-card)] sm:p-5"
        >
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.sendRefused}</p>
        </section>
      ) : null}

      {queuedReceipt && queuedReceipt.outcome !== 'failed' && !channelUnconfigured ? (
        <section
          data-recovery-receipt="queued"
          role="status"
          aria-live="polite"
          className="min-w-0 rounded-[var(--radius-card)] border border-success/30 bg-success-soft p-4 text-ink shadow-[var(--shadow-card)] sm:p-5"
        >
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-success">
              <Icon name="check" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <h2 className="type-h3 text-ink">{queuedReceipt.outcome === 'sent' ? copy.banners.sentReceiptTitle : copy.banners.queuedReceiptTitle}</h2>
              <p className="type-body text-ink">
                {formatTemplateMessage(
                  queuedReceipt.outcome === 'sent'
                    ? copy.banners.sentReceipt
                    : queuedReceipt.mode === 'fallback'
                      ? copy.banners.queuedReceiptFallback
                      : queuedReceipt.targetEmail
                        ? copy.banners.queuedReceiptOriginal
                        : copy.banners.queuedReceiptAlert,
                  {
                    deliveryRef: queuedReceipt.deliveryShortRef,
                    email: queuedReceipt.targetEmail,
                    queueRef: queuedReceipt.queueRef,
                  },
                )}
              </p>
            </div>
          </div>
        </section>
      ) : null}

      {refusal ? (
        <section
          data-recovery-error={refusal}
          role="alert"
          className="min-w-0 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)] sm:p-5"
        >
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.banners.refused[refusal as keyof typeof copy.banners.refused]}</p>
        </section>
      ) : null}

      {/* 重发 500 失败横幅 */}
      {resendFailed ? (
        <section
          data-recovery-error="resend-failed"
          role="alert"
          className="min-w-0 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-ink shadow-[var(--shadow-card)] sm:p-5"
        >
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-danger">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <h2 className="type-h3 text-danger">{copy.banners.resendFailedTitle}</h2>
              <p className="type-body text-ink">{copy.banners.resendFailedDescription}</p>
            </div>
          </div>
        </section>
      ) : null}

      {/* 投递指标概览 */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.kpi.total}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{snapshot.records.length}</p>
        </div>
        <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.kpi.delivered}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-success">{snapshot.deliveredCount}</p>
        </div>
        {snapshot.records.some((r) => r.status === 'sent') ? (
          <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.kpi.sent}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{snapshot.records.filter((r) => r.status === 'sent').length}</p>
          </div>
        ) : null}
        <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.kpi.queued}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-warn">{snapshot.queuedCount}</p>
        </div>
        <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.kpi.failed}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-danger">{snapshot.failedCount}</p>
        </div>
      </section>

      {/* 核心红线：failedCount === 0 时绝对不渲染恢复操作面板；仅在 failedCount > 0 时渲染 */}
      {showRecoveryPanel ? (
        <section
          data-recovery-panel="active"
          aria-labelledby={`${baseDomId}-recovery-heading`}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
        >
          <header className="space-y-1 border-b border-line pb-4">
            <h2 id={`${baseDomId}-recovery-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.recovery.panelTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.recovery.panelDescription}</p>
          </header>

          <div className="space-y-4">
            {failedRecords.map((record) => {
              const isSubmitting = Boolean(submittingKeys[record.safeKey])
              const draftValue = fallbackDrafts[record.safeKey] ?? ''
              const fieldError = fieldErrors[record.safeKey]
              const inputId = `${baseDomId}-fallback-${record.safeKey}`
              const hintId = `${baseDomId}-hint-${record.safeKey}`
              const errorId = `${baseDomId}-err-${record.safeKey}`

              return (
                <article
                  key={record.safeKey}
                  data-recovery-item={record.shortRef}
                  className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-ink-muted">{record.shortRef}</span>
                        <span
                          className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium ${getStatusPillClass(record.status)}`}
                        >
                          {record.resent ? copy.statuses.resent : record.superseded ? copy.statuses.superseded : copy.statuses[record.status]}
                        </span>
                      </div>
                      <p className="type-body-strong text-ink">
                        {copy.recovery.targetEmailLabel}: {record.targetEmail || copy.table.redactedRecipient}
                      </p>
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      data-recovery-action="resend-original"
                      data-delivery-ref={record.shortRef}
                      disabled={controlsLocked || isSubmitting}
                      aria-busy={isSubmitting ? 'true' : undefined}
                      onClick={() => void executeResend(record, 'original')}
                      className="ui-press-outline min-h-11 max-w-full whitespace-normal"
                    >
                      {isSubmitting ? copy.recovery.resending : copy.recovery.resendOriginal}
                    </Button>
                  </div>

                  <dl className="grid grid-cols-1 gap-3 border-t border-line pt-3 text-sm sm:grid-cols-3">
                    <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere] sm:col-span-1">
                      <dt className="type-caption text-ink-muted">{copy.recovery.failureReasonLabel}</dt>
                      <dd className="font-medium text-danger">{record.failureReason || copy.table.unknownFailureReason}</dd>
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <dt className="type-caption text-ink-muted">{copy.recovery.retryCountLabel}</dt>
                      <dd className="font-medium tabular-nums text-ink">{record.retryCount}</dd>
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <dt className="type-caption text-ink-muted">{copy.recovery.lastAttemptLabel}</dt>
                      <dd className="font-medium tabular-nums text-ink">
                        {record.lastAttemptAtIso ? <time dateTime={record.lastAttemptAtIso}>{record.lastAttemptAtDisplay}</time> : copy.table.noTimestamp}
                      </dd>
                    </div>
                  </dl>

                  <form
                    noValidate
                    onSubmit={(e) => {
                      e.preventDefault()
                      void executeResend(record, 'fallback')
                    }}
                    className="space-y-2 border-t border-line pt-3"
                  >
                    <label htmlFor={inputId} className="block type-caption font-medium text-ink">
                      {copy.recovery.fallbackInputLabel}
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <input
                          id={inputId}
                          type="email"
                          inputMode="email"
                          autoComplete="email"
                          data-recovery-input="fallback-email"
                          data-delivery-ref={record.shortRef}
                          value={draftValue}
                          placeholder={copy.recovery.fallbackPlaceholder}
                          disabled={controlsLocked || isSubmitting}
                          aria-invalid={fieldError ? 'true' : undefined}
                          aria-describedby={fieldError ? errorId : hintId}
                          onChange={(e) => {
                            const nextVal = e.target.value
                            setFallbackDrafts((prev) => ({ ...prev, [record.safeKey]: nextVal }))
                            if (fieldErrors[record.safeKey]) {
                              setFieldErrors((prev) => ({ ...prev, [record.safeKey]: undefined }))
                            }
                          }}
                          className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-brand focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                        />
                        {fieldError ? (
                          <p id={errorId} role="alert" data-recovery-field-error={fieldError} className="type-caption text-danger [overflow-wrap:anywhere]">
                            {fieldError === 'EMPTY' ? copy.recovery.validationEmpty : copy.recovery.validationInvalid}
                          </p>
                        ) : (
                          <p id={hintId} className="type-caption text-ink-subtle [overflow-wrap:anywhere]">
                            {copy.recovery.fallbackHint}
                          </p>
                        )}
                      </div>

                      <Button
                        type="submit"
                        variant="default"
                        data-recovery-action="resend-fallback"
                        data-delivery-ref={record.shortRef}
                        disabled={controlsLocked || isSubmitting}
                        aria-busy={isSubmitting ? 'true' : undefined}
                        className="ui-press-primary min-h-11 max-w-full whitespace-normal sm:shrink-0"
                      >
                        {isSubmitting ? copy.recovery.resending : copy.recovery.resendFallback}
                      </Button>
                    </div>
                  </form>
                </article>
              )
            })}
          </div>
        </section>
      ) : refused ? null : (
        <section
          data-recovery-healthy="true"
          role="status"
          className="min-w-0 rounded-[var(--radius-card)] border border-success/30 bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-success-soft text-success">
              <Icon name="check" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-success/30 bg-success-soft px-2.5 py-0.5 type-caption font-medium text-success">
                {copy.healthy.badge}
              </span>
              <h2 className="type-h2 text-ink">{copy.healthy.title}</h2>
              <p className="type-body text-ink-muted">{copy.healthy.description}</p>
            </div>
          </div>
        </section>
      )}

      {/* 全量通知投递明细：1440 桌面表格 + 390 移动卡片 */}
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6">
        <h2 className="type-h2 text-ink">{copy.table.sectionTitle}</h2>

        {snapshot.records.length === 0 ? (
          <p className="type-body text-ink-muted">{copy.table.emptyRecords}</p>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-0 border-collapse text-left text-sm">
                <caption className="sr-only">{copy.table.caption}</caption>
                <thead>
                  <tr className="border-b border-line bg-surface-muted text-xs font-semibold text-ink-muted">
                    <th scope="col" className="px-3 py-3">
                      {copy.table.colRef}
                    </th>
                    <th scope="col" className="px-3 py-3">
                      {copy.table.colTarget}
                    </th>
                    <th scope="col" className="px-3 py-3">
                      {copy.table.colChannel}
                    </th>
                    <th scope="col" className="px-3 py-3">
                      {copy.table.colStatus}
                    </th>
                    <th scope="col" className="px-3 py-3">
                      {copy.table.colReason}
                    </th>
                    <th scope="col" className="px-3 py-3">
                      {copy.table.colRetries}
                    </th>
                    <th scope="col" className="px-3 py-3">
                      {copy.table.colLastAttempt}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {snapshot.records.map((record) => (
                    <tr key={record.safeKey} className="align-top text-ink">
                      <td className="px-3 py-3 font-mono text-xs font-medium text-ink-muted">{record.shortRef}</td>
                      <td className="px-3 py-3 font-medium [overflow-wrap:anywhere]">{record.targetEmail || copy.table.redactedRecipient}</td>
                      <td className="px-3 py-3 text-ink-muted">{getChannelDisplay(record.channel, copy)}</td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium ${getStatusPillClass(record.status)}`}
                        >
                          {record.resent ? copy.statuses.resent : record.superseded ? copy.statuses.superseded : copy.statuses[record.status]}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-ink-muted [overflow-wrap:anywhere]">
                        {record.failureReason ?? (record.isRecoverableFailure ? copy.table.unknownFailureReason : copy.table.noFailureReason)}
                      </td>
                      <td className="px-3 py-3 tabular-nums text-ink">{record.retryCount}</td>
                      <td className="px-3 py-3 tabular-nums text-ink-muted">
                        {record.lastAttemptAtIso ? <time dateTime={record.lastAttemptAtIso}>{record.lastAttemptAtDisplay}</time> : copy.table.noTimestamp}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-3 md:hidden">
              {snapshot.records.map((record) => (
                <article
                  key={record.safeKey}
                  data-delivery-mobile-card={record.shortRef}
                  className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 [overflow-wrap:anywhere]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-ink-muted">{record.shortRef}</span>
                    <span
                      className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium ${getStatusPillClass(record.status)}`}
                    >
                      {record.resent ? copy.statuses.resent : record.superseded ? copy.statuses.superseded : copy.statuses[record.status]}
                    </span>
                  </div>
                  <p className="type-body-strong text-ink">{record.targetEmail || copy.table.redactedRecipient}</p>
                  <p className="type-caption text-ink-muted">
                    {getChannelDisplay(record.channel, copy)} · {copy.table.colRetries}: <span className="tabular-nums">{record.retryCount}</span>
                  </p>
                  <p className="type-caption text-ink-muted">
                    {copy.table.colReason}:{' '}
                    {record.failureReason ?? (record.isRecoverableFailure ? copy.table.unknownFailureReason : copy.table.noFailureReason)}
                  </p>
                  <p className="type-caption tabular-nums text-ink-subtle">
                    {copy.table.colLastAttempt}:{' '}
                    {record.lastAttemptAtIso ? <time dateTime={record.lastAttemptAtIso}>{record.lastAttemptAtDisplay}</time> : copy.table.noTimestamp}
                  </p>
                </article>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  )
}
