'use client'

import { currencyExponent, TENANT_GOVERNANCE_ROLES } from '@platform/core'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import directoryEn from '@/app/tenant-directory/messages.en.json'
import directoryZh from '@/app/tenant-directory/messages.zh-CN.json'
import { containsRawUuid, toShortEntityRef } from '@/app/tenant-directory/tenant-directory-model'
import { JitAccessPanel } from '../jit-access/jit-access-panel'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'
import { ReviewGate } from '../review-gate/review-gate'
import { formatKualaLumpurDateTime, fromOpsStaffActionRecord, type ReviewGateRecord } from '../review-gate/review-gate-model'
import { type JitReadOnlyState, parseJitState } from './detail-state'
import { emergencySwitchNotice, restoredStillFrozenNotice } from './emergency-switch-notice'
import { formatMicrosAmount } from './money'
import {
  createClientIdempotencyKey,
  OpsClientApiError,
  type OpsLiveTenantDetailData,
  type OpsTenantDetailSnapshot,
  submitOpsGovernanceClientRequest,
} from './ops-live-client'
import { type BadgeTone, KpiCard, OpsModalDialog, PolicyNotice, ResponsiveTable, StatusBadge } from './primitives'

export { type JitReadOnlyState, parseJitState }

const JIT_WINDOW_SECONDS = 30 * 60

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds)
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

const JIT_BADGE_TONE: Record<JitReadOnlyState, BadgeTone> = {
  unrequested: 'neutral',
  pending_approval: 'warn',
  authorized: 'ok',
}

/** The ops API sends hundredths for every currency; the currency decides how many decimals are shown */
function storedBalance({
  currency,
  balanceMinor,
  balanceMicros,
}: {
  readonly currency: string
  readonly balanceMinor: string
  readonly balanceMicros?: string
}): string {
  if (balanceMicros) return `${currency} ${formatMicrosAmount(balanceMicros)}`
  const decimals = currencyExponent(currency)
  return `${currency} ${(Number(balanceMinor) / 100).toFixed(decimals)}`
}

