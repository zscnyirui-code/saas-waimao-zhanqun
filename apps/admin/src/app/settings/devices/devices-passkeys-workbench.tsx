'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '@/components/ui/toast-viewport'
import { ActiveSessionsPanel } from './active-sessions-panel'
import {
  buildDefaultDevicesSnapshot,
  canRevokeDeviceSession,
  type DeviceSessionRecord,
  type DevicesPasskeysSnapshot,
  isValidBase64Url,
  normalizePasskeysPayload,
  normalizeSessionsPayload,
  type PasskeyCapabilityState,
  type PasskeyCredentialRecord,
  parseUserAgentSummary,
  revokeAllOtherSessionsFromList,
  revokeSingleSessionFromList,
} from './devices-passkeys-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { PasskeysPanel } from './passkeys-panel'

export interface DevicesPasskeysWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: DevicesPasskeysSnapshot
  readonly autoFetch?: boolean
  readonly passkeyCapabilityOverride?: PasskeyCapabilityState
}

interface WebAuthnSignalStatic {
  readonly signalAllAcceptedCredentials?: (options: {
    readonly rpId: string
    readonly userId: string
    readonly allAcceptedCredentialIds: readonly string[]
  }) => Promise<void>
}

/**
 * 遵循 MWG passkey-management：被动向密码管理器同步当前账号可用凭据列表；
 * 仅使用服务端下发 rpId（绝不读取 window.location.hostname），校验无填充 Base64URL，异常仅 console.warn 绝不打断界面。
 */
async function syncAcceptedPasskeysSignal(
  rpId: string | null,
  accountUserId: string | null,
  registeredItems: readonly PasskeyCredentialRecord[],
): Promise<void> {
  if (typeof window === 'undefined') return
  const pk = (window as unknown as { PublicKeyCredential?: WebAuthnSignalStatic }).PublicKeyCredential
  if (!pk || typeof pk.signalAllAcceptedCredentials !== 'function') return

  const acceptedIds = registeredItems.map((item) => item.credentialId)
  if (!rpId || !isValidBase64Url(accountUserId) || !acceptedIds.every((id) => isValidBase64Url(id))) {
    return
  }

  try {
    await pk.signalAllAcceptedCredentials({
      rpId,
      userId: accountUserId,
      allAcceptedCredentialIds: acceptedIds,
    })
  } catch (err) {
    console.warn('SignalAllAcceptedCredentials sync warning:', err)
  }
}

