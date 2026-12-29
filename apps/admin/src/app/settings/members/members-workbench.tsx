'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast-viewport'
import { InviteMemberDialog } from './invite-member-dialog'
import { MembersDirectoryPanel } from './members-directory-panel'
import {
  type AssignableInviteRole,
  buildDefaultMembersSnapshot,
  canActorManageMembers,
  type IssuedInviteReceipt,
  isSeatCapReached,
  type MembersDirectorySnapshot,
  normalizeIssuedInvitePayload,
  normalizeMembersDirectoryPayload,
  type PendingInviteRecord,
  removePendingInviteByCode,
  resolveAssignableInviteRoles,
  upsertPendingInvite,
  type WorkspaceMemberRecord,
} from './members-invite-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { PendingInvitesPanel } from './pending-invites-panel'
import { RestoreMemberDialog } from './restore-member-dialog'

export interface MembersWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: MembersDirectorySnapshot
  readonly autoFetch?: boolean
  readonly copyText?: (text: string) => Promise<void>
  /** The account has two-factor on: restoring access asks for its code */
  readonly stepUpRequired?: boolean
}

export function MembersWorkbench({ locale, initialSnapshot, autoFetch = true, copyText, stepUpRequired = false }: MembersWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()
  const manualUrlInputId = useId()
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const [snapshot, setSnapshot] = useState<MembersDirectorySnapshot>(() => initialSnapshot ?? buildDefaultMembersSnapshot())
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [receiptMessage, setReceiptMessage] = useState<string | null>(null)
  const [issuedReceipt, setIssuedReceipt] = useState<IssuedInviteReceipt | null>(null)

  const [inviteDialogOpen, setInviteDialogOpen] = useState(false)
  const [restoring, setRestoring] = useState<WorkspaceMemberRecord | null>(null)
  const restoreTriggerRef = useRef<HTMLButtonElement>(null)
  const [resendingCode, setResendingCode] = useState<string | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [copyFeedback, setCopyFeedback] = useState('')
  const [roleDrafts, setRoleDrafts] = useState<Readonly<Record<string, { role: AssignableInviteRole; version: number | undefined }>>>({})
  const [savingRole, setSavingRole] = useState(false)

  const reqSeqRef = useRef(0)
  const savingRoleRef = useRef(false)
  const inviteTriggerRef = useRef<HTMLElement | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastAnnouncedCopyRef = useRef('')

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const resetCopyFeedback = useCallback(() => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
    setCopyState('idle')
    setCopyFeedback('')
  }, [])

  const loadDirectory = useCallback(async () => {
    if (!runtimeFetch) return
    reqSeqRef.current += 1
    const seq = reqSeqRef.current
    setLoading(true)
    setLoadError(false)

    try {
      const membersRes = await runtimeFetch('/api/members', { method: 'GET', cache: 'no-store' })
      if (seq !== reqSeqRef.current) return

      if (membersRes.status === 404 || membersRes.status === 501) {
        setSnapshot((prev) => ({
          ...prev,
          backendConnected: false,
          permissionDenied: false,
          members: [],
          pendingInvites: [],
        }))
        setLoadError(false)
        return
      }

      if (membersRes.status === 403) {
        setSnapshot((prev) => ({
          ...prev,
          backendConnected: true,
          permissionDenied: true,
        }))
        setLoadError(false)
        return
      }

      if (!membersRes.ok) {
        setLoadError(true)
        return
      }

      const membersJson: unknown = await membersRes.json()
      if (seq !== reqSeqRef.current) return

      const hasInlineInvites =
        Boolean(membersJson) &&
        typeof membersJson === 'object' &&
        !Array.isArray(membersJson) &&
        (Array.isArray((membersJson as Record<string, unknown>).invites) || Array.isArray((membersJson as Record<string, unknown>).pendingInvites))

      let invitesJson: unknown
      let invitesForbidden = false

      if (!hasInlineInvites) {
        try {
          const invitesRes = await runtimeFetch('/api/members/invites', { method: 'GET', cache: 'no-store' })
          if (seq !== reqSeqRef.current) return
          if (invitesRes.status === 403) {
            invitesForbidden = true
          } else if (invitesRes.ok) {
            invitesJson = await invitesRes.json()
          }
        } catch {
          // 独立 invites 端点不可达时不阻断主成员名录展示
        }
      }

      if (seq !== reqSeqRef.current) return
      const normalized = normalizeMembersDirectoryPayload(membersJson, invitesJson)
      if (!normalized.ok) {
        setLoadError(true)
        return
      }

      const managerAllowed = canActorManageMembers(normalized.actorRole, invitesForbidden)
      setSnapshot((prev) => ({
        ...prev,
        backendConnected: true,
        permissionDenied: invitesForbidden || (normalized.actorRole !== null && !managerAllowed),
        actorRole: normalized.actorRole,
        seatLimit: normalized.seatLimit,
        activeSeats: normalized.activeSeats,
        members: normalized.members,
        pendingInvites: normalized.pendingInvites,
        serverAssignableRoles: normalized.serverAssignableRoles,
      }))
      setLoadError(false)
    } catch {
      if (seq !== reqSeqRef.current) return
      setLoadError(true)
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [runtimeFetch])

  useEffect(() => {
    if (!autoFetch) return
    void loadDirectory()
  }, [autoFetch, loadDirectory])

  const canManage = canActorManageMembers(snapshot.actorRole, snapshot.permissionDenied)
  const assignableRoles = resolveAssignableInviteRoles(snapshot.actorRole, snapshot.serverAssignableRoles)
  // an open invitation holds a seat until it is accepted, revoked or expired
  const openInvites = snapshot.pendingInvites.filter((invite) => invite.status === 'PENDING').length
  const seatCapReached = isSeatCapReached(snapshot.activeSeats + openInvites, snapshot.seatLimit)
  const showPermissionBoundary = snapshot.backendConnected && (snapshot.permissionDenied || (snapshot.actorRole !== null && !canManage))

  const handleCreateInvite = useCallback(
    async (input: { email: string; role: AssignableInviteRole }): Promise<{ ok: true } | { ok: false; errorMessage: string }> => {
      setActionError(null)
      setReceiptMessage(null)
      resetCopyFeedback()

      try {
        const origin = typeof window !== 'undefined' ? window.location.origin : ''
        const res = await fetch('/api/members/invites', {
          method: 'POST',
          headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: input.email, role: input.role }),
          cache: 'no-store',
        })

        if (res.status === 403) {
          setSnapshot((prev) => ({ ...prev, permissionDenied: true }))
          return { ok: false, errorMessage: copy.dialog.forbiddenError }
        }
        if (res.status === 409) {
          const refused = (await res.json().catch(() => null)) as { readonly code?: unknown } | null
          return { ok: false, errorMessage: refused?.code === 'MEMBER_REMOVED' ? copy.dialog.emailRemovedMemberError : copy.dialog.conflictError }
        }
        if (res.status === 412) {
          void loadDirectory()
          return { ok: false, errorMessage: copy.dialog.seatCapError }
        }
        if (!res.ok) {
          return { ok: false, errorMessage: copy.dialog.submitError }
        }

        const parsed = normalizeIssuedInvitePayload(await res.json(), origin)
        if (!parsed.ok) {
          return { ok: false, errorMessage: copy.dialog.submitError }
        }

        setSnapshot((prev) => ({
          ...prev,
          pendingInvites: upsertPendingInvite(prev.pendingInvites, parsed.receipt.invite),
        }))
        setIssuedReceipt(parsed.receipt)
        pushToast({
          tone: parsed.receipt.mailSent ? 'success' : 'info',
          message: parsed.receipt.mailSent ? copy.banners.mailSentTitle : copy.banners.mailNotSentTitle,
        })
        return { ok: true }
      } catch {
        return { ok: false, errorMessage: copy.dialog.submitError }
      }
    },
    [
      copy.banners.mailNotSentTitle,
      copy.banners.mailSentTitle,
      copy.dialog.conflictError,
      copy.dialog.emailRemovedMemberError,
      copy.dialog.forbiddenError,
      copy.dialog.seatCapError,
      copy.dialog.submitError,
      loadDirectory,
      pushToast,
      resetCopyFeedback,
    ],
  )

  const handleResendInvite = useCallback(
    async (target: PendingInviteRecord) => {
      setActionError(null)
      setReceiptMessage(null)
      resetCopyFeedback()
      setResendingCode(target.code)

      try {
        const origin = typeof window !== 'undefined' ? window.location.origin : ''
        const res = await fetch(`/api/members/invites/${encodeURIComponent(target.targetId)}/resend`, {
          method: 'POST',
          headers: origin ? { Origin: origin } : undefined,
          cache: 'no-store',
        })

        if (res.status === 403) {
          setSnapshot((prev) => ({ ...prev, permissionDenied: true }))
          return
        }
        if (!res.ok) {
          const refused = (await res.json().catch(() => null)) as { readonly code?: unknown } | null
          setActionError(refused?.code === 'SEAT_LIMIT_REACHED' ? copy.dialog.seatCapError : copy.pendingInvites.actionFailedError)
          return
        }

        let payload: unknown = null
        try {
          payload = await res.json()
        } catch {
          payload = null
        }

        if (payload) {
          const parsed = normalizeIssuedInvitePayload(payload, origin)
          if (parsed.ok) {
            setSnapshot((prev) => ({
              ...prev,
              pendingInvites: upsertPendingInvite(prev.pendingInvites, parsed.receipt.invite),
            }))
            setIssuedReceipt(parsed.receipt)
          } else {
            setReceiptMessage(copy.pendingInvites.resendReceipt)
          }
        } else {
          setReceiptMessage(copy.pendingInvites.resendReceipt)
        }
        pushToast({ tone: 'info', message: copy.pendingInvites.resendReceipt })
      } catch {
        setActionError(copy.pendingInvites.actionFailedError)
      } finally {
        setResendingCode(null)
      }
    },
    [copy.dialog.seatCapError, copy.pendingInvites.actionFailedError, copy.pendingInvites.resendReceipt, pushToast, resetCopyFeedback],
  )

  const handleRevokeInvite = useCallback(
    async (target: PendingInviteRecord) => {
      setActionError(null)
      setReceiptMessage(null)

      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const res = await fetch(`/api/members/invites/${encodeURIComponent(target.targetId)}`, {
        method: 'DELETE',
        headers: origin ? { Origin: origin } : undefined,
        cache: 'no-store',
      })

      if (res.status === 403) {
        setSnapshot((prev) => ({ ...prev, permissionDenied: true }))
        throw new Error(copy.dialog.forbiddenError)
      }
      if (res.status !== 204 && !res.ok) {
        setActionError(copy.pendingInvites.actionFailedError)
        throw new Error(copy.pendingInvites.actionFailedError)
      }

      setSnapshot((prev) => ({
        ...prev,
        pendingInvites: removePendingInviteByCode(prev.pendingInvites, target.code),
      }))
      if (issuedReceipt?.invite.code === target.code) {
        setIssuedReceipt(null)
      }
      setReceiptMessage(copy.pendingInvites.revokeReceipt)
      pushToast({ tone: 'success', message: copy.pendingInvites.revokeReceipt })
    },
    [copy.dialog.forbiddenError, copy.pendingInvites.actionFailedError, copy.pendingInvites.revokeReceipt, issuedReceipt?.invite.code, pushToast],
  )

  // 选择角色只记在该行的草稿里（方向键会途经别的角色），按“保存”才发请求。
  const handleChooseRole = (target: WorkspaceMemberRecord, role: AssignableInviteRole) => {
    if (savingRoleRef.current) return
    if (role === target.role) {
      dropRoleDraft(target.targetId)
      return
    }
    setRoleDrafts((prev) => {
      // 版本号记草稿建立时看到的那一版：之后名录重读到的新版本号不能替用户确认别人的修改。
      const draft = prev[target.targetId]
      const version = draft && draft.role !== target.role ? draft.version : target.version
      return { ...prev, [target.targetId]: { role, version } }
    })
  }

  const dropRoleDraft = (targetId: string) => {
    setRoleDrafts(({ [targetId]: _dropped, ...rest }) => rest)
  }

  const handleSaveRole = async (target: WorkspaceMemberRecord) => {
    const draft = roleDrafts[target.targetId]
    if (savingRoleRef.current || !draft) return
    savingRoleRef.current = true
    setSavingRole(true)
    setActionError(null)
    setReceiptMessage(null)

    try {
      const res = await fetch(`/api/team/members/${encodeURIComponent(target.targetId)}/role`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Origin: window.location.origin },
        body: JSON.stringify({ role: draft.role, expectedVersion: draft.version }),
        cache: 'no-store',
      })
      if (res.ok) {
        setReceiptMessage(copy.directory.roleSaved)
        pushToast({ tone: 'success', message: copy.directory.roleSaved })
      } else {
        setActionError(res.status === 403 ? copy.directory.roleForbidden : copy.directory.roleFailed)
      }
    } catch {
      setActionError(copy.directory.roleFailed)
    }
    // 成败都重新读取名录，页面以服务端记录的角色为准。
    await loadDirectory()
    dropRoleDraft(target.targetId)
    savingRoleRef.current = false
    setSavingRole(false)
  }

  const handleCopyInviteLink = async (urlToCopy: string) => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }

    let ok = false
    try {
      if (copyText) {
        await copyText(urlToCopy)
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(urlToCopy)
      } else {
        throw new Error('Clipboard unavailable')
      }
      ok = true
    } catch {
      ok = false
    }

    let message = ok ? copy.banners.copiedFeedback : copy.banners.copyFailedFeedback
    if (message === lastAnnouncedCopyRef.current) {
      message = `${message}\u00A0`
    }
    lastAnnouncedCopyRef.current = message

    setCopyState(ok ? 'copied' : 'failed')
    setCopyFeedback(message)

    copyTimerRef.current = setTimeout(() => {
      setCopyState('idle')
      setCopyFeedback('')
      copyTimerRef.current = null
    }, 2500)
  }

  return (
    <div data-workbench="members-invite" className="space-y-6">
      {!snapshot.backendConnected && !loadError ? (
        <div
          role="status"
          data-slot="members-backend-pending"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3.5 text-sm text-ink"
        >
          <p className="font-medium text-warn">{copy.banners.backendPendingTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.banners.backendPendingBody}</p>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          data-slot="members-load-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3.5 text-sm text-danger"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{copy.banners.loadErrorTitle}</p>
            <p className="text-xs text-ink-muted">{copy.banners.loadErrorBody}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-members" onClick={() => void loadDirectory()} className="min-h-11">
            {copy.banners.retryButton}
          </Button>
        </div>
      ) : null}

      {showPermissionBoundary ? (
        <div
          role="status"
          data-slot="permission-boundary-banner"
          className="rounded-[var(--radius-control)] border border-info/25 bg-info-soft/70 px-4 py-3.5 text-sm text-ink"
        >
          <p className="font-medium text-info">{copy.banners.permissionBoundaryTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.banners.permissionBoundaryBody}</p>
        </div>
      ) : null}

      {snapshot.backendConnected && canManage && seatCapReached ? (
        <div
          role="status"
          data-slot="seat-cap-banner"
          className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/70 px-4 py-3.5 text-sm text-ink"
        >
          <p className="font-medium text-warn">{copy.banners.seatCapTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">
            {snapshot.activeSeats >= snapshot.seatLimit
              ? `${copy.banners.seatCapBodyPrefix}${snapshot.activeSeats}${copy.banners.seatCapBodyMiddle}${snapshot.seatLimit}${copy.banners.seatCapBodySuffix}`
              : copy.banners.seatCapInvitesBody
                  .replace('{limit}', String(snapshot.seatLimit))
                  .replace('{active}', String(snapshot.activeSeats))
                  .replace('{open}', String(openInvites))}{' '}
            <Link href="/help?topic=member-limit#help-support-tickets" className="inline-flex min-h-11 items-center underline underline-offset-2">
              {copy.banners.askSupport}
            </Link>
          </p>
        </div>
      ) : null}

      {issuedReceipt ? (
        issuedReceipt.mailSent ? (
          <div
            role="status"
            data-slot="invite-mail-sent"
            className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3.5 text-sm text-ink"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium text-ok">{copy.banners.mailSentTitle}</p>
              <p className="text-xs leading-5 text-ink-muted">{copy.banners.mailSentBody}</p>
            </div>
            <Button type="button" variant="outline" onClick={() => setIssuedReceipt(null)} className="min-h-11">
              {copy.banners.dismissReceiptButton}
            </Button>
          </div>
        ) : (
          <div data-slot="invite-mail-not-sent" className="space-y-3 rounded-[var(--radius-card)] border border-warn/35 bg-warn-soft/60 p-4 text-sm text-ink">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium text-warn">{copy.banners.mailNotSentTitle}</p>
                <p className="text-xs leading-5 text-ink-muted">{issuedReceipt.inviteUrl ? copy.banners.mailNotSentBody : copy.banners.existingInviteNotice}</p>
              </div>
              <Button type="button" variant="outline" onClick={() => setIssuedReceipt(null)} className="min-h-11">
                {copy.banners.dismissReceiptButton}
              </Button>
            </div>

            {issuedReceipt.inviteUrl ? (
              <div className="space-y-1.5">
                <label htmlFor={manualUrlInputId} className="block text-xs font-medium text-ink-muted">
                  {copy.banners.manualUrlLabel}
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    id={manualUrlInputId}
                    data-slot="invite-manual-url"
                    type="text"
                    readOnly
                    value={issuedReceipt.inviteUrl}
                    onFocus={(event) => event.currentTarget.select()}
                    className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-xs text-ink"
                  />
                  <Button
                    type="button"
                    variant="default"
                    data-action="copy-invite-link"
                    data-copied={copyState === 'copied' ? '' : undefined}
                    data-failed={copyState === 'failed' ? '' : undefined}
                    onClick={() => void handleCopyInviteLink(issuedReceipt.inviteUrl ?? '')}
                    className="ui-press-primary min-h-11"
                  >
                    {copyState === 'copied' ? <Icon name="check" size={15} /> : null}
                    <span>{copy.banners.copyLinkButton}</span>
                  </Button>
                </div>
                <p
                  role="status"
                  data-slot="copy-invite-feedback"
                  className={`min-h-5 text-xs ${copyState === 'copied' ? 'font-medium text-ok' : copyState === 'failed' ? 'font-medium text-danger' : 'text-ink-muted'}`}
                >
                  {copyFeedback}
                </p>
              </div>
            ) : null}
          </div>
        )
      ) : null}

      {actionError ? (
        <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          {actionError}
        </div>
      ) : null}

      {receiptMessage ? (
        <div
          role="status"
          data-slot="members-receipt"
          className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
        >
          {receiptMessage}
        </div>
      ) : null}

      <MembersDirectoryPanel
        locale={locale}
        copy={copy}
        members={snapshot.members}
        activeSeats={snapshot.activeSeats}
        seatLimit={snapshot.seatLimit}
        backendConnected={snapshot.backendConnected}
        canManage={canManage}
        actorRole={snapshot.actorRole}
        seatCapReached={seatCapReached}
        loading={loading}
        assignableRoles={assignableRoles}
        roleDrafts={roleDrafts}
        savingRole={savingRole}
        onChooseRole={handleChooseRole}
        onSaveRole={(member) => void handleSaveRole(member)}
        onCancelRole={(member) => {
          if (!savingRoleRef.current) dropRoleDraft(member.targetId)
        }}
        onOpenInviteDialog={(trigger) => {
          inviteTriggerRef.current = trigger
          setInviteDialogOpen(true)
        }}
        onRestore={(member, trigger) => {
          restoreTriggerRef.current = trigger
          setActionError(null)
          setReceiptMessage(null)
          setRestoring(member)
        }}
      />

      <PendingInvitesPanel
        locale={locale}
        copy={copy}
        invites={snapshot.pendingInvites}
        canManage={canManage}
        resendingCode={resendingCode}
        onResend={handleResendInvite}
        onRevoke={handleRevokeInvite}
      />

      {canManage && restoring ? (
        <RestoreMemberDialog
          key={restoring.targetId}
          locale={locale}
          copy={copy}
          member={restoring}
          assignableRoles={assignableRoles}
          stepUpRequired={stepUpRequired}
          returnFocusRef={restoreTriggerRef}
          onClose={() => setRestoring(null)}
          onRestored={(name, mail) => {
            setRestoring(null)
            const t = copy.restore
            const told = mail === 'sent' ? t.mailSent : mail === 'not_configured' ? t.mailNotConfigured : mail === 'failed' ? t.mailFailed : ''
            setReceiptMessage([t.done.replace('{name}', name), told].filter(Boolean).join(' '))
            void loadDirectory()
          }}
        />
      ) : null}

      {canManage ? (
        <InviteMemberDialog
          open={inviteDialogOpen}
          onOpenChange={setInviteDialogOpen}
          copy={copy}
          assignableRoles={assignableRoles}
          existingMembers={snapshot.members}
          returnFocusRef={inviteTriggerRef}
          onSubmitInvite={handleCreateInvite}
        />
      ) : null}
    </div>
  )
}