export function TenantDetailWorkbench({
  tenantId,
  locale,
  initialJitState = 'unrequested',
  liveDetail,
  wallet,
}: {
  tenantId: string
  locale: string
  initialJitState?: JitReadOnlyState
  liveDetail?: OpsLiveTenantDetailData
  /** Stored wallet balance of the live tenant; absent when the tenant has no wallet yet */
  wallet?: { readonly currency: string; readonly balanceMinor: string; readonly balanceMicros?: string }
}) {
  const wb = locale === 'en' ? en.workbench : zhCN.workbench
  const td = wb.tenantDetail
  const isEn = locale === 'en'
  // 状态代码按租户目录的同一套词条显示；不认识的代码原样显示
  const directory = isEn ? directoryEn : directoryZh
  const accountStatus = (code: string) => (directory.accountStatuses as Record<string, string>)[code] ?? code
  const siteStatus = (code: string) => (directory.siteStatuses as Record<string, string>)[code] ?? code
  // The audit log and the takedown actions name the code, so the main badge shows the word and the code
  const siteStatusWithCode = (code: string) => (siteStatus(code) === code ? code : `${siteStatus(code)} (${code})`)
  const isLive = Boolean(liveDetail?.connected && liveDetail.detail)
  const liveBadge = isEn ? 'Live DB' : '真库已连接'

  const [detail, setDetail] = useState<OpsTenantDetailSnapshot | undefined>(liveDetail?.detail)

  const [jitState, setJitState] = useState<JitReadOnlyState>(initialJitState)
  const [remainingSeconds, setRemainingSeconds] = useState(JIT_WINDOW_SECONDS)
  const [jitNotice, setJitNotice] = useState('')

  const [jitModalOpen, setJitModalOpen] = useState(false)
  const [jitScope, setJitScope] = useState('kyb-summary')
  const [jitReason, setJitReason] = useState('')
  const [jitReasonError, setJitReasonError] = useState(false)

  const [revokeModalOpen, setRevokeModalOpen] = useState(false)
  const [revokeNotice, setRevokeNotice] = useState('')

  const [freezeModalOpen, setFreezeModalOpen] = useState(false)
  const [freezeMode, setFreezeMode] = useState<'freeze' | 'unfreeze'>('freeze')
  const [freezeReason, setFreezeReason] = useState('')
  const [freezeReasonError, setFreezeReasonError] = useState(false)
  const [freezeNotice, setFreezeNotice] = useState('')
  const [freezeSubmitting, setFreezeSubmitting] = useState(false)

  const [emergencyModalOpen, setEmergencyModalOpen] = useState(false)
  const [emergencyReason, setEmergencyReason] = useState('')
  const [emergencyReasonError, setEmergencyReasonError] = useState(false)
  const [emergencyNotice, setEmergencyNotice] = useState('')
  const [emergencySubmitting, setEmergencySubmitting] = useState(false)

  const [ledgerModalOpen, setLedgerModalOpen] = useState(false)
  const [ledgerType, setLedgerType] = useState<'credit' | 'reversal'>('credit')
  const [ledgerCurrency, setLedgerCurrency] = useState<'USD' | 'MYR'>('USD')
  const [ledgerAmount, setLedgerAmount] = useState('')
  const [ledgerAmountError, setLedgerAmountError] = useState(false)
  const [ledgerReason, setLedgerReason] = useState('')
  const [ledgerReasonError, setLedgerReasonError] = useState(false)
  const [ledgerNotice, setLedgerNotice] = useState('')

  useEffect(() => {
    setDetail(liveDetail?.detail)
  }, [liveDetail?.detail])

  const jitScopeId = useId()
  const jitReasonId = useId()
  const jitReasonErrorId = useId()
  const freezeModeId = useId()
  const freezeReasonId = useId()
  const freezeReasonErrorId = useId()
  const emergencyReasonId = useId()
  const emergencyReasonErrorId = useId()
  const ledgerTypeId = useId()
  const ledgerCurrencyId = useId()
  const ledgerAmountId = useId()
  const ledgerAmountErrorId = useId()
  const ledgerReasonId = useId()
  const ledgerReasonErrorId = useId()

  const jitReasonRef = useRef<HTMLTextAreaElement>(null)
  const freezeReasonRef = useRef<HTMLTextAreaElement>(null)
  const emergencyReasonRef = useRef<HTMLTextAreaElement>(null)
  const ledgerAmountRef = useRef<HTMLInputElement>(null)
  const ledgerReasonRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setJitState(initialJitState)
    if (initialJitState === 'authorized') {
      setRemainingSeconds(JIT_WINDOW_SECONDS)
    }
  }, [initialJitState])

  useEffect(() => {
    if (jitState !== 'authorized') return
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => (prev > 0 ? prev - 1 : 0))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [jitState])

  const refreshLiveDetail = async () => {
    const res = await fetch(`/api/ops/tenants/${encodeURIComponent(tenantId)}`)
    if (!res.ok) return
    const json = (await res.json().catch(() => ({}))) as { detail?: OpsTenantDetailSnapshot }
    if (json.detail) {
      setDetail(json.detail)
    }
  }

  const handleJitSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (jitReason.trim() === '') {
      setJitReasonError(true)
      jitReasonRef.current?.focus()
      return
    }
    setJitReasonError(false)
    setJitState('pending_approval')
    setJitNotice(td.jit.pendingSubmitNotice)
    setJitModalOpen(false)
  }

  const handleRevokeSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setRevokeNotice(td.jit.revokePendingNotice)
  }

  // Only roles the server accepts are offered the governance controls; without a database there is no role to check
  const staffRole = liveDetail?.staff?.staffRole
  const canGovern = !staffRole || TENANT_GOVERNANCE_ROLES.includes(staffRole)

  // A frozen tenant can only be unfrozen and the reverse. A site freeze with no enforcement record has no other way out.
  const unrecordedFreeze = Boolean(isLive && detail?.tenant.unrecordedSiteFreeze && detail.tenant.status !== 'SUSPENDED')
  const activeFreezeMode = isLive
    ? detail?.tenant.status === 'SUSPENDED' || (unrecordedFreeze && freezeMode === 'unfreeze')
      ? 'unfreeze'
      : 'freeze'
    : freezeMode

  const handleFreezeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = freezeReason.trim()
    if (trimmed === '' || (isLive && trimmed.length < 4)) {
      setFreezeReasonError(true)
      setFreezeNotice('')
      freezeReasonRef.current?.focus()
      return
    }
    setFreezeReasonError(false)

    if (!isLive) {
      setFreezeNotice(td.actions.freezeModal.pendingNotice)
      return
    }

    setFreezeSubmitting(true)
    setFreezeNotice('')
    try {
      const result = await submitOpsGovernanceClientRequest(tenantId, {
        operation: activeFreezeMode === 'unfreeze' ? 'UNFREEZE' : 'REQUEST_FREEZE',
        freezeKind: 'TENANT_FREEZE',
        reason: trimmed,
        idempotencyKey: createClientIdempotencyKey('ops-frz'),
      })
      await refreshLiveDetail()
      setFreezeNotice(
        result.staffAction.status === 'PENDING_REVIEW'
          ? isEn
            ? 'Freeze request submitted; awaiting independent second-person approval.'
            : '租户冻结申请已写入治理队列，等待第二位独立平台员工复核批准。'
          : isEn
            ? `Tenant status updated to ${result.tenant.status}.`
            : `租户状态已更新为 ${result.tenant.status}。`,
      )
      setFreezeModalOpen(false)
    } catch (error) {
      const code = error instanceof OpsClientApiError ? error.code : 'request_failed'
      setFreezeNotice(isEn ? `Governance action failed (${code}).` : `治理操作执行失败（${code}）。`)
    } finally {
      setFreezeSubmitting(false)
    }
  }

  const handleReviewGateSubmitLive = async (record: ReviewGateRecord): Promise<ReviewGateRecord | undefined> => {
    if (!isLive) return undefined
    if (record.reviewMode !== 'SECOND_PERSON') return undefined
    if (record.actionType !== 'TENANT_FREEZE' && record.actionType !== 'SITE_FREEZE') return undefined

    const result = await submitOpsGovernanceClientRequest(tenantId, {
      operation: 'REQUEST_FREEZE',
      freezeKind: record.actionType,
      reason: record.requestReason,
      idempotencyKey: createClientIdempotencyKey('ops-rg-frz'),
    })
    await refreshLiveDetail()
    return {
      ...fromOpsStaffActionRecord(result.staffAction, tenantId),
      initiatorDisplayName: record.initiatorDisplayName,
    }
  }

  const handleReviewGateApproveLive = async (
    record: ReviewGateRecord,
    input: { readonly totpCode: string; readonly reason: string },
  ): Promise<ReviewGateRecord | undefined> => {
    if (!isLive) return undefined
    const isPersistedFreeze =
      detail?.pendingActions.some((act) => act.id === record.id && act.status === 'PENDING_REVIEW') &&
      (record.actionType === 'TENANT_FREEZE' || record.actionType === 'SITE_FREEZE')
    if (!isPersistedFreeze) return undefined

    const result = await submitOpsGovernanceClientRequest(tenantId, {
      operation: 'APPROVE_FREEZE',
      staffActionId: record.id,
      reason: input.reason,
    })
    await refreshLiveDetail()
    setJitNotice(isEn ? 'Second-person review completed and freeze took effect.' : '双人复核已通过，租户冻结与审计落库已生效。')
    return {
      ...fromOpsStaffActionRecord(result.staffAction, tenantId),
      reviewerDisplayName: record.reviewerDisplayName,
    }
  }

  const handleEmergencySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!detail) return
    const trimmed = emergencyReason.trim()
    if (trimmed.length < 4) {
      setEmergencyReasonError(true)
      setEmergencyNotice('')
      emergencyReasonRef.current?.focus()
      return
    }
    setEmergencyReasonError(false)
    setEmergencySubmitting(true)
    setEmergencyNotice('')
    try {
      const nextOp = detail.tenant.siteStatus === 'OFFLINE' ? 'EMERGENCY_RESTORE' : 'EMERGENCY_OFFLINE'
      const result = await submitOpsGovernanceClientRequest(tenantId, {
        operation: nextOp,
        reason: trimmed,
        idempotencyKey: createClientIdempotencyKey('ops-detail-emg'),
      })
      setJitNotice(nextOp === 'EMERGENCY_RESTORE' && result.tenant.siteStatus === 'FROZEN' ? restoredStillFrozenNotice(isEn) : '')
      await refreshLiveDetail()
      setEmergencyModalOpen(false)
    } catch (error) {
      const code = error instanceof OpsClientApiError ? error.code : 'request_failed'
      setEmergencyNotice(isEn ? `Emergency switch failed (${code}).` : `应急下线开关操作失败（${code}）。`)
    } finally {
      setEmergencySubmitting(false)
    }
  }

  const handleLedgerSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsed = Number(ledgerAmount)
    const invalidAmount = ledgerAmount.trim() === '' || !Number.isFinite(parsed) || parsed <= 0
    const invalidReason = ledgerReason.trim() === ''
    setLedgerAmountError(invalidAmount)
    setLedgerReasonError(invalidReason)
    if (invalidAmount || invalidReason) {
      setLedgerNotice('')
      if (invalidAmount) ledgerAmountRef.current?.focus()
      else ledgerReasonRef.current?.focus()
      return
    }
    setLedgerNotice(td.actions.ledgerModal.pendingNotice)
  }

  // Only freezes wait for approval here; a takedown has already run when it is recorded
  const safeGateTenantId = containsRawUuid(tenantId) ? toShortEntityRef(tenantId.toLowerCase(), 'TNT') : tenantId
  const liveGateRecords =
    isLive && detail
      ? detail.pendingActions
          .filter((item) => item.actionType === 'TENANT_FREEZE' || item.actionType === 'SITE_FREEZE')
          .map((item) => fromOpsStaffActionRecord(item, safeGateTenantId))
      : undefined

  const currentStaffId = liveDetail?.staff?.staffId ?? 'staff-local-operator'
  const currentStaffDisplayName = liveDetail?.staff?.displayName ?? liveDetail?.staff?.email ?? undefined

  const safeTenantDisplayId = containsRawUuid(tenantId) ? toShortEntityRef(tenantId.toLowerCase(), 'TNT') : tenantId
  const maskActorRef = (raw: string | null | undefined, fallback: string) => {
    const val = raw?.trim() || fallback
    return containsRawUuid(val) ? toShortEntityRef(val.toLowerCase(), 'STF') : val
  }

  const activityRows =
    isLive && detail
      ? detail.recentAuditLogs.map((log) => ({
          id: containsRawUuid(log.id) ? toShortEntityRef(log.id.toLowerCase(), 'AUD') : log.id,
          cells: [formatKualaLumpurDateTime(log.createdAt), log.action, maskActorRef(log.staffId ?? log.actorId, log.actorType), log.accessReason ?? 'OK'],
        }))
      : undefined

  return (
    <div data-ops-tenant-detail={safeTenantDisplayId} className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label={td.backToTenants} className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <a
            href="/tenants"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 font-medium text-ink hover:bg-surface-hover"
          >
            ← {td.backToTenants}
          </a>
          <span aria-hidden="true">/</span>
          <span className="[overflow-wrap:anywhere] font-medium text-ink">
            {td.tenantIdLabel}: {safeTenantDisplayId}
          </span>
        </nav>
        <StatusBadge tone={isLive ? 'ok' : 'pending'}>{isLive ? liveBadge : wb.common.pendingBadge}</StatusBadge>
      </div>

      <PolicyNotice tone="info">{td.privacyBanner}</PolicyNotice>

      <section aria-labelledby="ops-tenant-360-overview">
        <h2 id="ops-tenant-360-overview" className="text-base font-semibold text-ink">
          {td.overviewTitle}
        </h2>
        <div className={`mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 ${isLive ? 'xl:grid-cols-4' : 'xl:grid-cols-5'}`}>
          <KpiCard
            label={td.cards.identity.title}
            value={isLive && detail ? detail.tenant.legalName : wb.common.emptyDash}
            badge={isLive && detail ? accountStatus(detail.tenant.status) : wb.common.pendingBadge}
            hint={
              isLive && detail
                ? [detail.tenant.slug, detail.tenant.primaryDomain, detail.tenant.country, detail.tenant.industryPack].filter(Boolean).join(' · ')
                : td.cards.identity.hint
            }
          />
          <KpiCard
            label={td.cards.trustTier.title}
            value={isLive && detail ? detail.tenant.trustLevel : wb.common.emptyDash}
            badge={isLive && detail ? siteStatusWithCode(detail.tenant.siteStatus) : wb.common.pendingBadge}
            hint={
              isLive && detail && detail.edgeRoutes.length > 0
                ? detail.edgeRoutes.map((route) => `${route.hostname} (${siteStatus(route.siteStatus)})`).join(', ')
                : isLive && detail?.tenant.primaryDomain
                  ? `${detail.tenant.primaryDomain} (${siteStatus(detail.tenant.siteStatus)})`
                  : isLive
                    ? td.live.noRoutesHint
                    : td.cards.trustTier.hint
            }
          />
          <KpiCard
            label={td.cards.wallet.title}
            value={isLive && detail ? (wallet ? storedBalance(wallet) : td.live.noWallet) : wb.common.emptyDash}
            badge={isLive && detail ? liveBadge : wb.common.pendingBadge}
            hint={isLive ? td.live.walletHint : td.cards.wallet.hint}
          />
          {isLive ? null : (
            <KpiCard label={td.cards.modelEligibility.title} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={td.cards.modelEligibility.hint} />
          )}
          <KpiCard
            label={td.cards.riskFlags.title}
            value={isLive && detail ? String(detail.tenant.openAbuseReportCount) : wb.common.emptyDash}
            badge={isLive && detail ? siteStatus(detail.tenant.siteStatus) : wb.common.pendingBadge}
            hint={isLive ? td.live.riskHint : td.cards.riskFlags.hint}
          />
        </div>
      </section>

      <section
        aria-labelledby="ops-tenant-compliance-panel"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0">
          <h2 id="ops-tenant-compliance-panel" className="text-base font-semibold text-ink">
            {isLive ? td.live.complianceTitle : td.complianceTitle}
          </h2>
          <p className="mt-1 text-sm text-ink-muted">{isLive ? td.live.complianceSubtitle : td.complianceSubtitle}</p>
        </div>

        <div data-jit-state={isLive ? undefined : jitState} className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
          <div className={isLive ? 'hidden' : 'flex flex-wrap items-center justify-between gap-2'}>
            <h3 className="text-sm font-semibold text-ink">{td.jit.title}</h3>
            <StatusBadge tone={JIT_BADGE_TONE[jitState]}>{td.jit.states[jitState]}</StatusBadge>
          </div>

          <p className={isLive ? 'hidden' : 'text-sm text-ink-muted'}>
            {jitState === 'unrequested' ? td.jit.unrequestedDesc : null}
            {jitState === 'pending_approval' ? td.jit.pendingDesc : null}
            {jitState === 'authorized' ? td.jit.authorizedDesc : null}
          </p>

          {jitState === 'authorized' ? (
            <div className="space-y-2 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">{td.jit.countdownLabel}</span>
                <span data-jit-countdown="" className="type-metric text-ok">
                  {formatCountdown(remainingSeconds)}
                </span>
              </div>
              <p className="text-xs text-ink-muted">{td.jit.exportDisabledNote}</p>
            </div>
          ) : null}

          {jitNotice ? (
            <p data-jit-status-notice="" role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {jitNotice}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {isLive ? null : jitState === 'authorized' ? (
              <button
                type="button"
                data-ops-action="jit-revoke"
                onClick={() => {
                  setRevokeNotice('')
                  setRevokeModalOpen(true)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-3.5 text-sm font-medium text-danger hover:bg-danger-soft"
              >
                {td.jit.revokeButton}
              </button>
            ) : (
              <button
                type="button"
                data-ops-action="jit-request"
                onClick={() => {
                  setJitReasonError(false)
                  setJitModalOpen(true)
                }}
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3.5 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {td.jit.requestButton}
              </button>
            )}

            {canGovern ? (
              <button
                type="button"
                data-ops-action="freeze-toggle"
                onClick={() => {
                  setFreezeMode('freeze')
                  setFreezeReasonError(false)
                  setFreezeNotice('')
                  setFreezeModalOpen(true)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {td.actions.freezeButton}
              </button>
            ) : null}

            {canGovern && unrecordedFreeze ? (
              <button
                type="button"
                data-ops-action="unfreeze-site"
                onClick={() => {
                  setFreezeMode('unfreeze')
                  setFreezeReasonError(false)
                  setFreezeNotice('')
                  setFreezeModalOpen(true)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {isEn ? 'Unfreeze site' : '解除站点冻结'}
              </button>
            ) : null}

            {isLive && detail?.tenant.siteStatus === 'FROZEN' && !detail.tenant.unrecordedSiteFreeze ? (
              <a
                href="/enforcement"
                data-ops-action="lift-site-freeze"
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {isEn ? 'Lift the site freeze in Enforcement' : '到处置页面解除站点冻结'}
              </a>
            ) : null}

            {canGovern && isLive && detail ? (
              <button
                type="button"
                data-ops-action="emergency-offline-toggle"
                onClick={() => {
                  setEmergencyReason('')
                  setEmergencyReasonError(false)
                  setEmergencyNotice('')
                  setEmergencyModalOpen(true)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-3.5 text-sm font-medium text-danger hover:bg-danger-soft"
              >
                {detail.tenant.siteStatus === 'OFFLINE'
                  ? isEn
                    ? 'Restore site online'
                    : '恢复站点上线'
                  : isEn
                    ? 'Emergency site takedown'
                    : '站点应急下线开关'}
              </button>
            ) : null}

            {isLive ? (
              <a
                href="/wallet-metering"
                data-ops-action="open-wallet-metering"
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {td.live.walletLink}
              </a>
            ) : (
              <button
                type="button"
                data-ops-action="ledger-adjust"
                onClick={() => {
                  setLedgerAmountError(false)
                  setLedgerReasonError(false)
                  setLedgerNotice('')
                  setLedgerModalOpen(true)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {td.actions.ledgerButton}
              </button>
            )}
          </div>
        </div>

        {isLive ? null : (
          <JitAccessPanel
            locale={locale}
            tenantId={tenantId}
            currentStaffId={currentStaffId}
            currentStaffDisplayName={currentStaffDisplayName}
            isLiveConnected={isLive}
            liveTenantSummary={
              isLive && detail
                ? {
                    legalName: detail.tenant.legalName,
                    slug: detail.tenant.slug,
                    primaryDomain: detail.tenant.primaryDomain,
                    country: detail.tenant.country,
                    status: detail.tenant.status,
                    siteStatus: detail.tenant.siteStatus,
                    trustLevel: detail.tenant.trustLevel,
                    openAbuseReportCount: detail.tenant.openAbuseReportCount,
                  }
                : undefined
            }
          />
        )}

        <ReviewGate
          locale={locale}
          tenantId={safeGateTenantId}
          currentStaffId={currentStaffId}
          currentStaffDisplayName={currentStaffDisplayName}
          externalRecords={liveGateRecords}
          isLiveConnected={isLive}
          persistedOnly={isLive}
          canDecide={canGovern}
          onRecordSubmitted={handleReviewGateSubmitLive}
          onRecordApproved={handleReviewGateApproveLive}
        />
      </section>

      <ResponsiveTable
        caption={td.activityTitle}
        columns={[td.activityCols.time, td.activityCols.action, td.activityCols.actor, isLive ? td.live.reasonCol : td.activityCols.result]}
        emptyMessage={isLive ? td.live.activityEmpty : td.activityEmptyRow}
        rows={activityRows}
      />

      <OpsModalDialog
        open={jitModalOpen}
        onClose={() => setJitModalOpen(false)}
        modalId="jit-request"
        title={td.jit.modal.title}
        subtitle={td.jit.modal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleJitSubmit} className="space-y-4" noValidate>
          <PolicyNotice tone="warn">{td.jit.modal.auditNotice}</PolicyNotice>

          <div>
            <label htmlFor={jitScopeId} className="block text-xs font-medium text-ink-muted">
              {td.jit.modal.scopeLabel}
            </label>
            <select
              id={jitScopeId}
              name="scope"
              value={jitScope}
              onChange={(e) => setJitScope(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(td.jit.modal.scopeOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={jitReasonId} className="block text-xs font-medium text-ink-muted">
              {td.jit.modal.reasonLabel}
            </label>
            <textarea
              ref={jitReasonRef}
              id={jitReasonId}
              name="reason"
              rows={3}
              required
              aria-invalid={jitReasonError ? 'true' : 'false'}
              aria-describedby={jitReasonError ? jitReasonErrorId : undefined}
              value={jitReason}
              onChange={(e) => {
                setJitReason(e.target.value)
                if (jitReasonError && e.target.value.trim() !== '') setJitReasonError(false)
              }}
              placeholder={td.jit.modal.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {jitReasonError ? (
              <p id={jitReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {td.jit.modal.reasonError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside confirmation modals
              autoFocus
              onClick={() => setJitModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {td.jit.modal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>

      <OpsModalDialog
        open={revokeModalOpen}
        onClose={() => setRevokeModalOpen(false)}
        modalId="jit-revoke"
        title={td.jit.revokeModal.title}
        subtitle={td.jit.revokeModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleRevokeSubmit} className="space-y-4">
          {revokeNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {revokeNotice}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside confirmation modals
              autoFocus
              onClick={() => setRevokeModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-on-brand hover:opacity-95"
            >
              {td.jit.revokeModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>

      <OpsModalDialog
        open={freezeModalOpen}
        onClose={() => setFreezeModalOpen(false)}
        modalId="freeze-confirm"
        title={td.actions.freezeModal.title}
        subtitle={td.actions.freezeModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleFreezeSubmit} className="space-y-4" noValidate>
          <div>
            <label htmlFor={freezeModeId} className="block text-xs font-medium text-ink-muted">
              {td.actions.freezeModal.modeLabel}
            </label>
            <select
              id={freezeModeId}
              name="mode"
              value={activeFreezeMode}
              onChange={(e) => setFreezeMode(e.target.value === 'unfreeze' ? 'unfreeze' : 'freeze')}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {!isLive || activeFreezeMode === 'freeze' ? <option value="freeze">{td.actions.freezeModal.modeOptions.freeze}</option> : null}
              {!isLive || activeFreezeMode === 'unfreeze' ? <option value="unfreeze">{td.actions.freezeModal.modeOptions.unfreeze}</option> : null}
            </select>
          </div>

          <div>
            <label htmlFor={freezeReasonId} className="block text-xs font-medium text-ink-muted">
              {td.actions.freezeModal.reasonLabel}
            </label>
            <textarea
              ref={freezeReasonRef}
              id={freezeReasonId}
              name="reason"
              rows={3}
              required
              aria-invalid={freezeReasonError ? 'true' : 'false'}
              aria-describedby={freezeReasonError ? freezeReasonErrorId : undefined}
              value={freezeReason}
              onChange={(e) => {
                setFreezeReason(e.target.value)
                if (freezeReasonError && e.target.value.trim() !== '') setFreezeReasonError(false)
              }}
              placeholder={td.actions.freezeModal.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {freezeReasonError ? (
              <p id={freezeReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {td.actions.freezeModal.reasonError}
              </p>
            ) : null}
          </div>

          {freezeNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {freezeNotice}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside destructive confirmation modals
              autoFocus
              onClick={() => setFreezeModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              disabled={freezeSubmitting}
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-on-brand hover:opacity-95 disabled:opacity-50"
            >
              {td.actions.freezeModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>

      {isLive && detail ? (
        <OpsModalDialog
          open={emergencyModalOpen}
          onClose={() => setEmergencyModalOpen(false)}
          modalId="emergency-offline"
          title={
            detail.tenant.siteStatus === 'OFFLINE'
              ? isEn
                ? 'Restore tenant site online'
                : '恢复租户站点上线'
              : isEn
                ? 'Emergency site takedown'
                : '站点应急下线开关'
          }
          subtitle={`${detail.tenant.legalName} (${detail.tenant.primaryDomain ?? detail.tenant.slug})`}
          closeLabel={wb.common.close}
        >
          <form onSubmit={handleEmergencySubmit} className="space-y-4" noValidate>
            <PolicyNotice tone="warn">{emergencySwitchNotice(detail.tenant, isEn)}</PolicyNotice>

            <div>
              <label htmlFor={emergencyReasonId} className="block text-xs font-medium text-ink-muted">
                {td.actions.freezeModal.reasonLabel}
              </label>
              <textarea
                ref={emergencyReasonRef}
                id={emergencyReasonId}
                name="reason"
                rows={3}
                required
                aria-invalid={emergencyReasonError ? 'true' : 'false'}
                aria-describedby={emergencyReasonError ? emergencyReasonErrorId : undefined}
                value={emergencyReason}
                onChange={(e) => {
                  setEmergencyReason(e.target.value)
                  if (emergencyReasonError && e.target.value.trim().length >= 4) setEmergencyReasonError(false)
                }}
                placeholder={td.actions.freezeModal.reasonPlaceholder}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
              {emergencyReasonError ? (
                <p id={emergencyReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                  {td.actions.freezeModal.reasonError}
                </p>
              ) : null}
            </div>

            {emergencyNotice ? (
              <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                {emergencyNotice}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                data-safe-cancel=""
                // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside destructive confirmation modals
                autoFocus
                onClick={() => setEmergencyModalOpen(false)}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {wb.common.cancel}
              </button>
              <button
                type="submit"
                disabled={emergencySubmitting}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-on-brand hover:opacity-95 disabled:opacity-50"
              >
                {td.actions.freezeModal.confirmButton}
              </button>
            </div>
          </form>
        </OpsModalDialog>
      ) : null}

      <OpsModalDialog
        open={ledgerModalOpen}
        onClose={() => setLedgerModalOpen(false)}
        modalId="ledger-adjust"
        title={td.actions.ledgerModal.title}
        subtitle={td.actions.ledgerModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleLedgerSubmit} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={ledgerTypeId} className="block text-xs font-medium text-ink-muted">
                {td.actions.ledgerModal.typeLabel}
              </label>
              <select
                id={ledgerTypeId}
                name="adjustType"
                value={ledgerType}
                onChange={(e) => setLedgerType(e.target.value === 'reversal' ? 'reversal' : 'credit')}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="credit">{td.actions.ledgerModal.typeOptions.credit}</option>
                <option value="reversal">{td.actions.ledgerModal.typeOptions.reversal}</option>
              </select>
            </div>

            <div>
              <label htmlFor={ledgerCurrencyId} className="block text-xs font-medium text-ink-muted">
                {td.actions.ledgerModal.currencyLabel}
              </label>
              <select
                id={ledgerCurrencyId}
                name="currency"
                value={ledgerCurrency}
                onChange={(e) => setLedgerCurrency(e.target.value === 'MYR' ? 'MYR' : 'USD')}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="USD">USD</option>
                <option value="MYR">MYR</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor={ledgerAmountId} className="block text-xs font-medium text-ink-muted">
              {td.actions.ledgerModal.amountLabel}
            </label>
            <input
              ref={ledgerAmountRef}
              id={ledgerAmountId}
              name="amount"
              type="number"
              min="0.01"
              step="0.01"
              required
              aria-invalid={ledgerAmountError ? 'true' : 'false'}
              aria-describedby={ledgerAmountError ? ledgerAmountErrorId : undefined}
              value={ledgerAmount}
              onChange={(e) => {
                setLedgerAmount(e.target.value)
                if (ledgerAmountError && Number(e.target.value) > 0) setLedgerAmountError(false)
              }}
              placeholder={td.actions.ledgerModal.amountPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {ledgerAmountError ? (
              <p id={ledgerAmountErrorId} role="alert" className="mt-1 text-xs text-danger">
                {td.actions.ledgerModal.amountError}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor={ledgerReasonId} className="block text-xs font-medium text-ink-muted">
              {td.actions.ledgerModal.reasonLabel}
            </label>
            <textarea
              ref={ledgerReasonRef}
              id={ledgerReasonId}
              name="reason"
              rows={3}
              required
              aria-invalid={ledgerReasonError ? 'true' : 'false'}
              aria-describedby={ledgerReasonError ? ledgerReasonErrorId : undefined}
              value={ledgerReason}
              onChange={(e) => {
                setLedgerReason(e.target.value)
                if (ledgerReasonError && e.target.value.trim() !== '') setLedgerReasonError(false)
              }}
              placeholder={td.actions.ledgerModal.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {ledgerReasonError ? (
              <p id={ledgerReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {td.actions.ledgerModal.reasonError}
              </p>
            ) : null}
          </div>

          {ledgerNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {ledgerNotice}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside financial confirmation modals
              autoFocus
              onClick={() => setLedgerModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {td.actions.ledgerModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>
    </div>
  )
}
