'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '@/components/ui/toast-viewport'
import { DiagnosticsTicketSection, type TicketSubmitOutcome } from './diagnostics-ticket-section'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildDefaultSecurityWorkspaceSnapshot,
  buildSanitizedDiagnosticSnapshot,
  canDirectlyRevokeSession,
  type DiagnosticProbeStatus,
  type DiagnosticSnapshot,
  decodeBase64UrlToUint8Array,
  encodeArrayBufferToBase64Url,
  isValidBase64Url,
  makeShortRefCode,
  normalizePasskeysPayload,
  normalizeSessionsPayload,
  normalizeSinglePasskeyRecord,
  parseUserAgentSummary,
  revokeAllOtherSessionsFromList,
  revokeSingleSessionFromList,
  type SecurityPasskeyRecord,
  type SecuritySessionRecord,
  type SecurityWorkspaceSnapshot,
  type TicketCategory,
  type TicketSeverity,
  type WebAuthnCapabilityState,
} from './security-diagnostics-model'
import { SessionsPasskeysSection } from './sessions-passkeys-section'

export interface SecurityDiagnosticsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: SecurityWorkspaceSnapshot
  readonly autoFetch?: boolean
  readonly webauthnCapabilityOverride?: WebAuthnCapabilityState
  readonly onCurrentSessionSignOutRedirect?: () => void
}

interface WebAuthnPublicKeyGlobal {
  readonly getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>
  readonly isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>
  readonly signalAllAcceptedCredentials?: (options: {
    readonly rpId: string
    readonly userId: string
    readonly allAcceptedCredentialIds: readonly string[]
  }) => Promise<void>
}

interface CreatedPublicKeyLike {
  readonly id?: string
  readonly type?: string
  readonly response?: {
    readonly clientDataJSON?: ArrayBuffer
    readonly attestationObject?: ArrayBuffer
    readonly getTransports?: () => readonly string[]
  }
}

function readWindowPublicKey(): WebAuthnPublicKeyGlobal | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { PublicKeyCredential?: WebAuthnPublicKeyGlobal }).PublicKeyCredential
}

function resolveInitialCapability(override?: WebAuthnCapabilityState): WebAuthnCapabilityState {
  if (override) return override
  if (typeof window === 'undefined') return 'checking'
  return readWindowPublicKey() ? 'checking' : 'unsupported'
}