export function DevicesPasskeysWorkbench({ locale, initialSnapshot, autoFetch = true, passkeyCapabilityOverride }: DevicesPasskeysWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const [snapshot, setSnapshot] = useState<DevicesPasskeysSnapshot>(() => initialSnapshot ?? buildDefaultDevicesSnapshot())
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [sessionsLoadError, setSessionsLoadError] = useState(false)
  const [sessionsReceipt, setSessionsReceipt] = useState<string | null>(null)
  const [sessionsActionError, setSessionsActionError] = useState<string | null>(null)

  const [passkeysLoadError, setPasskeysLoadError] = useState(false)
  const [passkeysReceipt, setPasskeysReceipt] = useState<string | null>(null)
  const [passkeysRegisterNotice, setPasskeysRegisterNotice] = useState<string | null>(null)

  const sessionsReqSeqRef = useRef(0)
  const passkeysReqSeqRef = useRef(0)
  const snapshotRef = useRef<DevicesPasskeysSnapshot>(snapshot)
  snapshotRef.current = snapshot
  const currentSessionRef = useRef<DeviceSessionRecord | undefined>(snapshot.sessions[0])
  currentSessionRef.current = snapshot.sessions.find((s) => s.isCurrent) ?? snapshot.sessions[0]

  // 用当前浏览器真实 User-Agent 充实默认本机会话摘要（零网络、零虚构其他设备）
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.userAgent) return
    const ua = parseUserAgentSummary(navigator.userAgent)
    setSnapshot((prev) => {
      if (prev.sessionsBackendConnected) return prev
      return {
        ...prev,
        sessions: prev.sessions.map((item) =>
          item.isCurrent
            ? {
                ...item,
                browser: ua.browser,
                os: ua.os,
                formFactor: ua.formFactor,
              }
            : item,
        ),
      }
    })
  }, [])

  const loadSessions = useCallback(async () => {
    if (!runtimeFetch) return
    sessionsReqSeqRef.current += 1
    const seq = sessionsReqSeqRef.current
    setSessionsLoading(true)
    setSessionsLoadError(false)

    try {
      const res = await runtimeFetch('/api/auth/sessions', { method: 'GET', cache: 'no-store' })
      if (seq !== sessionsReqSeqRef.current) return

      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({ ...prev, sessionsBackendConnected: false }))
        setSessionsLoadError(false)
        return
      }
      if (!res.ok) {
        setSessionsLoadError(true)
        return
      }

      const parsed = normalizeSessionsPayload(await res.json(), currentSessionRef.current)
      if (seq !== sessionsReqSeqRef.current) return
      if (!parsed.ok) {
        setSessionsLoadError(true)
        return
      }

      setSnapshot((prev) => ({
        ...prev,
        sessionsBackendConnected: true,
        sessions: parsed.sessions,
      }))
      setSessionsLoadError(false)
    } catch {
      if (seq !== sessionsReqSeqRef.current) return
      setSessionsLoadError(true)
    } finally {
      if (seq === sessionsReqSeqRef.current) {
        setSessionsLoading(false)
      }
    }
  }, [runtimeFetch])

  const loadPasskeys = useCallback(async () => {
    if (!runtimeFetch) return
    passkeysReqSeqRef.current += 1
    const seq = passkeysReqSeqRef.current
    setPasskeysLoadError(false)

    try {
      const res = await runtimeFetch('/api/auth/passkeys', { method: 'GET', cache: 'no-store' })
      if (seq !== passkeysReqSeqRef.current) return

      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({
          ...prev,
          passkeysBackendConnected: false,
          passkeys: [],
        }))
        setPasskeysLoadError(false)
        return
      }
      if (!res.ok) {
        setPasskeysLoadError(true)
        return
      }

      const parsed = normalizePasskeysPayload(await res.json(), copy.passkeys.fallbackProviderName)
      if (seq !== passkeysReqSeqRef.current) return
      if (!parsed.ok) {
        setPasskeysLoadError(true)
        return
      }

      setSnapshot((prev) => ({
        ...prev,
        passkeysBackendConnected: true,
        rpId: parsed.rpId,
        passkeyUserId: parsed.passkeyUserId,
        passkeys: parsed.passkeys,
      }))
      setPasskeysLoadError(false)
      await syncAcceptedPasskeysSignal(parsed.rpId, parsed.passkeyUserId, parsed.passkeys)
    } catch {
      if (seq !== passkeysReqSeqRef.current) return
      setPasskeysLoadError(true)
    }
  }, [copy.passkeys.fallbackProviderName, runtimeFetch])

  useEffect(() => {
    if (!autoFetch) return
    void loadSessions()
    void loadPasskeys()
  }, [autoFetch, loadSessions, loadPasskeys])

  const handleRevokeSingleSession = useCallback(
    async (target: DeviceSessionRecord) => {
      if (!canRevokeDeviceSession(target)) return
      setSessionsActionError(null)
      setSessionsReceipt(null)

      const res = await fetch(`/api/auth/sessions/${encodeURIComponent(target.targetId)}`, {
        method: 'DELETE',
        headers: typeof window !== 'undefined' ? { Origin: window.location.origin } : undefined,
        cache: 'no-store',
      })

      if (res.status !== 204 && !res.ok) {
        setSessionsActionError(copy.sessions.actionFailedError)
        throw new Error(copy.sessions.actionFailedError)
      }

      setSnapshot((prev) => ({
        ...prev,
        sessions: revokeSingleSessionFromList(prev.sessions, target.code),
      }))
      setSessionsReceipt(copy.sessions.singleRevokeReceipt)
      pushToast({ tone: 'success', message: copy.sessions.singleRevokeReceipt })
    },
    [copy.sessions.actionFailedError, copy.sessions.singleRevokeReceipt, pushToast],
  )

  const handleRevokeAllOtherSessions = useCallback(async () => {
    setSessionsActionError(null)
    setSessionsReceipt(null)

    const res = await fetch('/api/auth/sessions?scope=others', {
      method: 'DELETE',
      headers: typeof window !== 'undefined' ? { Origin: window.location.origin } : undefined,
      cache: 'no-store',
    })

    if (res.status !== 204 && !res.ok) {
      setSessionsActionError(copy.sessions.actionFailedError)
      throw new Error(copy.sessions.actionFailedError)
    }

    setSnapshot((prev) => ({
      ...prev,
      sessions: revokeAllOtherSessionsFromList(prev.sessions),
    }))
    setSessionsReceipt(copy.sessions.allOthersRevokeReceipt)
    pushToast({ tone: 'success', message: copy.sessions.allOthersRevokeReceipt })
  }, [copy.sessions.actionFailedError, copy.sessions.allOthersRevokeReceipt, pushToast])

  const handleRegisterPasskey = useCallback(async () => {
    setPasskeysRegisterNotice(null)
    setPasskeysReceipt(null)

    try {
      const res = await fetch('/api/auth/passkeys/register/options', {
        method: 'POST',
        headers: typeof window !== 'undefined' ? { 'Content-Type': 'application/json', Origin: window.location.origin } : undefined,
        cache: 'no-store',
      })
      if (res.status === 404 || res.status === 501 || !res.ok) {
        setPasskeysRegisterNotice(copy.passkeys.registerPendingFeedback)
        return
      }
      await loadPasskeys()
    } catch {
      setPasskeysRegisterNotice(copy.passkeys.registerPendingFeedback)
    }
  }, [copy.passkeys.registerPendingFeedback, loadPasskeys])

  const handleDeletePasskey = useCallback(
    async (targetItem: PasskeyCredentialRecord) => {
      setPasskeysReceipt(null)
      const res = await fetch(`/api/auth/passkeys/${encodeURIComponent(targetItem.credentialId)}`, {
        method: 'DELETE',
        headers: typeof window !== 'undefined' ? { Origin: window.location.origin } : undefined,
        cache: 'no-store',
      })

      if (res.status !== 204 && !res.ok) {
        throw new Error(copy.passkeys.loadErrorBody)
      }

      const currentSnap = snapshotRef.current
      const remaining = currentSnap.passkeys.filter((item) => item.code !== targetItem.code)

      setSnapshot((prev) => ({
        ...prev,
        passkeys: prev.passkeys.filter((item) => item.code !== targetItem.code),
      }))

      await syncAcceptedPasskeysSignal(currentSnap.rpId, currentSnap.passkeyUserId, remaining)
      setPasskeysReceipt(copy.passkeys.deleteReceipt)
      pushToast({ tone: 'info', message: copy.passkeys.deleteReceipt })
    },
    [copy.passkeys.deleteReceipt, copy.passkeys.loadErrorBody, pushToast],
  )

  return (
    <div data-workbench="devices-passkeys" className="space-y-6">
      <ActiveSessionsPanel
        locale={locale}
        copy={copy}
        sessions={snapshot.sessions}
        backendConnected={snapshot.sessionsBackendConnected}
        loading={sessionsLoading}
        loadError={sessionsLoadError}
        receiptMessage={sessionsReceipt}
        actionError={sessionsActionError}
        onRetry={() => void loadSessions()}
        onRevokeSingle={handleRevokeSingleSession}
        onRevokeAllOthers={handleRevokeAllOtherSessions}
      />

      <PasskeysPanel
        locale={locale}
        copy={copy}
        passkeys={snapshot.passkeys}
        backendConnected={snapshot.passkeysBackendConnected}
        capabilityOverride={passkeyCapabilityOverride}
        loadError={passkeysLoadError}
        receiptMessage={passkeysReceipt}
        registerNotice={passkeysRegisterNotice}
        onRetry={() => void loadPasskeys()}
        onRegisterPasskey={handleRegisterPasskey}
        onDeletePasskey={handleDeletePasskey}
      />
    </div>
  )
}
