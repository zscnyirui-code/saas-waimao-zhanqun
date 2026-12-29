'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast-viewport'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  type ActiveOwnershipTransfer,
  type ActiveSupportGrant,
  buildDefaultOwnershipSupportSnapshot,
  computeRemainingMs,
  expireSupportGrantIfNeeded,
  formatCountdown,
  formatUtcTimestamp,
  normalizeMembersCandidatesPayload,
  normalizeOwnershipStatePayload,
  normalizeSupportGrantsPayload,
  type OwnershipSupportSnapshot,
  redactRawUuid,
  SUPPORT_ACCESS_SCOPE,
  type SupportAccessDesk,
  type TransferCandidateMember,
} from './ownership-support-model'
import { OwnershipTransferPanel } from './ownership-transfer-panel'
import { SupportGrantPanel } from './support-grant-panel'

export interface OwnershipSupportWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: OwnershipSupportSnapshot
  readonly autoFetch?: boolean
}

export function OwnershipSupportWorkbench({ locale, initialSnapshot, autoFetch = true }: OwnershipSupportWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const [nowMs, setNowMs] = useState<number>(() => Date.now())
  const [snapshot, setSnapshot] = useState<OwnershipSupportSnapshot>(() =>
    expireSupportGrantIfNeeded(initialSnapshot ?? buildDefaultOwnershipSupportSnapshot(), Date.now()),
  )

  const [incoming, setIncoming] = useState<{ transferId: string; status: string; ownerName: string; until: string } | null>(null)
  const [ownershipLoading, setOwnershipLoading] = useState(false)
  const [ownershipLoadError, setOwnershipLoadError] = useState(false)
  const [ownershipReceipt, setOwnershipReceipt] = useState<string | null>(null)
  const [ownershipActionError, setOwnershipActionError] = useState<string | null>(null)
  const [ownershipActionPending, setOwnershipActionPending] = useState<string | null>(null)

  const [supportLoading, setSupportLoading] = useState(false)
  const [supportLoadError, setSupportLoadError] = useState(false)
  const [supportActionError, setSupportActionError] = useState<string | null>(null)
  const [supportActionPending, setSupportActionPending] = useState<string | null>(null)
  const [revokingTopBanner, setRevokingTopBanner] = useState(false)
  // undefined：还没读到服务端的申请列表
  const [desk, setDesk] = useState<SupportAccessDesk | undefined>(undefined)
  const [supportForbidden, setSupportForbidden] = useState(false)

  const ownershipReqSeqRef = useRef(0)
  const membersReqSeqRef = useRef(0)
  const supportReqSeqRef = useRef(0)
  const prevInitialRef = useRef(initialSnapshot)

  useEffect(() => {
    if (prevInitialRef.current !== initialSnapshot && initialSnapshot) {
      prevInitialRef.current = initialSnapshot
      const currentNow = Date.now()
      setNowMs(currentNow)
      setSnapshot(expireSupportGrantIfNeeded(initialSnapshot, currentNow))
    }
  }, [initialSnapshot])

  const hasLiveTimer = snapshot.activeTransfer !== null || snapshot.supportLifecycle === 'LIVE'

  useEffect(() => {
    if (!hasLiveTimer) return
    const timer = setInterval(() => {
      const tickNow = Date.now()
      setNowMs(tickNow)
      setSnapshot((prev) => expireSupportGrantIfNeeded(prev, tickNow))
    }, 1_000)
    return () => clearInterval(timer)
  }, [hasLiveTimer])

  const loadMembersCandidates = useCallback(async () => {
    if (!runtimeFetch) return
    membersReqSeqRef.current += 1
    const seq = membersReqSeqRef.current

    try {
      const res = await runtimeFetch('/api/members', { method: 'GET', cache: 'no-store' })
      if (seq !== membersReqSeqRef.current) return
      if (!res.ok) return

      const parsed = normalizeMembersCandidatesPayload(await res.json())
      if (seq !== membersReqSeqRef.current || !parsed.ok) return

      setSnapshot((prev) => ({
        ...prev,
        ...(parsed.actorRole ? { actorRole: parsed.actorRole } : {}),
        candidates: parsed.candidates,
      }))
    } catch {
      // 成员名录接口未连接时保持现有候选快照，不触发转让状态故障误报
    }
  }, [runtimeFetch])

  const loadOwnershipState = useCallback(async () => {
    if (!runtimeFetch) return
    ownershipReqSeqRef.current += 1
    const seq = ownershipReqSeqRef.current
    setOwnershipLoading(true)
    setOwnershipLoadError(false)

    try {
      const res = await runtimeFetch('/api/ownership-transfers', { method: 'GET', cache: 'no-store' })
      if (seq !== ownershipReqSeqRef.current) return

      if (res.status === 403) {
        setSnapshot((prev) => ({
          ...prev,
          actorRole: prev.actorRole === 'OWNER' ? 'ADMIN' : prev.actorRole,
          ownershipBackendConnected: true,
          activeTransfer: null,
        }))
        setOwnershipLoadError(false)
        return
      }

      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({
          ...prev,
          ownershipBackendConnected: false,
        }))
        setOwnershipLoadError(false)
        return
      }

      if (!res.ok) {
        setOwnershipLoadError(true)
        return
      }

      const body = await res.json()
      const parsed = normalizeOwnershipStatePayload(body, new Date().toISOString())
      if (seq !== ownershipReqSeqRef.current) return
      if (!parsed.ok) {
        setOwnershipLoadError(true)
        return
      }

      const offer = (body as { incoming?: { id: string; status: string; ownerName: string; coolingOffUntil: string | null } | null }).incoming
      setIncoming(
        offer ? { transferId: offer.id, status: offer.status, ownerName: redactRawUuid(offer.ownerName, 'MBR'), until: offer.coolingOffUntil ?? '' } : null,
      )
      setNowMs(Date.now())
      setSnapshot((prev) => ({
        ...prev,
        ownershipBackendConnected: true,
        ...(parsed.actorRole ? { actorRole: parsed.actorRole } : {}),
        ...(parsed.candidates ? { candidates: parsed.candidates } : {}),
        activeTransfer: parsed.activeTransfer,
      }))
      setOwnershipLoadError(false)
    } catch {
      if (seq !== ownershipReqSeqRef.current) return
      setOwnershipLoadError(true)
    } finally {
      if (seq === ownershipReqSeqRef.current) {
        setOwnershipLoading(false)
      }
    }
  }, [runtimeFetch])

  const loadSupportGrants = useCallback(async () => {
    if (!runtimeFetch) return
    supportReqSeqRef.current += 1
    const seq = supportReqSeqRef.current
    setSupportLoading(true)
    setSupportLoadError(false)

    try {
      const res = await runtimeFetch('/api/support-grants', { method: 'GET', cache: 'no-store' })
      if (seq !== supportReqSeqRef.current) return

      if (res.status === 403) {
        setSupportForbidden(true)
        setSnapshot((prev) => ({ ...prev, supportBackendConnected: true }))
        return
      }

      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({
          ...prev,
          supportBackendConnected: false,
        }))
        setSupportLoadError(false)
        return
      }

      if (!res.ok) {
        setSupportLoadError(true)
        return
      }

      const currentNow = Date.now()
      const body = await res.json()
      const parsed = normalizeSupportGrantsPayload(body, currentNow)
      if (seq !== supportReqSeqRef.current) return
      if (!parsed.ok) {
        setSupportLoadError(true)
        return
      }

      const incomingDesk = body as Partial<SupportAccessDesk>
      setDesk(incomingDesk.request === undefined ? undefined : { request: incomingDesk.request, history: incomingDesk.history ?? [] })
      setNowMs(currentNow)
      setSnapshot((prev) => ({
        ...prev,
        supportBackendConnected: true,
        supportLifecycle: parsed.lifecycle,
        activeGrant: parsed.activeGrant,
        endedGrant: parsed.endedGrant,
      }))
      setSupportLoadError(false)
    } catch {
      if (seq !== supportReqSeqRef.current) return
      setSupportLoadError(true)
    } finally {
      if (seq === supportReqSeqRef.current) {
        setSupportLoading(false)
      }
    }
  }, [runtimeFetch])

  useEffect(() => {
    if (!autoFetch) return
    void loadMembersCandidates()
    void loadOwnershipState()
    void loadSupportGrants()
  }, [autoFetch, loadMembersCandidates, loadOwnershipState, loadSupportGrants])

  const handleInitiateTransfer = useCallback(
    async (candidate: TransferCandidateMember, totpCode: string) => {
      setOwnershipActionError(null)
      setOwnershipActionPending(null)
      setOwnershipReceipt(null)

      try {
        const res = await fetch('/api/ownership-transfers', {
          method: 'POST',
          headers:
            typeof window !== 'undefined' ? { 'Content-Type': 'application/json', Origin: window.location.origin } : { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            toUserId: candidate.memberId,
            totpCode,
            riskAccepted: true,
          }),
          cache: 'no-store',
        })

        if (res.status === 403) {
          setSnapshot((prev) => ({
            ...prev,
            actorRole: 'ADMIN',
            activeTransfer: null,
          }))
          return
        }

        if (res.status === 404 || res.status === 501) {
          setSnapshot((prev) => ({ ...prev, ownershipBackendConnected: false }))
          setOwnershipActionPending(copy.ownership.actionPendingNotice)
          return
        }

        if (!res.ok) {
          setOwnershipActionError(copy.ownership.errorActionFailed)
          return
        }

        const parsed = normalizeOwnershipStatePayload(await res.json(), new Date().toISOString())
        if (!parsed.ok || !parsed.activeTransfer) {
          setOwnershipActionError(copy.ownership.errorActionFailed)
          return
        }

        setNowMs(Date.now())
        setSnapshot((prev) => ({
          ...prev,
          ownershipBackendConnected: true,
          activeTransfer: parsed.activeTransfer,
        }))
        pushToast({ tone: 'info', message: copy.ownership.initiatedToast })
      } catch {
        setOwnershipActionError(copy.ownership.errorActionFailed)
      }
    },
    [copy.ownership.actionPendingNotice, copy.ownership.errorActionFailed, copy.ownership.initiatedToast, pushToast],
  )

  const handleCancelTransfer = useCallback(
    async (transfer: ActiveOwnershipTransfer) => {
      setOwnershipActionError(null)
      setOwnershipActionPending(null)
      setOwnershipReceipt(null)

      try {
        const res = await fetch('/api/ownership-transfers', {
          method: 'DELETE',
          headers:
            typeof window !== 'undefined' ? { 'Content-Type': 'application/json', Origin: window.location.origin } : { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transferId: transfer.transferId }),
          cache: 'no-store',
        })

        if (res.status === 404 || res.status === 501) {
          setOwnershipActionPending(copy.ownership.actionPendingNotice)
          return
        }

        if (res.status !== 204 && !res.ok) {
          setOwnershipActionError(copy.ownership.errorActionFailed)
          return
        }

        setSnapshot((prev) => ({
          ...prev,
          activeTransfer: null,
        }))
        setOwnershipReceipt(copy.ownership.cancelledReceipt)
        pushToast({ tone: 'success', message: copy.ownership.cancelledReceipt })
      } catch {
        setOwnershipActionError(copy.ownership.errorActionFailed)
      }
    },
    [copy.ownership.actionPendingNotice, copy.ownership.cancelledReceipt, copy.ownership.errorActionFailed, pushToast],
  )

  const answerIncoming = async (method: 'PUT' | 'DELETE', transferId: string) => {
    setOwnershipActionError(null)
    const res = await fetch('/api/ownership-transfers', {
      method,
      headers: { 'Content-Type': 'application/json', Origin: window.location.origin },
      body: JSON.stringify({ transferId }),
      cache: 'no-store',
    }).catch(() => null)
    if (!res?.ok) setOwnershipActionError(copy.ownership.errorActionFailed)
    await loadOwnershipState()
  }

  const handleGrantSupportAccess = useCallback(
    async (input: { durationMinutes: number; accessMode: 'READ_ONLY'; ticketRef: string | null }) => {
      setSupportActionError(null)
      setSupportActionPending(null)

      try {
        const res = await fetch('/api/support-grants', {
          method: 'POST',
          headers:
            typeof window !== 'undefined' ? { 'Content-Type': 'application/json', Origin: window.location.origin } : { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(desk?.request ? { grantId: desk.request.id } : {}),
            durationMinutes: input.durationMinutes,
            accessMode: SUPPORT_ACCESS_SCOPE,
            consentVia: 'ADMIN_CONSOLE',
            ...(input.ticketRef ? { ticketRef: input.ticketRef } : {}),
          }),
          cache: 'no-store',
        })

        if (res.status === 404 || res.status === 501) {
          setSnapshot((prev) => ({ ...prev, supportBackendConnected: false }))
          setSupportActionPending(copy.support.actionPendingNotice)
          return
        }

        if (!res.ok) {
          setSupportActionError(copy.support.errorActionFailed)
          return
        }

        const currentNow = Date.now()
        const parsed = normalizeSupportGrantsPayload(await res.json(), currentNow)
        if (!parsed.ok || !parsed.activeGrant) {
          setSupportActionError(copy.support.errorActionFailed)
          return
        }

        setNowMs(currentNow)
        setSnapshot((prev) => ({
          ...prev,
          supportBackendConnected: true,
          supportLifecycle: parsed.lifecycle,
          activeGrant: parsed.activeGrant,
          endedGrant: parsed.endedGrant,
        }))
        pushToast({ tone: 'info', message: copy.support.grantedToast })
        if (desk) void loadSupportGrants()
      } catch {
        setSupportActionError(copy.support.errorActionFailed)
      }
    },
    [copy.support.actionPendingNotice, copy.support.errorActionFailed, copy.support.grantedToast, desk, loadSupportGrants, pushToast],
  )

  const handleRevokeSupportGrant = useCallback(
    async (grant: ActiveSupportGrant) => {
      setSupportActionError(null)
      setSupportActionPending(null)

      try {
        const res = await fetch('/api/support-grants', {
          method: 'DELETE',
          headers:
            typeof window !== 'undefined' ? { 'Content-Type': 'application/json', Origin: window.location.origin } : { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grantId: grant.grantId }),
          cache: 'no-store',
        })

        if (res.status === 404 || res.status === 501) {
          setSupportActionPending(copy.support.actionPendingNotice)
          return
        }

        if (res.status !== 204 && !res.ok) {
          setSupportActionError(copy.support.errorActionFailed)
          return
        }

        const endedIso = new Date().toISOString()
        setSnapshot((prev) => ({
          ...prev,
          supportLifecycle: 'NO_ACCESS',
          activeGrant: null,
          endedGrant: {
            code: grant.code,
            reason: 'REVOKED',
            endedAt: endedIso,
            ticketCode: grant.ticketCode,
          },
        }))
        pushToast({ tone: 'success', message: copy.support.revokedToast })
        if (desk) void loadSupportGrants()
      } catch {
        setSupportActionError(copy.support.errorActionFailed)
      }
    },
    [copy.support.actionPendingNotice, copy.support.errorActionFailed, copy.support.revokedToast, desk, loadSupportGrants, pushToast],
  )

  const handleTopBannerRevoke = async () => {
    if (!snapshot.activeGrant || revokingTopBanner) return
    setRevokingTopBanner(true)
    try {
      await handleRevokeSupportGrant(snapshot.activeGrant)
    } finally {
      setRevokingTopBanner(false)
    }
  }

  const handleRefuseRequest = async (grantId: string) => {
    setSupportActionError(null)
    const res = await fetch('/api/support-grants', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Origin: window.location.origin },
      body: JSON.stringify({ grantId }),
      cache: 'no-store',
    }).catch(() => null)
    if (!res?.ok) setSupportActionError(copy.support.errorActionFailed)
    await loadSupportGrants()
  }

  const handlePrepareNewSupportGrant = useCallback(() => {
    setSupportActionError(null)
    setSupportActionPending(null)
    setSnapshot((prev) => ({
      ...prev,
      supportLifecycle: 'IDLE',
      activeGrant: null,
      endedGrant: null,
    }))
  }, [])

  const liveSupportRemainingMs = snapshot.supportLifecycle === 'LIVE' && snapshot.activeGrant ? computeRemainingMs(snapshot.activeGrant.expiresAt, nowMs) : 0
  const liveSupportCountdown = formatCountdown(liveSupportRemainingMs, locale)

  return (
    <div data-workbench="ownership-support-grant" className="min-w-0 space-y-6">
      {snapshot.supportLifecycle === 'LIVE' && snapshot.activeGrant ? (
        <div
          role="status"
          aria-live="polite"
          data-slot="support-grant-live-banner"
          className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-warn/35 bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-surface px-2.5 py-0.5 text-xs font-semibold text-warn">
                {copy.liveBanner.badge}
              </span>
              <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{copy.liveBanner.title}</p>
              <span className="inline-flex items-center gap-1 rounded bg-surface px-2 py-0.5 font-mono text-xs font-semibold text-warn">
                <span>{copy.liveBanner.countdownPrefix}:</span>
                <span data-slot="support-grant-live-countdown">{liveSupportCountdown}</span>
              </span>
            </div>
            <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{copy.liveBanner.scopeNote}</p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
              <span>
                {copy.liveBanner.staffLabel}: {snapshot.activeGrant.staffLabel}
              </span>
              <span>{snapshot.activeGrant.code}</span>
              {snapshot.activeGrant.ticketCode ? (
                <span>
                  {copy.liveBanner.ticketLabel}: {snapshot.activeGrant.ticketCode}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center">
            <Button
              type="button"
              variant="danger"
              data-action="revoke-support-grant"
              disabled={revokingTopBanner}
              aria-busy={revokingTopBanner ? 'true' : undefined}
              onClick={() => void handleTopBannerRevoke()}
              className="min-h-11"
            >
              {revokingTopBanner ? copy.liveBanner.revokingButton : copy.liveBanner.revokeButton}
            </Button>
          </div>
        </div>
      ) : null}

      {incoming ? (
        <section
          data-slot="ownership-incoming"
          className="space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <h2 className="type-h3 text-ink">{copy.ownership.incomingTitle}</h2>
          <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">
            <ReaderTime
              value={(incoming.status === 'PENDING' ? copy.ownership.incomingPending : copy.ownership.incomingCooling)
                .replace('{owner}', incoming.ownerName)
                .replace('{until}', formatUtcTimestamp(incoming.until, locale, incoming.until))}
            />
          </p>
          <div className="flex flex-wrap gap-2">
            {incoming.status === 'PENDING' ? (
              <Button type="button" data-action="accept-ownership" onClick={() => void answerIncoming('PUT', incoming.transferId)} className="min-h-11">
                {copy.ownership.acceptButton}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              data-action="decline-ownership"
              onClick={() => void answerIncoming('DELETE', incoming.transferId)}
              className="min-h-11"
            >
              {copy.ownership.declineButton}
            </Button>
          </div>
        </section>
      ) : null}

      <OwnershipTransferPanel
        locale={locale}
        copy={copy}
        actorRole={snapshot.actorRole}
        candidates={snapshot.candidates}
        activeTransfer={snapshot.activeTransfer}
        backendConnected={snapshot.ownershipBackendConnected}
        loading={ownershipLoading}
        loadError={ownershipLoadError}
        nowMs={nowMs}
        receiptMessage={ownershipReceipt}
        actionError={ownershipActionError}
        actionPendingNotice={ownershipActionPending}
        onRetry={() => {
          void loadMembersCandidates()
          void loadOwnershipState()
        }}
        onInitiateTransfer={handleInitiateTransfer}
        onCancelTransfer={handleCancelTransfer}
      />

      <SupportGrantPanel
        locale={locale}
        copy={copy}
        backendConnected={snapshot.supportBackendConnected}
        loading={supportLoading}
        loadError={supportLoadError}
        lifecycle={snapshot.supportLifecycle}
        activeGrant={snapshot.activeGrant}
        endedGrant={snapshot.endedGrant}
        actionError={supportActionError}
        actionPendingNotice={supportActionPending}
        onRetry={() => void loadSupportGrants()}
        onGrantAccess={handleGrantSupportAccess}
        onRevokeAccess={handleRevokeSupportGrant}
        onPrepareNewGrant={handlePrepareNewSupportGrant}
        desk={desk}
        forbidden={supportForbidden}
        onRefuseRequest={handleRefuseRequest}
      />
    </div>
  )
}
