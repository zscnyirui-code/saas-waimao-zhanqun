'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { stepUpCopy } from '@/components/step-up-code-field'
import { AccountSessionsEventsPanel } from './account-sessions-events-panel'
import { MemberSessionRevocationPanel } from './member-revocation-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { PermissionsMatrixPanel } from './permissions-matrix-panel'
import {
  type AccountSessionRecord,
  buildDefaultSecurityWorkbenchSnapshot,
  buildRemovedMemberReceipt,
  buildStaticPermissionMatrixRows,
  canRevokeAccountSession,
  type DeviceSignOutReceipt,
  normalizeAccountSessionsPayload,
  normalizePermissionMatrixPayload,
  normalizeSecurityMembersPayload,
  type RemovableMemberRecord,
  type RemovedMemberReceipt,
  revokeAccountSessionsByCodes,
  revokeSingleAccountSession,
  type SecurityWorkbenchSnapshot,
} from './roles-devices-model'

export interface RolesDevicesWorkbenchProps {
  /** true for an account with two-factor on: removing a member asks for its code */
  readonly stepUpRequired?: boolean
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: SecurityWorkbenchSnapshot
  readonly autoFetch?: boolean
}

export function RolesDevicesWorkbench({ locale, initialSnapshot, autoFetch = true, stepUpRequired = false }: RolesDevicesWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const [snapshot, setSnapshot] = useState<SecurityWorkbenchSnapshot>(() => initialSnapshot ?? buildDefaultSecurityWorkbenchSnapshot())
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot

  const matrixSeqRef = useRef(0)
  const membersSeqRef = useRef(0)
  const sessionsSeqRef = useRef(0)

  const [matrixLoadError, setMatrixLoadError] = useState(false)
  const [membersLoading, setMembersLoading] = useState(false)
  const [membersLoadError, setMembersLoadError] = useState(false)
  const [removedReceipt, setRemovedReceipt] = useState<RemovedMemberReceipt | null>(null)

  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [sessionsLoadError, setSessionsLoadError] = useState(false)
  const [sessionsActionError, setSessionsActionError] = useState<string | null>(null)
  const [signOutReceipt, setSignOutReceipt] = useState<DeviceSignOutReceipt | null>(null)

  const loadPermissionMatrix = useCallback(async () => {
    if (!runtimeFetch) return
    const seq = ++matrixSeqRef.current
    setMatrixLoadError(false)
    try {
      const res = await runtimeFetch('/api/permissions/matrix', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })
      if (seq !== matrixSeqRef.current) return
      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({
          ...prev,
          matrixSource: 'core_static',
          matrixRows: buildStaticPermissionMatrixRows(),
        }))
        return
      }
      if (!res.ok) {
        setMatrixLoadError(true)
        return
      }
      const data: unknown = await res.json().catch(() => null)
      if (seq !== matrixSeqRef.current) return
      const parsed = normalizePermissionMatrixPayload(data)
      if (!parsed.ok) {
        setMatrixLoadError(true)
        return
      }
      setSnapshot((prev) => ({
        ...prev,
        matrixSource: parsed.source,
        matrixRows: parsed.rows,
        actorRole: prev.actorRole ?? parsed.actorRole,
      }))
    } catch {
      if (seq === matrixSeqRef.current) setMatrixLoadError(true)
    }
  }, [runtimeFetch])

  const loadMembersDirectory = useCallback(async () => {
    if (!runtimeFetch) return
    const seq = ++membersSeqRef.current
    setMembersLoading(true)
    setMembersLoadError(false)
    try {
      const res = await runtimeFetch('/api/members', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })
      if (seq !== membersSeqRef.current) return
      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({
          ...prev,
          membersBackendConnected: false,
          membersPermissionDenied: false,
          members: [],
        }))
        return
      }
      if (res.status === 403) {
        setSnapshot((prev) => ({
          ...prev,
          membersBackendConnected: true,
          membersPermissionDenied: true,
        }))
        return
      }
      if (!res.ok) {
        setMembersLoadError(true)
        return
      }
      const data: unknown = await res.json().catch(() => null)
      if (seq !== membersSeqRef.current) return
      const parsed = normalizeSecurityMembersPayload(data)
      if (!parsed.ok) {
        setMembersLoadError(true)
        return
      }
      setSnapshot((prev) => ({
        ...prev,
        membersBackendConnected: true,
        membersPermissionDenied: false,
        actorRole: parsed.actorRole ?? prev.actorRole,
        members: parsed.members,
      }))
    } catch {
      if (seq === membersSeqRef.current) setMembersLoadError(true)
    } finally {
      if (seq === membersSeqRef.current) setMembersLoading(false)
    }
  }, [runtimeFetch])

  const loadAccountSessions = useCallback(async () => {
    if (!runtimeFetch) return
    const seq = ++sessionsSeqRef.current
    setSessionsLoading(true)
    setSessionsLoadError(false)
    try {
      const res = await runtimeFetch('/api/account/sessions', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })
      if (seq !== sessionsSeqRef.current) return
      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({
          ...prev,
          sessionsBackendConnected: false,
        }))
        return
      }
      if (!res.ok) {
        setSessionsLoadError(true)
        return
      }
      const data: unknown = await res.json().catch(() => null)
      if (seq !== sessionsSeqRef.current) return
      const fallbackCurrent = snapshotRef.current.sessions.find((s) => s.isCurrent)
      const parsed = normalizeAccountSessionsPayload(data, { fallbackCurrent })
      if (!parsed.ok) {
        setSessionsLoadError(true)
        return
      }
      setSnapshot((prev) => ({
        ...prev,
        sessionsBackendConnected: true,
        sessions: parsed.sessions,
        loginEvents: parsed.loginEvents,
      }))
    } catch {
      if (seq === sessionsSeqRef.current) setSessionsLoadError(true)
    } finally {
      if (seq === sessionsSeqRef.current) setSessionsLoading(false)
    }
  }, [runtimeFetch])

  useEffect(() => {
    if (!autoFetch) return
    void Promise.all([loadPermissionMatrix(), loadMembersDirectory(), loadAccountSessions()])
  }, [autoFetch, loadPermissionMatrix, loadMembersDirectory, loadAccountSessions])

  const handleRemoveMember = useCallback(
    async (member: RemovableMemberRecord, stepUpCode?: string) => {
      if (!runtimeFetch) throw new Error(copy.memberRevocation.removeFailedAlert)
      const res = await runtimeFetch(`/api/members/${encodeURIComponent(member.targetId)}`, {
        method: 'DELETE',
        ...(stepUpCode
          ? { headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ stepUpCode }) }
          : { headers: { Accept: 'application/json' } }),
      })

      if (stepUpCode && (res.status === 401 || res.status === 429)) {
        throw new Error(stepUpCopy(locale).codeRejectedError)
      }

      if (res.status === 403) {
        setSnapshot((prev) => ({
          ...prev,
          membersPermissionDenied: true,
        }))
        return
      }

      if (!res.ok) {
        // 绝不伪造已移除：抛出本地化安全错误供原生 <dialog> 内 role="alert" 就地展示并保留原成员行
        throw new Error(copy.memberRevocation.removeFailedAlert)
      }

      const rawBody: unknown = res.status === 204 ? null : await res.json().catch(() => null)
      const receipt = buildRemovedMemberReceipt(rawBody, member)
      setSnapshot((prev) => ({
        ...prev,
        members: prev.members.filter((m) => m.code !== member.code),
      }))
      setRemovedReceipt(receipt)
    },
    [copy.memberRevocation.removeFailedAlert, locale, runtimeFetch],
  )

  const handleRevokeSingleSession = useCallback(
    async (session: AccountSessionRecord) => {
      if (!canRevokeAccountSession(session)) return
      setSessionsActionError(null)
      if (!runtimeFetch) {
        setSessionsActionError(copy.accountSessions.actionErrorFallback)
        throw new Error(copy.accountSessions.actionErrorFallback)
      }

      const res = await runtimeFetch(`/api/account/sessions/${encodeURIComponent(session.targetId)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      })

      if (!res.ok) {
        setSessionsActionError(copy.accountSessions.actionErrorFallback)
        throw new Error(copy.accountSessions.actionErrorFallback)
      }

      const label = session.deviceLabel.trim() || copy.accountSessions.unknownDeviceLabel
      setSnapshot((prev) => ({
        ...prev,
        sessions: revokeSingleAccountSession(prev.sessions, session.code),
      }))
      setSignOutReceipt({
        kind: 'single',
        deviceLabel: label,
        sessionCode: session.code,
        revokedCount: 1,
      })
    },
    [copy.accountSessions.actionErrorFallback, copy.accountSessions.unknownDeviceLabel, runtimeFetch],
  )

  const handleRevokeAllOtherSessions = useCallback(async () => {
    setSessionsActionError(null)
    const targets = snapshotRef.current.sessions.filter((s) => canRevokeAccountSession(s))
    if (targets.length === 0) return
    if (!runtimeFetch) {
      setSessionsActionError(copy.accountSessions.actionErrorFallback)
      throw new Error(copy.accountSessions.actionErrorFallback)
    }

    const revokedCodes = new Set<string>()
    let failed = false

    for (const target of targets) {
      const res = await runtimeFetch(`/api/account/sessions/${encodeURIComponent(target.targetId)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      })
      if (res.ok) {
        revokedCodes.add(target.code)
      } else {
        failed = true
      }
    }

    if (revokedCodes.size > 0) {
      setSnapshot((prev) => ({
        ...prev,
        sessions: revokeAccountSessionsByCodes(prev.sessions, revokedCodes),
      }))
    }

    if (failed) {
      setSessionsActionError(copy.accountSessions.actionErrorFallback)
      throw new Error(copy.accountSessions.actionErrorFallback)
    }

    setSignOutReceipt({
      kind: 'all_others',
      deviceLabel: '',
      sessionCode: '',
      revokedCount: revokedCodes.size,
    })
  }, [copy.accountSessions.actionErrorFallback, runtimeFetch])

  return (
    <div data-workbench="roles-devices-security" className="w-full min-w-0 space-y-6">
      <PermissionsMatrixPanel
        copy={copy}
        matrixSource={snapshot.matrixSource}
        rows={snapshot.matrixRows}
        loadError={matrixLoadError}
        onRetry={() => {
          void loadPermissionMatrix()
        }}
      />

      <MemberSessionRevocationPanel
        locale={locale}
        copy={copy}
        backendConnected={snapshot.membersBackendConnected}
        permissionDenied={snapshot.membersPermissionDenied}
        actorRole={snapshot.actorRole}
        members={snapshot.members}
        loading={membersLoading}
        loadError={membersLoadError}
        removedReceipt={removedReceipt}
        onDismissReceipt={() => setRemovedReceipt(null)}
        onRetry={() => {
          void loadMembersDirectory()
        }}
        stepUpRequired={stepUpRequired}
        onRemoveMember={handleRemoveMember}
      />

      <AccountSessionsEventsPanel
        locale={locale}
        copy={copy}
        backendConnected={snapshot.sessionsBackendConnected}
        sessions={snapshot.sessions}
        loginEvents={snapshot.loginEvents}
        loading={sessionsLoading}
        loadError={sessionsLoadError}
        actionError={sessionsActionError}
        signOutReceipt={signOutReceipt}
        onDismissReceipt={() => setSignOutReceipt(null)}
        onRetry={() => {
          void loadAccountSessions()
        }}
        onRevokeSingle={handleRevokeSingleSession}
        onRevokeAllOthers={handleRevokeAllOtherSessions}
      />
    </div>
  )
}