function mapStatusToProbe(status: number): DiagnosticProbeStatus {
  if (status >= 200 && status < 300) return 'ready'
  if (status === 403) return 'forbidden'
  if (status === 404 || status === 501) return 'unconfigured'
  return 'degraded'
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

async function syncSignalAcceptedKeys(rpId: string | null, userId: string | null, items: readonly SecurityPasskeyRecord[]): Promise<void> {
  const pk = readWindowPublicKey()
  if (!pk || typeof pk.signalAllAcceptedCredentials !== 'function') return
  const ids = items.map((item) => item.credentialId)
  if (!rpId || !isValidBase64Url(userId) || !ids.every((id) => isValidBase64Url(id))) return
  try {
    await pk.signalAllAcceptedCredentials({
      rpId,
      userId,
      allAcceptedCredentialIds: ids,
    })
  } catch {
    // 被动信号同步失败不阻断主界面交互
  }
}

export function SecurityDiagnosticsWorkbench({
  locale,
  initialSnapshot,
  autoFetch = true,
  webauthnCapabilityOverride,
  onCurrentSessionSignOutRedirect,
}: SecurityDiagnosticsWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()

  const [snapshot, setSnapshot] = useState<SecurityWorkspaceSnapshot>(() => initialSnapshot ?? buildDefaultSecurityWorkspaceSnapshot())
  const [capability, setCapability] = useState<WebAuthnCapabilityState>(() => resolveInitialCapability(webauthnCapabilityOverride))

  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [sessionsLoadError, setSessionsLoadError] = useState(false)
  const [sessionsReceipt, setSessionsReceipt] = useState<string | null>(null)
  const [sessionsActionError, setSessionsActionError] = useState<string | null>(null)

  const [passkeysLoadError, setPasskeysLoadError] = useState(false)
  const [passkeysReceipt, setPasskeysReceipt] = useState<string | null>(null)
  const [passkeysNotice, setPasskeysNotice] = useState<string | null>(null)

  const [runningDiagnostics, setRunningDiagnostics] = useState(false)
  const [diagnosticSnapshot, setDiagnosticSnapshot] = useState<DiagnosticSnapshot | null>(null)

  const sessionsSeqRef = useRef(0)
  const passkeysSeqRef = useRef(0)
  const diagInFlightRef = useRef(false)
  const prevInitialSnapshotRef = useRef<SecurityWorkspaceSnapshot | undefined>(initialSnapshot)
  const snapshotRef = useRef<SecurityWorkspaceSnapshot>(snapshot)
  snapshotRef.current = snapshot
  const currentSessionRef = useRef<SecuritySessionRecord | undefined>(snapshot.sessions[0])
  currentSessionRef.current = snapshot.sessions.find((s) => s.isCurrent) ?? snapshot.sessions[0]

  // 使用本机真实浏览器 User-Agent 充实当前会话显示（零虚构额外设备）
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

  // WebAuthn 浏览器公钥认证能力探测
  useEffect(() => {
    if (webauthnCapabilityOverride) {
      setCapability(webauthnCapabilityOverride)
      return
    }
    if (typeof window === 'undefined') return
    const pk = readWindowPublicKey()
    if (!pk) {
      setCapability('unsupported')
      return
    }

    let cancelled = false
    setCapability('checking')
    const detect = async () => {
      try {
        if (typeof pk.getClientCapabilities === 'function') {
          const caps = await pk.getClientCapabilities()
          if (cancelled) return
          const supported =
            caps && typeof caps === 'object' ? caps.passkeyPlatformAuthenticator !== false && caps.userVerifyingPlatformAuthenticator !== false : true
          setCapability(supported ? 'supported' : 'unsupported')
          return
        }
        if (typeof pk.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
          const available = await pk.isUserVerifyingPlatformAuthenticatorAvailable()
          if (!cancelled) setCapability(available ? 'supported' : 'unsupported')
          return
        }
        if (!cancelled) setCapability('supported')
      } catch {
        if (!cancelled) setCapability('unsupported')
      }
    }

    void detect()
    return () => {
      cancelled = true
    }
  }, [webauthnCapabilityOverride])

  const loadSessions = useCallback(async () => {
    const activeFetch = typeof fetch === 'function' ? fetch : undefined
    if (!activeFetch) return
    sessionsSeqRef.current += 1
    const seq = sessionsSeqRef.current
    setSessionsLoading(true)
    setSessionsLoadError(false)

    try {
      const res = await activeFetch('/api/auth/sessions', { method: 'GET', cache: 'no-store' })
      if (seq !== sessionsSeqRef.current) return

      if (res.status === 403) {
        setSnapshot((prev) => ({ ...prev, readOnly: true }))
        setSessionsLoadError(false)
        return
      }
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
      if (seq !== sessionsSeqRef.current) return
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
      if (seq !== sessionsSeqRef.current) return
      setSessionsLoadError(true)
    } finally {
      if (seq === sessionsSeqRef.current) {
        setSessionsLoading(false)
      }
    }
  }, [])

  const loadPasskeys = useCallback(async () => {
    const activeFetch = typeof fetch === 'function' ? fetch : undefined
    if (!activeFetch) return
    passkeysSeqRef.current += 1
    const seq = passkeysSeqRef.current
    setPasskeysLoadError(false)

    try {
      const res = await activeFetch('/api/auth/passkeys', { method: 'GET', cache: 'no-store' })
      if (seq !== passkeysSeqRef.current) return

      if (res.status === 403) {
        setSnapshot((prev) => ({ ...prev, readOnly: true }))
        setPasskeysLoadError(false)
        return
      }
      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({
          ...prev,
          webauthnBackendConnected: false,
          registeredKeys: [],
        }))
        setPasskeysLoadError(false)
        return
      }
      if (!res.ok) {
        setPasskeysLoadError(true)
        return
      }

      const parsed = normalizePasskeysPayload(await res.json(), copy.webauthn.fallbackProviderName)
      if (seq !== passkeysSeqRef.current) return
      if (!parsed.ok) {
        setPasskeysLoadError(true)
        return
      }

      setSnapshot((prev) => ({
        ...prev,
        webauthnBackendConnected: true,
        rpId: parsed.rpId,
        webauthnUserId: parsed.webauthnUserId,
        registeredKeys: parsed.registeredKeys,
      }))
      setPasskeysLoadError(false)
      await syncSignalAcceptedKeys(parsed.rpId, parsed.webauthnUserId, parsed.registeredKeys)
    } catch {
      if (seq !== passkeysSeqRef.current) return
      setPasskeysLoadError(true)
    }
  }, [copy.webauthn.fallbackProviderName])

  useEffect(() => {
    if (prevInitialSnapshotRef.current !== initialSnapshot) {
      prevInitialSnapshotRef.current = initialSnapshot
      const nextBase = initialSnapshot ?? buildDefaultSecurityWorkspaceSnapshot()
      snapshotRef.current = nextBase
      setSnapshot(nextBase)
      if (autoFetch) {
        void loadSessions()
        void loadPasskeys()
      }
      return
    }
    if (!autoFetch) return
    void loadSessions()
    void loadPasskeys()
  }, [autoFetch, initialSnapshot, loadSessions, loadPasskeys])

  const handleRevokeSingleSession = useCallback(
    async (target: SecuritySessionRecord) => {
      if (!canDirectlyRevokeSession(target) || snapshotRef.current.readOnly) return
      setSessionsActionError(null)
      setSessionsReceipt(null)

      const res = await fetch(`/api/auth/sessions/${encodeURIComponent(target.targetId)}`, {
        method: 'DELETE',
        headers: typeof window !== 'undefined' ? { Origin: window.location.origin } : undefined,
        cache: 'no-store',
      })

      if (res.status === 403) {
        setSnapshot((prev) => ({ ...prev, readOnly: true }))
        throw new Error(copy.readOnlyNoticeTitle)
      }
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
    [copy.readOnlyNoticeTitle, copy.sessions.actionFailedError, copy.sessions.singleRevokeReceipt, pushToast],
  )

  const handleRevokeAllOtherSessions = useCallback(async () => {
    if (snapshotRef.current.readOnly) return
    setSessionsActionError(null)
    setSessionsReceipt(null)

    const res = await fetch('/api/auth/sessions?scope=others', {
      method: 'DELETE',
      headers: typeof window !== 'undefined' ? { Origin: window.location.origin } : undefined,
      cache: 'no-store',
    })

    if (res.status === 403) {
      setSnapshot((prev) => ({ ...prev, readOnly: true }))
      throw new Error(copy.readOnlyNoticeTitle)
    }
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
  }, [copy.readOnlyNoticeTitle, copy.sessions.actionFailedError, copy.sessions.allOthersRevokeReceipt, pushToast])

  const handleRevokeCurrentSession = useCallback(async () => {
    setSessionsActionError(null)
    const res = await fetch('/api/auth/sessions/current', {
      method: 'DELETE',
      headers: typeof window !== 'undefined' ? { Origin: window.location.origin } : undefined,
      cache: 'no-store',
    })

    if (res.status !== 204 && res.status !== 404 && !res.ok) {
      setSessionsActionError(copy.sessions.actionFailedError)
      throw new Error(copy.sessions.actionFailedError)
    }

    if (onCurrentSessionSignOutRedirect) {
      onCurrentSessionSignOutRedirect()
      return
    }
    if (typeof window !== 'undefined') {
      window.location.assign('/login')
    }
  }, [copy.sessions.actionFailedError, onCurrentSessionSignOutRedirect])

  const handleRegisterPasskey = useCallback(
    async (nickname: string): Promise<boolean> => {
      if (snapshotRef.current.readOnly) return false
      setPasskeysNotice(null)
      setPasskeysReceipt(null)

      try {
        const optRes = await fetch('/api/auth/passkeys/register/options', {
          method: 'POST',
          headers: typeof window !== 'undefined' ? { 'Content-Type': 'application/json', Origin: window.location.origin } : undefined,
          body: JSON.stringify({ nickname }),
          cache: 'no-store',
        })

        if (optRes.status === 403) {
          setSnapshot((prev) => ({ ...prev, readOnly: true }))
          return false
        }
        if (optRes.status === 404 || optRes.status === 501 || optRes.status === 503 || !optRes.ok) {
          setPasskeysNotice(copy.webauthn.registerDegradedNotice)
          return false
        }

        const rawOpts: unknown = await optRes.json()
        if (!isPlainRecord(rawOpts) || typeof navigator === 'undefined' || typeof navigator.credentials?.create !== 'function') {
          setPasskeysNotice(copy.webauthn.unsupportedNoticeTitle)
          return false
        }

        const challengeStr = typeof rawOpts.challenge === 'string' ? rawOpts.challenge : ''
        const rpObj = isPlainRecord(rawOpts.rp) ? rawOpts.rp : { name: 'Merchant Admin' }
        const userObj = isPlainRecord(rawOpts.user) ? rawOpts.user : { id: 'local_user', name: 'merchant', displayName: 'Merchant' }
        const userIdStr = typeof userObj.id === 'string' ? userObj.id : 'local_user'

        let created: CreatedPublicKeyLike | null = null
        try {
          created = (await navigator.credentials.create({
            publicKey: {
              challenge: decodeBase64UrlToUint8Array(challengeStr) as BufferSource,
              rp: {
                id: typeof rpObj.id === 'string' ? rpObj.id : undefined,
                name: typeof rpObj.name === 'string' ? rpObj.name : 'Merchant Admin',
              },
              user: {
                id: decodeBase64UrlToUint8Array(userIdStr) as BufferSource,
                name: typeof userObj.name === 'string' ? userObj.name : 'merchant',
                displayName: typeof userObj.displayName === 'string' ? userObj.displayName : 'Merchant',
              },
              pubKeyCredParams: [
                { type: 'public-key', alg: -7 },
                { type: 'public-key', alg: -257 },
              ],
            },
          })) as CreatedPublicKeyLike | null
        } catch (credErr) {
          const errName = credErr instanceof Error ? credErr.name : ''
          if (errName === 'NotAllowedError' || errName === 'AbortError') {
            setPasskeysNotice(copy.webauthn.registerCancelledNotice)
            return false
          }
          setPasskeysNotice(copy.webauthn.registerDegradedNotice)
          return false
        }

        if (!created || typeof created.id !== 'string' || !created.id) {
          setPasskeysNotice(copy.webauthn.registerCancelledNotice)
          return false
        }

        const verifyRes = await fetch('/api/auth/passkeys/register/verify', {
          method: 'POST',
          headers: typeof window !== 'undefined' ? { 'Content-Type': 'application/json', Origin: window.location.origin } : undefined,
          body: JSON.stringify({
            nickname,
            credential: {
              id: created.id,
              type: created.type ?? 'public-key',
              clientDataJSON: encodeArrayBufferToBase64Url(created.response?.clientDataJSON),
              attestationObject: encodeArrayBufferToBase64Url(created.response?.attestationObject),
              transports: typeof created.response?.getTransports === 'function' ? created.response.getTransports() : [],
            },
          }),
          cache: 'no-store',
        })

        if (verifyRes.status === 403) {
          setSnapshot((prev) => ({ ...prev, readOnly: true }))
          return false
        }
        if (!verifyRes.ok) {
          setPasskeysNotice(copy.webauthn.registerDegradedNotice)
          return false
        }

        const verifyBody: unknown = await verifyRes.json()
        const candidateRecord = isPlainRecord(verifyBody) ? (verifyBody.passkey ?? verifyBody.credential ?? verifyBody) : null
        const normalizedNew = normalizeSinglePasskeyRecord(candidateRecord, copy.webauthn.fallbackProviderName, snapshotRef.current.registeredKeys.length + 1)

        if (normalizedNew) {
          const updatedList = [...snapshotRef.current.registeredKeys, normalizedNew]
          setSnapshot((prev) => ({
            ...prev,
            webauthnBackendConnected: true,
            registeredKeys: [...prev.registeredKeys, normalizedNew],
          }))
          await syncSignalAcceptedKeys(snapshotRef.current.rpId, snapshotRef.current.webauthnUserId, updatedList)
        } else {
          await loadPasskeys()
        }

        setPasskeysReceipt(copy.webauthn.registerSuccessReceipt)
        pushToast({ tone: 'success', message: copy.webauthn.registerSuccessReceipt })
        return true
      } catch {
        setPasskeysNotice(copy.webauthn.registerDegradedNotice)
        return false
      }
    },
    [
      copy.webauthn.fallbackProviderName,
      copy.webauthn.registerCancelledNotice,
      copy.webauthn.registerDegradedNotice,
      copy.webauthn.registerSuccessReceipt,
      copy.webauthn.unsupportedNoticeTitle,
      loadPasskeys,
      pushToast,
    ],
  )

  const handleDeletePasskey = useCallback(
    async (target: SecurityPasskeyRecord) => {
      if (snapshotRef.current.readOnly) return
      setPasskeysReceipt(null)

      const res = await fetch(`/api/auth/passkeys/${encodeURIComponent(target.credentialId)}`, {
        method: 'DELETE',
        headers: typeof window !== 'undefined' ? { Origin: window.location.origin } : undefined,
        cache: 'no-store',
      })

      if (res.status === 403) {
        setSnapshot((prev) => ({ ...prev, readOnly: true }))
        throw new Error(copy.readOnlyNoticeTitle)
      }
      if (res.status !== 204 && !res.ok) {
        throw new Error(copy.webauthn.loadErrorBody)
      }

      const currentSnap = snapshotRef.current
      const remaining = currentSnap.registeredKeys.filter((item) => item.code !== target.code)
      setSnapshot((prev) => ({
        ...prev,
        registeredKeys: prev.registeredKeys.filter((item) => item.code !== target.code),
      }))

      await syncSignalAcceptedKeys(currentSnap.rpId, currentSnap.webauthnUserId, remaining)
      setPasskeysReceipt(copy.webauthn.deleteReceipt)
      pushToast({ tone: 'info', message: copy.webauthn.deleteReceipt })
    },
    [copy.readOnlyNoticeTitle, copy.webauthn.deleteReceipt, copy.webauthn.loadErrorBody, pushToast],
  )

  const handleRunDiagnostics = useCallback(async () => {
    if (diagInFlightRef.current) return
    diagInFlightRef.current = true
    setRunningDiagnostics(true)

    try {
      let healthStatus: DiagnosticProbeStatus = 'unreachable'
      let healthLatencyMs: number | null = null
      let domainsStatus: DiagnosticProbeStatus = 'unconfigured'
      let boundDomainCount: number | null = null
      let releasesStatus: DiagnosticProbeStatus = 'unconfigured'
      let rawLatestReleaseId: string | null = null

      const activeFetch = typeof fetch === 'function' ? fetch : undefined
      if (activeFetch) {
        const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
        const [healthOutcome, domainsOutcome, releasesOutcome] = await Promise.allSettled([
          activeFetch('/api/health', { method: 'GET', cache: 'no-store' }),
          activeFetch('/api/site/domains', { method: 'GET', cache: 'no-store' }),
          activeFetch('/api/site/releases', { method: 'GET', cache: 'no-store' }),
        ])
        const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now()

        if (healthOutcome.status === 'fulfilled') {
          healthLatencyMs = Math.max(0, endMs - startMs)
          healthStatus = mapStatusToProbe(healthOutcome.value.status)
        } else {
          healthStatus = 'unreachable'
        }

        if (domainsOutcome.status === 'fulfilled') {
          domainsStatus = mapStatusToProbe(domainsOutcome.value.status)
          if (domainsOutcome.value.ok) {
            try {
              const rawDomains: unknown = await domainsOutcome.value.json()
              if (isPlainRecord(rawDomains)) {
                const arr = Array.isArray(rawDomains.domains) ? rawDomains.domains : Array.isArray(rawDomains.items) ? rawDomains.items : null
                if (arr) boundDomainCount = arr.length
              }
            } catch {
              boundDomainCount = null
            }
          }
        } else {
          domainsStatus = 'unreachable'
        }

        if (releasesOutcome.status === 'fulfilled') {
          releasesStatus = mapStatusToProbe(releasesOutcome.value.status)
          if (releasesOutcome.value.ok) {
            try {
              const rawReleases: unknown = await releasesOutcome.value.json()
              if (isPlainRecord(rawReleases)) {
                const arr = Array.isArray(rawReleases.releases) ? rawReleases.releases : Array.isArray(rawReleases.items) ? rawReleases.items : null
                const first = arr && arr.length > 0 && isPlainRecord(arr[0]) ? arr[0] : null
                if (first && typeof first.id === 'string' && first.id.trim()) {
                  rawLatestReleaseId = first.id.trim()
                }
              }
            } catch {
              rawLatestReleaseId = null
            }
          }
        } else {
          releasesStatus = 'unreachable'
        }
      }

      const currentSnap = snapshotRef.current
      const nextDiag = buildSanitizedDiagnosticSnapshot({
        accountRef: currentSnap.accountRef,
        workspaceRef: currentSnap.workspaceRef,
        activeSessionCount: currentSnap.sessions.length,
        readOnlyRole: currentSnap.readOnly,
        webauthnCapability: capability,
        healthStatus,
        healthLatencyMs,
        domainsStatus,
        boundDomainCount,
        releasesStatus,
        rawLatestReleaseId,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        locale,
        online: typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true,
      })

      setDiagnosticSnapshot(nextDiag)
    } finally {
      diagInFlightRef.current = false
      setRunningDiagnostics(false)
    }
  }, [capability, locale])

  const handleSubmitTicket = useCallback(
    async (payload: {
      readonly category: TicketCategory
      readonly priority: TicketSeverity
      readonly subject: string
      readonly body: string
      readonly idempotencyKey: string
      readonly attachedSnapshotCode: string | null
    }): Promise<TicketSubmitOutcome> => {
      const activeFetch = typeof fetch === 'function' ? fetch : undefined
      if (!activeFetch) return { kind: 'error' }

      try {
        const res = await activeFetch('/api/support/tickets', {
          method: 'POST',
          headers:
            typeof window !== 'undefined' ? { 'Content-Type': 'application/json', Origin: window.location.origin } : { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            category: payload.category,
            priority: payload.priority,
            subject: payload.subject,
            body: payload.body,
            idempotencyKey: payload.idempotencyKey,
          }),
          cache: 'no-store',
        })

        if (res.status === 403) {
          setSnapshot((prev) => ({ ...prev, readOnly: true }))
          return { kind: 'forbidden' }
        }
        if (res.status === 404 || res.status === 501) {
          return { kind: 'degraded' }
        }
        if (!res.ok) {
          return { kind: 'error' }
        }

        const rawJson: unknown = await res.json()
        const rawTicketId = isPlainRecord(rawJson) && typeof rawJson.id === 'string' && rawJson.id.trim() ? rawJson.id.trim() : payload.idempotencyKey
        const rawStatus = isPlainRecord(rawJson) && typeof rawJson.status === 'string' && rawJson.status.trim() ? rawJson.status.trim() : 'OPEN'
        const ticketCode = makeShortRefCode(rawTicketId, 'TKT')

        pushToast({ tone: 'success', message: `${copy.ticket.receiptTitle} (${ticketCode})` })
        return {
          kind: 'success',
          receipt: {
            ticketCode,
            status: rawStatus,
            attachedSnapshotCode: payload.attachedSnapshotCode,
          },
        }
      } catch {
        return { kind: 'error' }
      }
    },
    [copy.ticket.receiptTitle, pushToast],
  )

  return (
    <div data-workbench="security-diagnostics" className="min-w-0 space-y-6">
      {snapshot.readOnly ? (
        <div
          role="status"
          data-slot="readonly-role-notice"
          className="rounded-[var(--radius-card)] border border-warn/25 bg-warn-soft/60 px-4 py-3.5 text-sm text-ink"
        >
          <p className="font-medium text-warn">{copy.readOnlyNoticeTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.readOnlyNoticeBody}</p>
        </div>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2">
        <SessionsPasskeysSection
          locale={locale}
          copy={copy}
          readOnly={snapshot.readOnly}
          sessions={snapshot.sessions}
          sessionsBackendConnected={snapshot.sessionsBackendConnected}
          sessionsLoading={sessionsLoading}
          sessionsLoadError={sessionsLoadError}
          sessionsReceipt={sessionsReceipt}
          sessionsActionError={sessionsActionError}
          onRetrySessions={() => void loadSessions()}
          onRevokeSingleSession={handleRevokeSingleSession}
          onRevokeAllOtherSessions={handleRevokeAllOtherSessions}
          onRevokeCurrentSession={handleRevokeCurrentSession}
          capability={capability}
          registeredKeys={snapshot.registeredKeys}
          webauthnBackendConnected={snapshot.webauthnBackendConnected}
          passkeysLoadError={passkeysLoadError}
          passkeysReceipt={passkeysReceipt}
          passkeysNotice={passkeysNotice}
          onRetryPasskeys={() => void loadPasskeys()}
          onRegisterPasskey={handleRegisterPasskey}
          onDeletePasskey={handleDeletePasskey}
        />

        <DiagnosticsTicketSection
          locale={locale}
          copy={copy}
          readOnly={snapshot.readOnly}
          runningDiagnostics={runningDiagnostics}
          diagnosticSnapshot={diagnosticSnapshot}
          onRunDiagnostics={handleRunDiagnostics}
          onSubmitTicket={handleSubmitTicket}
        />
      </div>
    </div>
  )
}
