'use client'

// D07 / F03-C8 域名绑定、DNS TXT/CNAME/CAA 核验、KYB T0/T1 门禁与 OX14 二次确认解绑回执工作台。
// 诚实回执守卫：当服务端或 Cloudflare / 公网 DNS 实时探测尚未完成时返回 PENDING_PROBE，绝不伪造已签发 HTTPS。

import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import {
  type ApiDomainCheckPayload,
  type ApiSiteDomainPayload,
  CERTIFICATE_WARNING_DAYS,
  type CustomDomainItem,
  certificateDaysLeft,
  type DetachedDomainReceipt,
  formatUtcTimestamp,
  hydrateCustomDomainItem,
  type KybCaseStatusCode,
  type KybTierLevel,
  resolveKybState,
  type SiteDomainFailureReason,
  type SiteDomainVerificationState,
  validateCustomDomainHostname,
} from './domain-rules'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import cnameEn from './messages-cname.en.json'
import cnameZh from './messages-cname.zh-CN.json'

type DomainsCopy = typeof zhCN
type LoadErrorCode = 'unauthenticated' | 'forbidden' | 'external_unavailable'
type BindFieldErrorKey = 'empty' | 'ip_not_allowed' | 'reserved_suffix' | 'invalid_format' | 'duplicate'
type MutationErrorCode = 'conflict' | 'forbidden' | 'precondition_failed' | 'unauthenticated' | 'external_unavailable'
type VerifyNoticeKind = 'BIND_CREATED' | 'BIND_UPDATED' | 'PENDING_PROBE' | 'PENDING_DNS' | 'ACTIVE'

interface DnsFindings {
  readonly txtFound: boolean
  readonly txtMatched: boolean
  readonly cnameFound: boolean
  readonly cnameMatched: boolean
  readonly lookupFailed: boolean
  readonly txtObserved?: readonly string[]
  readonly cnameObserved?: readonly string[]
}

interface PlatformSite {
  readonly hostname: string
  readonly liveVersion: number | null
}

/** Which record is wrong or missing, what was found there and what is expected. */
function describeDnsFindings(c: DomainsCopy, f: DnsFindings, item: CustomDomainItem | undefined, certificateService: boolean): string {
  if (f.lookupFailed) return c.verify.lookupFailed
  if (f.txtMatched && f.cnameMatched) return certificateService ? c.verify.recordsFoundIssuing : c.verify.recordsFound
  const line = (ok: boolean, found: readonly string[], texts: { ok: string; wrong: string; missing: string }, name: string, expected: string) => {
    if (ok) return texts.ok
    const template = found.length > 0 ? texts.wrong : texts.missing
    return template.replace('{name}', name).replace('{found}', found.join(', ')).replace('{expected}', expected)
  }
  const txt = line(
    f.txtMatched,
    f.txtObserved ?? [],
    { ok: c.verify.txtOk, wrong: c.verify.txtWrong, missing: c.verify.txtMissing },
    item?.txtRecordName ?? '',
    item?.txtRecordValue ?? '',
  )
  const cname = item?.cnameTarget
    ? ` ${line(f.cnameMatched, f.cnameObserved ?? [], { ok: c.verify.cnameOk, wrong: c.verify.cnameWrong, missing: c.verify.cnameMissing }, item.hostname, item.cnameTarget)}`
    : ''
  return `${txt}${cname} ${c.verify.stillUnverified}`
}

type RecordState = 'missing' | 'wrong' | 'right'

function recordState(item: CustomDomainItem, f: DnsFindings | undefined): RecordState {
  if (f && !f.lookupFailed) {
    if (f.txtMatched && f.cnameMatched) return 'right'
    return f.txtFound || f.cnameFound ? 'wrong' : 'missing'
  }
  return item.failureReason === 'DNS_RECORD_MISMATCH' ? 'wrong' : 'missing'
}

/** The last recorded lookup of each domain; adding or removing the domain afterwards makes it void. */
function latestFindings(events: readonly ApiDomainEventPayload[]): Record<string, DnsFindings> {
  const seen = new Set<string>()
  const result: Record<string, DnsFindings> = {}
  for (const ev of events) {
    if (seen.has(ev.hostname)) continue
    seen.add(ev.hostname)
    if (ev.action === 'domain.verify_requested' && ev.findings) result[ev.hostname] = ev.findings as unknown as DnsFindings
  }
  return result
}

type EventTemplateKey =
  | 'bindCreated'
  | 'bindCreatedTxtOnly'
  | 'verifyPendingProbe'
  | 'verifyNotVerified'
  | 'verifyActive'
  | 'verifyFailed'
  | 'unbindCompleted'
  | 'checkTxtOk'
  | 'checkTxtFail'
  | 'checkCnameOk'
  | 'checkCnameFail'
  | 'checkCertOk'
  | 'checkCertFail'
  | 'checkGenericError'

interface LocalizedHealthEvent {
  readonly id: string
  readonly hostname: string
  readonly templateKey: EventTemplateKey
  readonly at: string
}

interface ApiDomainEventPayload {
  readonly id: string
  readonly action: string
  readonly hostname: string
  readonly verificationState: string | null
  readonly findings?: Readonly<Record<string, unknown>> | null
  readonly occurredAt: string
}

export interface SiteDomainsWorkbenchProps {
  readonly locale: string
  readonly mode?: 'live' | 'offline'
  readonly initialDomains?: readonly CustomDomainItem[]
  readonly initialPlatformSite?: PlatformSite | null
  readonly initialKybStatus?: KybCaseStatusCode | null
  /** only the owner may read the verification status, so nobody else asks for it */
  readonly viewerIsOwner?: boolean
  /** for everyone else: whether the server would accept a new domain from them */
  readonly viewerCanBind?: boolean
  /** May verify and unbind (OWNER and ADMIN); others see the list only */
  readonly viewerCanManage?: boolean
  /** whether the server can issue certificates; the list answer keeps it up to date */
  readonly initialCertificateService?: boolean
}

function CertificateExpiry({ c, notAfter }: { c: DomainsCopy; notAfter: string }) {
  const days = certificateDaysLeft(notAfter, new Date())
  const text = days < 0 ? c.list.certExpiredOn : days <= CERTIFICATE_WARNING_DAYS ? c.list.certExpiring : c.list.certValidUntil
  const message = text.replace('{date}', notAfter.slice(0, 10)).replace('{days}', String(days))
  return days > CERTIFICATE_WARNING_DAYS ? (
    <p data-certificate-expiry="ok" className="text-xs leading-relaxed text-ink-muted">
      {message}
    </p>
  ) : (
    <p
      role="alert"
      data-certificate-expiry={days < 0 ? 'expired' : 'soon'}
      className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger"
    >
      {message}
    </p>
  )
}

function resolveCopy(locale: string): DomainsCopy {
  return locale === 'en' ? en : zhCN
}

function classifyHttpError(status: number): LoadErrorCode {
  if (status === 401) return 'unauthenticated'
  if (status === 403) return 'forbidden'
  return 'external_unavailable'
}

function classifyMutationError(status: number): MutationErrorCode {
  if (status === 409) return 'conflict'
  if (status === 401) return 'unauthenticated'
  if (status === 403) return 'forbidden'
  if (status === 412) return 'precondition_failed'
  return 'external_unavailable'
}

function mapStoredEventToTemplate(ev: ApiDomainEventPayload, txtOnly: boolean): EventTemplateKey {
  if (ev.action === 'domain.bind') return txtOnly ? 'bindCreatedTxtOnly' : 'bindCreated'
  if (ev.action === 'domain.unbind') return 'unbindCompleted'
  if (ev.verificationState === 'ACTIVE') return 'verifyActive'
  if (ev.verificationState === 'FAILED') return 'verifyFailed'
  if (ev.action !== 'domain.verify_requested') return 'verifyNotVerified'
  const f = ev.findings as unknown as DnsFindings | null
  if (!f) return 'verifyPendingProbe'
  if (f.lookupFailed) return 'checkGenericError'
  return (f.txtFound || f.cnameFound) && !(f.txtMatched && f.cnameMatched) ? 'verifyFailed' : 'verifyNotVerified'
}

function mapCheckToTemplate(check: ApiDomainCheckPayload): EventTemplateKey {
  if (check.result === 'ERROR') return 'checkGenericError'
  if (check.kind === 'OWNERSHIP_TXT') {
    return check.result === 'PASS' ? 'checkTxtOk' : 'checkTxtFail'
  }
  if (check.kind === 'CNAME') {
    return check.result === 'PASS' ? 'checkCnameOk' : 'checkCnameFail'
  }
  if (check.kind === 'CERTIFICATE') {
    return check.result === 'PASS' ? 'checkCertOk' : 'checkCertFail'
  }
  return check.result === 'PASS' ? 'verifyActive' : 'verifyFailed'
}

function describeFailureReason(c: DomainsCopy, reason: SiteDomainFailureReason | null | undefined): string {
  switch (reason) {
    case 'DNS_RECORD_MISMATCH':
      return c.verify.failReasonMismatch
    case 'CAA_RESTRICTED':
      return c.verify.failReasonCaa
    case 'HOSTNAME_IN_USE':
      return c.verify.failReasonInUse
    case 'CERTIFICATE_FAILED':
      return c.verify.failReasonCert
    case 'SAFE_BROWSING_FLAGGED':
      return c.verify.failReasonSafeBrowsing
    default:
      return c.verify.failReasonOther
  }
}

function describeKybCaseProgress(c: DomainsCopy, status: KybCaseStatusCode | null, kybForbidden: boolean): string {
  if (kybForbidden) return c.kybGate.caseUnavailable
  switch (status) {
    case 'IN_REVIEW':
      return c.kybGate.caseInReview
    case 'NEEDS_INFO':
      return c.kybGate.caseNeedsInfo
    case 'REJECTED':
      return c.kybGate.caseRejected
    default:
      return c.kybGate.caseNotSubmitted
  }
}

export function SiteDomainsWorkbench({
  locale,
  mode = 'live',
  initialDomains = [],
  initialPlatformSite = null,
  initialKybStatus = 'APPROVED',
  viewerIsOwner = true,
  viewerCanBind = false,
  viewerCanManage = true,
  initialCertificateService = false,
}: SiteDomainsWorkbenchProps) {
  const c = resolveCopy(locale)
  const isOfflineMode = mode === 'offline' || typeof globalThis.fetch !== 'function'

  const [loading, setLoading] = useState(!isOfflineMode)
  const [loadErrorCode, setLoadErrorCode] = useState<LoadErrorCode | null>(null)
  const [kybTier, setKybTier] = useState<KybTierLevel>(() => (isOfflineMode ? (initialKybStatus === 'APPROVED' ? 'T1' : 'T0') : 'loading'))
  const [kybCaseStatus, setKybCaseStatus] = useState<KybCaseStatusCode | null>(isOfflineMode ? initialKybStatus : null)
  const [kybForbidden, setKybForbidden] = useState(false)

  const [domains, setDomains] = useState<CustomDomainItem[]>(() => [...initialDomains])
  const [events, setEvents] = useState<LocalizedHealthEvent[]>([])
  const [platformSite, setPlatformSite] = useState<PlatformSite | null>(() => initialPlatformSite ?? null)
  const [findings, setFindings] = useState<Record<string, DnsFindings>>({})
  const [noticeHost, setNoticeHost] = useState('')
  const [certificateService, setCertificateService] = useState(initialCertificateService)

  const [hostInput, setHostInput] = useState('')
  const [isPrimary, setIsPrimary] = useState(false)
  const [identityConfirmed, setIdentityConfirmed] = useState(false)
  const [hostFieldError, setHostFieldError] = useState<BindFieldErrorKey | null>(null)
  const [identityFieldError, setIdentityFieldError] = useState(false)
  const [mutationErrorCode, setMutationErrorCode] = useState<MutationErrorCode | null>(null)
  const [verifyErrorActive, setVerifyErrorActive] = useState(false)
  const [verifyNotice, setVerifyNotice] = useState<VerifyNoticeKind | null>(null)
  const [bindBusy, setBindBusy] = useState(false)
  const [createdWithoutTarget, setCreatedWithoutTarget] = useState(false)
  const [verifyingDomainKey, setVerifyingDomainKey] = useState<string | null>(null)

  const [unbindTarget, setUnbindTarget] = useState<CustomDomainItem | null>(null)
  const [unbindConfirmText, setUnbindConfirmText] = useState('')
  const [unbindErrorKind, setUnbindErrorKind] = useState<'mismatch' | 'request' | null>(null)
  const [unbindBusy, setUnbindBusy] = useState(false)
  const [detachedReceipt, setDetachedReceipt] = useState<DetachedDomainReceipt | null>(null)

  const bindHeadingId = useId()
  const hostInputId = useId()
  const hostHintId = useId()
  const hostErrorId = useId()
  const primaryId = useId()
  const identityId = useId()
  const identityErrorId = useId()
  const unbindTitleId = useId()
  const unbindInputId = useId()
  const unbindErrorId = useId()

  const hostInputRef = useRef<HTMLInputElement | null>(null)
  const identityInputRef = useRef<HTMLInputElement | null>(null)
  const unbindInputRef = useRef<HTMLInputElement | null>(null)
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)
  const detachedReceiptRef = useRef<HTMLElement | null>(null)

  const appendEvent = useCallback((hostname: string, templateKey: EventTemplateKey, isoAt?: string) => {
    setEvents((prev) =>
      [
        {
          id: `${Date.now()}-${prev.length}-${hostname}`,
          hostname,
          templateKey,
          at: formatUtcTimestamp(isoAt),
        },
        ...prev,
      ].slice(0, 25),
    )
  }, [])

  const loadWorkspaceState = useCallback(async () => {
    if (isOfflineMode) return
    setLoading(true)
    setLoadErrorCode(null)

    const [domainsOutcome, kybOutcome] = await Promise.allSettled([
      fetch('/api/site/domains', { method: 'GET', cache: 'no-store' }),
      viewerIsOwner ? fetch('/api/merchant/kyb/status', { method: 'GET', cache: 'no-store' }) : Promise.resolve(null),
    ])

    if (domainsOutcome.status === 'rejected') {
      setLoadErrorCode('external_unavailable')
      setKybTier('unknown')
      setLoading(false)
      return
    }

    const domainsRes = domainsOutcome.value
    if (!domainsRes.ok) {
      setLoadErrorCode(classifyHttpError(domainsRes.status))
      setKybTier('unknown')
      setLoading(false)
      return
    }

    let domainsBody: {
      domains?: readonly ApiSiteDomainPayload[]
      recentChecks?: readonly ApiDomainCheckPayload[]
      recentEvents?: readonly ApiDomainEventPayload[]
      platformSite?: PlatformSite | null
      certificateService?: boolean
    } = {}
    try {
      domainsBody = (await domainsRes.json()) as typeof domainsBody
    } catch {
      setLoadErrorCode('external_unavailable')
      setKybTier('unknown')
      setLoading(false)
      return
    }

    const hydratedDomains: CustomDomainItem[] = []
    const hostById = new Map<string, string>()
    for (const raw of domainsBody.domains ?? []) {
      const item = hydrateCustomDomainItem(raw)
      if (item) {
        hydratedDomains.push(item)
      }
      if (raw.id && raw.hostname) {
        hostById.set(raw.id, raw.hostname)
      }
    }
    setDomains(hydratedDomains)
    setCertificateService(domainsBody.certificateService === true)
    setFindings(latestFindings(domainsBody.recentEvents ?? []))
    if (domainsBody.platformSite !== undefined) {
      setPlatformSite(domainsBody.platformSite ?? null)
    }

    const initialCheckEvents: LocalizedHealthEvent[] = (domainsBody.recentChecks ?? []).slice(0, 15).map((chk) => ({
      id: `chk-${chk.id}`,
      hostname: hostById.get(chk.domainId) ?? chk.domainId,
      templateKey: mapCheckToTemplate(chk),
      at: formatUtcTimestamp(chk.checkedAt),
    }))
    const txtOnly = new Set(hydratedDomains.filter((d) => !d.cnameTarget).map((d) => d.hostname))
    const storedEvents: LocalizedHealthEvent[] = (domainsBody.recentEvents ?? []).map((ev) => ({
      id: `log-${ev.id}`,
      hostname: ev.hostname,
      templateKey: mapStoredEventToTemplate(ev, txtOnly.has(ev.hostname)),
      at: formatUtcTimestamp(ev.occurredAt),
    }))
    const stored = [...storedEvents, ...initialCheckEvents].sort((a, b) => b.at.localeCompare(a.at))
    // the server's list is the record; it replaces what was noted on this screen before the reload
    if (stored.length > 0) setEvents(stored.slice(0, 25))

    if (kybOutcome.status === 'rejected') {
      setLoadErrorCode('external_unavailable')
      setKybTier('unknown')
      setLoading(false)
      return
    }

    const kybRes = kybOutcome.value
    if (!kybRes) {
      setKybTier(viewerCanBind ? 'T1' : 'unknown')
      setLoading(false)
      return
    }
    if (!kybRes.ok) {
      if (kybRes.status === 403) {
        setKybForbidden(true)
        setKybCaseStatus(null)
        setKybTier('T0')
        setLoading(false)
        return
      }
      setLoadErrorCode(classifyHttpError(kybRes.status))
      setKybTier('unknown')
      setLoading(false)
      return
    }

    try {
      const kybJson: unknown = await kybRes.json()
      const resolved = resolveKybState(kybJson)
      setKybForbidden(false)
      setKybCaseStatus(resolved.caseStatus)
      setKybTier(resolved.tier)
    } catch {
      setLoadErrorCode('external_unavailable')
      setKybTier('unknown')
    } finally {
      setLoading(false)
    }
  }, [isOfflineMode, viewerIsOwner, viewerCanBind])

  useEffect(() => {
    void loadWorkspaceState()
  }, [loadWorkspaceState])

  useEffect(() => {
    const dlg = dialogRef.current
    if (!dlg) return
    if (unbindTarget) {
      if (!dlg.open && typeof dlg.showModal === 'function') {
        dlg.showModal()
      }
    } else if (dlg.open && typeof dlg.close === 'function') {
      dlg.close()
    }
  }, [unbindTarget])

  const closeUnbindDialog = (restoreTriggerFocus = true) => {
    const dlg = dialogRef.current
    if (dlg?.open && typeof dlg.close === 'function') {
      dlg.close()
    }
    setUnbindTarget(null)
    setUnbindConfirmText('')
    setUnbindErrorKind(null)
    if (restoreTriggerFocus) {
      queueMicrotask(() => {
        lastTriggerRef.current?.focus()
      })
    }
  }

  const handleBind = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!isOfflineMode && (kybTier !== 'T1' || loading || bindBusy)) {
      return
    }

    setVerifyNotice(null)
    setMutationErrorCode(null)
    setVerifyErrorActive(false)

    const result = validateCustomDomainHostname(hostInput)
    if (!result.ok) {
      setHostFieldError(result.reasonCode)
      hostInputRef.current?.focus()
      return
    }
    if (domains.some((d) => d.hostname === result.hostname && Boolean(d.isPrimary) === isPrimary)) {
      setHostFieldError('duplicate')
      hostInputRef.current?.focus()
      return
    }
    setHostFieldError(null)

    if (!identityConfirmed) {
      setIdentityFieldError(true)
      identityInputRef.current?.focus()
      return
    }
    setIdentityFieldError(false)

    if (isOfflineMode) {
      const offlineItem: CustomDomainItem = {
        id: `offline-${result.hostname}`,
        hostname: result.hostname,
        isPrimary,
        txtRecordName: result.txtRecordName,
        txtRecordValue: result.txtRecordValue,
        cnameTarget: result.cnameTarget,
        status: 'pending_txt',
        apiStatus: 'PENDING_DNS',
        verificationState: 'PENDING_DNS',
        sslStatus: 'PENDING',
        failureReason: null,
        identityConfirmed: true,
        createdAt: new Date().toISOString().slice(0, 10),
      }
      setDomains((prev) => [offlineItem, ...prev.filter((d) => d.hostname !== result.hostname).map((d) => (isPrimary ? { ...d, isPrimary: false } : d))])
      setVerifyNotice('BIND_CREATED')
      appendEvent(result.hostname, 'bindCreated')
      setHostInput('')
      setIsPrimary(false)
      return
    }

    setBindBusy(true)
    try {
      const res = await fetch('/api/site/domains', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostname: result.hostname, isPrimary }),
      })

      if (!res.ok) {
        setMutationErrorCode(classifyMutationError(res.status))
        return
      }

      const body = (await res.json()) as {
        ok?: boolean
        created?: boolean
        domain?: ApiSiteDomainPayload
      }
      if (!body.domain) {
        setMutationErrorCode('external_unavailable')
        return
      }

      const hydrated = hydrateCustomDomainItem(body.domain)
      if (hydrated) {
        setDomains((prev) => {
          const others = prev
            .filter((d) => d.id !== hydrated.id && d.hostname !== hydrated.hostname)
            .map((d) => (hydrated.isPrimary ? { ...d, isPrimary: false } : d))
          return [hydrated, ...others]
        })
      }
      setCreatedWithoutTarget(!hydrated?.cnameTarget)
      setVerifyNotice(body.created === false ? 'BIND_UPDATED' : 'BIND_CREATED')
      appendEvent(result.hostname, hydrated?.cnameTarget ? 'bindCreated' : 'bindCreatedTxtOnly', body.domain.createdAt)
      setHostInput('')
      setIsPrimary(false)
    } catch {
      setMutationErrorCode('external_unavailable')
    } finally {
      setBindBusy(false)
    }
  }

  const handleVerifyDomain = async (item: CustomDomainItem) => {
    setMutationErrorCode(null)
    setVerifyErrorActive(false)
    setVerifyNotice(null)

    if (isOfflineMode || !item.id) {
      setDomains((prev) => prev.map((d) => (d.hostname === item.hostname ? { ...d, verificationState: 'PENDING_PROBE' } : d)))
      setVerifyNotice('PENDING_PROBE')
      appendEvent(item.hostname, 'verifyPendingProbe')
      return
    }

    const rowKey = item.id
    setVerifyingDomainKey(rowKey)
    try {
      const res = await fetch(`/api/site/domains/${encodeURIComponent(item.id)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (!res.ok) {
        if (res.status === 401 || res.status === 403 || res.status === 409) {
          setMutationErrorCode(classifyMutationError(res.status))
        } else {
          setVerifyErrorActive(true)
        }
        return
      }

      const body = (await res.json()) as {
        ok?: boolean
        probeExecuted?: boolean
        verificationState?: SiteDomainVerificationState
        domain?: ApiSiteDomainPayload
        dnsFindings?: DnsFindings
      }
      setNoticeHost(item.hostname)
      setFindings((prev) => {
        const next = { ...prev }
        if (body.dnsFindings) next[item.hostname] = body.dnsFindings
        else delete next[item.hostname]
        return next
      })
      const nextState: SiteDomainVerificationState = body.verificationState ?? 'PENDING_PROBE'
      if (body.domain) {
        const updated = hydrateCustomDomainItem(body.domain, nextState)
        if (updated) {
          // The check does not look the provider up again; keep what the list already read
          const next = { ...updated, dnsProvider: updated.dnsProvider ?? item.dnsProvider }
          setDomains((prev) => prev.map((d) => (d.id === item.id || d.hostname === item.hostname ? next : d)))
        }
      } else {
        setDomains((prev) => prev.map((d) => (d.id === item.id || d.hostname === item.hostname ? { ...d, verificationState: nextState } : d)))
      }

      if (nextState === 'PENDING_PROBE') {
        setVerifyNotice('PENDING_PROBE')
        appendEvent(item.hostname, 'verifyPendingProbe')
      } else if (nextState === 'ACTIVE') {
        setVerifyNotice('ACTIVE')
        appendEvent(item.hostname, 'verifyActive', body.domain?.activatedAt ?? undefined)
      } else if (nextState === 'FAILED') {
        // the reason stands on the domain's card; an earlier success message must not stay above it
        setVerifyNotice(null)
        appendEvent(item.hostname, 'verifyFailed', body.domain?.updatedAt)
      } else {
        setVerifyNotice('PENDING_DNS')
        appendEvent(item.hostname, body.dnsFindings ? 'verifyNotVerified' : 'verifyPendingProbe', body.dnsFindings ? undefined : body.domain?.updatedAt)
      }
    } catch {
      setVerifyErrorActive(true)
    } finally {
      setVerifyingDomainKey(null)
    }
  }

  const openUnbindDialog = (item: CustomDomainItem, trigger: HTMLButtonElement) => {
    lastTriggerRef.current = trigger
    setUnbindConfirmText('')
    setUnbindErrorKind(null)
    setUnbindTarget(item)
  }

  const handleConfirmUnbind = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!unbindTarget || unbindBusy) return

    const candidate = unbindConfirmText.trim().toLowerCase()
    if (candidate !== unbindTarget.hostname) {
      setUnbindErrorKind('mismatch')
      unbindInputRef.current?.focus()
      return
    }
    setUnbindErrorKind(null)

    if (isOfflineMode || !unbindTarget.id) {
      const removedHost = unbindTarget.hostname
      setDomains((prev) => prev.filter((d) => d.hostname !== removedHost))
      setDetachedReceipt({
        hostname: removedHost,
        removedAt: new Date().toISOString(),
        staticRouteRemoved: false,
      })
      appendEvent(removedHost, 'unbindCompleted')
      closeUnbindDialog(false)
      queueMicrotask(() => {
        detachedReceiptRef.current?.focus()
      })
      return
    }

    setUnbindBusy(true)
    try {
      const res = await fetch(`/api/site/domains/${encodeURIComponent(unbindTarget.id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmHostname: unbindTarget.hostname }),
      })
      if (!res.ok) {
        setUnbindErrorKind('request')
        return
      }

      const body = (await res.json()) as {
        ok?: boolean
        staticRouteRemoved?: boolean
        domain?: { removedAt?: string | null }
      }
      const removedHost = unbindTarget.hostname
      const removedId = unbindTarget.id
      setDomains((prev) => prev.filter((d) => d.id !== removedId && d.hostname !== removedHost))
      setDetachedReceipt({
        hostname: removedHost,
        removedAt: body.domain?.removedAt ?? new Date().toISOString(),
        staticRouteRemoved: Boolean(body.staticRouteRemoved),
      })
      appendEvent(removedHost, 'unbindCompleted', body.domain?.removedAt ?? undefined)
      setVerifyNotice(null)
      setFindings((prev) => Object.fromEntries(Object.entries(prev).filter(([hostname]) => hostname !== removedHost)))
      closeUnbindDialog(false)
      queueMicrotask(() => {
        detachedReceiptRef.current?.focus()
      })
    } catch {
      setUnbindErrorKind('request')
    } finally {
      setUnbindBusy(false)
    }
  }

  const primaryOrActiveDomain =
    domains.find((d) => d.isPrimary && d.apiStatus === 'ACTIVE') ??
    domains.find((d) => d.apiStatus === 'ACTIVE') ??
    domains.find((d) => d.isPrimary) ??
    domains[0] ??
    null

  const overviewDomainValue = !primaryOrActiveDomain
    ? c.overview.statusEmpty
    : primaryOrActiveDomain.apiStatus === 'ACTIVE'
      ? primaryOrActiveDomain.hostname
      : `${primaryOrActiveDomain.hostname} · ${c.overview.statusBoundPending}`

  const overviewHttpsValue = !primaryOrActiveDomain
    ? certificateService
      ? c.overview.httpsIdleConnected
      : c.overview.httpsIdle
    : primaryOrActiveDomain.sslStatus === 'ACTIVE' && primaryOrActiveDomain.apiStatus === 'ACTIVE'
      ? c.overview.httpsActive
      : primaryOrActiveDomain.sslStatus === 'ISSUING'
        ? c.overview.httpsIssuing
        : primaryOrActiveDomain.apiStatus === 'FAILED' || primaryOrActiveDomain.sslStatus === 'FAILED' || primaryOrActiveDomain.sslStatus === 'EXPIRED'
          ? c.overview.httpsFailed
          : certificateService
            ? c.overview.httpsPendingConnected
            : c.overview.httpsPending

  const hostFieldErrorMessage = hostFieldError
    ? {
        empty: c.bind.errEmpty,
        ip_not_allowed: c.bind.errIp,
        reserved_suffix: c.bind.errReserved,
        invalid_format: c.bind.errFormat,
        duplicate: c.bind.errDuplicate,
      }[hostFieldError]
    : null

  const mutationErrorMessage = mutationErrorCode
    ? {
        conflict: c.bind.errConflict,
        forbidden: c.bind.errForbidden,
        precondition_failed: c.bind.errQuota,
        unauthenticated: c.bind.errUnauthenticated,
        external_unavailable: c.bind.errServer,
      }[mutationErrorCode]
    : null

  const verifyNoticeMessage = verifyNotice
    ? {
        BIND_CREATED: createdWithoutTarget ? (locale === 'en' ? cnameEn : cnameZh).createdTxtOnlyNotice : c.bind.createdNotice,
        BIND_UPDATED: c.bind.updatedNotice,
        PENDING_PROBE: c.verify.pendingProbeNotice,
        PENDING_DNS: findings[noticeHost]
          ? describeDnsFindings(
              c,
              findings[noticeHost],
              domains.find((d) => d.hostname === noticeHost),
              certificateService,
            )
          : c.verify.pendingDnsNotice,
        ACTIVE: c.verify.activeNotice,
      }[verifyNotice]
    : null

  const bindSubmitDisabled = !isOfflineMode ? kybTier !== 'T1' || loading || bindBusy : bindBusy

  const renderDomainStatusBadge = (item: CustomDomainItem) => {
    const apiStatus = item.apiStatus ?? 'PENDING_DNS'
    const vState = item.verificationState ?? apiStatus
    if (apiStatus === 'ACTIVE') {
      return <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{c.list.statusActive}</span>
    }
    if (apiStatus === 'FAILED') {
      return <span className="rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger">{c.list.statusFailed}</span>
    }
    if (vState === 'PENDING_PROBE') {
      return <span className="rounded-full bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">{c.list.statusPendingProbe}</span>
    }
    if (apiStatus === 'VERIFYING') {
      return <span className="rounded-full bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">{c.list.statusVerifying}</span>
    }
    const label = recordState(item, findings[item.hostname]) === 'right' ? c.list.statusPendingCertificate : c.list.statusPendingDns
    return <span className="rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{label}</span>
  }

  const renderSslStatusBadge = (item: CustomDomainItem) => {
    const ssl = item.sslStatus ?? 'PENDING'
    if (ssl === 'ACTIVE' && item.apiStatus === 'ACTIVE') {
      return (
        <span className="rounded-full border border-ok/30 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
          {c.list.sslLabel}
          {c.list.sslActive}
        </span>
      )
    }
    if (ssl === 'ISSUING') {
      return (
        <span className="rounded-full border border-info/30 bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">
          {c.list.sslLabel}
          {c.list.sslIssuing}
        </span>
      )
    }
    if (ssl === 'FAILED' || ssl === 'EXPIRED') {
      return (
        <span className="rounded-full border border-danger/30 bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger">
          {c.list.sslLabel}
          {ssl === 'EXPIRED' ? c.list.sslExpired : c.list.sslFailed}
        </span>
      )
    }
    return (
      <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs text-ink-muted">
        {c.list.sslLabel}
        {c.list.sslPending}
      </span>
    )
  }

  return (
    <div className="space-y-6" data-kyb-tier={kybTier}>
      {/* 实时域名、HTTPS 证书状态与 KYB 信任等级总览 */}
      <section
        aria-busy={loading ? 'true' : 'false'}
        className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        {loading ? <progress aria-label={c.overview.tierLoading} className="sr-only" /> : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-ink-muted">{c.overview.tierLabel}</span>
            {!viewerIsOwner ? (
              <span className="text-xs text-ink">{(locale === 'en' ? cnameEn : cnameZh).ownerSeesVerification}</span>
            ) : kybTier === 'T1' ? (
              <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{c.overview.tierT1Badge}</span>
            ) : kybTier === 'T0' ? (
              <span className="rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{c.overview.tierT0Badge}</span>
            ) : (
              <span className="text-xs text-ink-subtle">{c.overview.tierLoading}</span>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            data-action="refresh-domains"
            disabled={loading}
            onClick={() => {
              void loadWorkspaceState()
            }}
            className="min-h-11"
          >
            {loading ? c.overview.refreshingBtn : c.overview.refreshBtn}
          </Button>
        </div>

        {!viewerIsOwner && !viewerCanBind ? <p className="text-xs text-ink">{(locale === 'en' ? cnameEn : cnameZh).cannotAddHere}</p> : null}

        {platformSite ? (
          <DataRow
            label={c.overview.platformLabel}
            value={`${platformSite.hostname} · ${
              platformSite.liveVersion === null ? c.overview.platformUnpublished : `${c.overview.platformPublished} v${platformSite.liveVersion}`
            }`}
          />
        ) : null}
        <DataRow label={c.overview.statusLabel} value={overviewDomainValue} />
        <DataRow label={c.overview.httpsLabel} value={overviewHttpsValue} />

        {kybTier === 'T1' ? (
          <p className="rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-xs leading-relaxed text-ok">
            {certificateService ? c.overview.tierT1NoticeConnected : c.overview.tierT1Notice}
          </p>
        ) : null}
      </section>

      {/* 401 / 403 / 500 远端加载失败诚实告警与一键重试 */}
      {loadErrorCode ? (
        <div
          role="alert"
          data-error-code={loadErrorCode}
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          <p className="min-w-0 flex-1">{c.loadError[loadErrorCode]}</p>
          <Button
            type="button"
            variant="outline"
            data-action="retry-load"
            onClick={() => {
              void loadWorkspaceState()
            }}
            className="min-h-11 border-danger/40 text-danger hover:bg-surface"
          >
            {c.loadError.retryBtn}
          </Button>
        </div>
      ) : null}

      {/* KYB T0 门禁提示卡与前往 /settings 企业验证入口 */}
      {kybTier === 'T0' ? (
        <section data-kyb-gate="t0" className="space-y-3 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-5 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <h2 className="type-h2 text-ink">{c.kybGate.title}</h2>
              <p className="text-sm leading-relaxed text-ink">{c.kybGate.desc}</p>
              <p className="text-xs font-medium text-warn">{describeKybCaseProgress(c, kybCaseStatus, kybForbidden)}</p>
            </div>
            <Button asChild variant="outline" className="min-h-11 shrink-0 bg-surface text-ink">
              <Link href="/settings">{c.kybGate.goVerifyCta}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {/* OX14 解绑成功后的清晰 Detached 回执态 */}
      {detachedReceipt ? (
        <section
          ref={detachedReceiptRef}
          tabIndex={-1}
          role="status"
          aria-live="polite"
          data-domain-unbind-receipt="detached"
          className="space-y-2.5 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-info/30 bg-surface px-2.5 py-0.5 text-xs font-semibold text-info">{c.unbind.receiptBadge}</span>
              <h2 className="text-sm font-semibold text-ink">{c.unbind.receiptTitle}</h2>
            </div>
            <Button
              type="button"
              variant="outline"
              data-action="dismiss-unbind-receipt"
              onClick={() => setDetachedReceipt(null)}
              className="min-h-11 bg-surface text-ink"
            >
              {c.unbind.dismissReceiptBtn}
            </Button>
          </div>
          <p className="text-sm text-ink">
            <code className="font-mono font-semibold text-ink">{detachedReceipt.hostname}</code>
            <span className="ml-2 text-ink-muted">{detachedReceipt.staticRouteRemoved ? c.unbind.receiptRouteRemoved : c.unbind.receiptRouteClean}</span>
          </p>
          <p className="font-mono text-xs text-ink-subtle">
            {c.unbind.receiptTimeLabel}: {formatUtcTimestamp(detachedReceipt.removedAt)} UTC
          </p>
        </section>
      ) : null}

      {/* 绑定新自定义域名表单 */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="space-y-1">
          <h2 id={bindHeadingId} className="type-h2 text-ink">
            {c.bind.heading}
          </h2>
          <p className="text-sm text-ink-muted">{c.bind.desc}</p>
        </div>

        {mutationErrorCode && mutationErrorMessage ? (
          <p
            role="alert"
            data-error-code={mutationErrorCode}
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm text-danger"
          >
            {mutationErrorMessage}
          </p>
        ) : null}

        {verifyErrorActive ? (
          <p
            role="alert"
            data-error-code="verify_failed"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm text-danger"
          >
            {c.verify.errRequest}
          </p>
        ) : null}

        {verifyNotice && verifyNoticeMessage ? (
          <p
            role="status"
            aria-live="polite"
            data-verify-notice={verifyNotice}
            className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-3 py-2.5 text-xs leading-relaxed text-info"
          >
            {verifyNoticeMessage}
          </p>
        ) : null}

        <form onSubmit={handleBind} aria-labelledby={bindHeadingId} method="POST" className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor={hostInputId} className="block text-sm font-medium text-ink">
              {c.bind.hostLabel}
            </label>
            <p id={hostHintId} className="text-xs text-ink-muted">
              {c.bind.hostHint}
            </p>
            <input
              id={hostInputId}
              ref={hostInputRef}
              name="hostname"
              type="text"
              value={hostInput}
              onChange={(e) => {
                setHostInput(e.target.value)
                if (hostFieldError) setHostFieldError(null)
                if (mutationErrorCode) setMutationErrorCode(null)
              }}
              placeholder={c.bind.hostPlaceholder}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={hostFieldErrorMessage ? 'true' : 'false'}
              aria-describedby={hostFieldErrorMessage ? `${hostHintId} ${hostErrorId}` : hostHintId}
              className="w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            />
            {hostFieldErrorMessage ? (
              <p id={hostErrorId} role="alert" className="text-xs text-danger">
                {hostFieldErrorMessage}
              </p>
            ) : null}
          </div>

          <label htmlFor={primaryId} className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink">
            <input
              id={primaryId}
              name="isPrimary"
              type="checkbox"
              checked={isPrimary}
              onChange={(e) => setIsPrimary(e.target.checked)}
              className="size-4 shrink-0 accent-brand"
            />
            <span>{c.bind.primaryCheck}</span>
          </label>

          <div className="space-y-1">
            <label htmlFor={identityId} className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm text-ink">
              <input
                id={identityId}
                ref={identityInputRef}
                name="identityConfirmed"
                type="checkbox"
                checked={identityConfirmed}
                onChange={(e) => {
                  setIdentityConfirmed(e.target.checked)
                  if (e.target.checked && identityFieldError) setIdentityFieldError(false)
                }}
                aria-invalid={identityFieldError ? 'true' : 'false'}
                aria-describedby={identityFieldError ? identityErrorId : undefined}
                className="mt-1 size-4 shrink-0 accent-brand"
              />
              <span>{c.bind.identityCheck}</span>
            </label>
            {identityFieldError ? (
              <p id={identityErrorId} role="alert" className="text-xs text-danger">
                {c.bind.errIdentity}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" data-action="bind-domain" disabled={bindSubmitDisabled} className="min-h-11">
              {bindBusy ? c.bind.submittingBtn : c.bind.submitBtn}
            </Button>
            {kybTier === 'T0' ? <span className="text-xs text-ink-muted">{c.bind.submitDisabledT0Hint}</span> : null}
          </div>
        </form>
      </section>

      {/* 已绑定自定义域名列表与 DNS TXT / CNAME / CAA 校验矩阵 */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{c.list.heading}</h2>
        {domains.length === 0 ? (
          <p className="text-sm text-ink-muted">{c.list.empty}</p>
        ) : (
          <ul className="space-y-4">
            {domains.map((item) => {
              const apiStatus = item.apiStatus ?? 'PENDING_DNS'
              const verificationState = item.verificationState ?? apiStatus
              const sslStatus = item.sslStatus ?? 'PENDING'
              const isVerifyingRow = Boolean(item.id && verifyingDomainKey === item.id)
              const found = findings[item.hostname]
              const records = recordState(item, found)
              const certNext =
                records === 'wrong'
                  ? c.list.certFixRecords
                  : records === 'missing'
                    ? c.list.certAddRecords
                    : certificateService
                      ? c.list.certIssuing
                      : c.list.certNoService

              return (
                <li
                  key={item.id ?? item.hostname}
                  data-domain-row={item.hostname}
                  data-domain-id={item.id ?? ''}
                  data-domain-status={apiStatus}
                  data-verification-state={verificationState}
                  data-ssl-status={sslStatus}
                  className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-mono text-sm font-semibold text-ink">{item.hostname}</h3>
                      {item.isPrimary ? (
                        <span
                          data-domain-primary="true"
                          className="rounded-full border border-brand/30 bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand"
                        >
                          {c.list.primaryBadge}
                        </span>
                      ) : null}
                      {renderDomainStatusBadge(item)}
                      {renderSslStatusBadge(item)}
                    </div>

                    {viewerCanManage ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          data-action="verify-domain"
                          disabled={isVerifyingRow}
                          aria-label={`${c.list.verifyBtn} ${item.hostname}`}
                          className="min-h-11"
                          onClick={() => {
                            void handleVerifyDomain(item)
                          }}
                        >
                          {isVerifyingRow ? c.list.verifyingBtn : c.list.verifyBtn}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          data-action="open-unbind"
                          aria-label={`${c.list.unbindBtn} ${item.hostname}`}
                          className="min-h-11 border-danger/40 text-danger hover:bg-danger-soft"
                          onClick={(e) => openUnbindDialog(item, e.currentTarget)}
                        >
                          {c.list.unbindBtn}
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {apiStatus === 'FAILED' ? (
                    <p
                      role="alert"
                      data-failure-reason={item.failureReason ?? 'OTHER'}
                      className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger"
                    >
                      {item.failureReason === 'DNS_RECORD_MISMATCH' && found && records === 'wrong'
                        ? describeDnsFindings(c, found, item, certificateService)
                        : describeFailureReason(c, item.failureReason)}
                    </p>
                  ) : null}

                  {item.certificateNotAfter ? <CertificateExpiry c={c} notAfter={item.certificateNotAfter} /> : null}

                  {/* CAA and certificate failures are explained by the alert above */}
                  {apiStatus !== 'ACTIVE' && sslStatus !== 'ISSUING' && (apiStatus !== 'FAILED' || records === 'wrong') ? (
                    <p data-certificate-missing={records} className="text-xs leading-relaxed text-ink-muted">
                      {certNext}
                    </p>
                  ) : null}

                  {apiStatus !== 'ACTIVE' && item.dnsProvider !== undefined ? (
                    <div data-dns-provider={item.dnsProvider?.id ?? 'unknown'} className="space-y-1 text-xs leading-relaxed text-ink">
                      {item.dnsProvider === null ? (
                        <p className="text-ink-muted">{c.provider.notFound}</p>
                      ) : (
                        <>
                          <p className="font-semibold [overflow-wrap:anywhere]">
                            {item.dnsProvider.id ? c.provider.names[item.dnsProvider.id] : c.provider.other} ({item.dnsProvider.nameserver})
                          </p>
                          <ol className="list-decimal space-y-0.5 pl-5">
                            <li>{item.dnsProvider.id ? c.provider.open[item.dnsProvider.id] : c.provider.openOther}</li>
                            <li>{c.provider.addTxt}</li>
                            {item.cnameTarget ? <li>{c.provider.addCname}</li> : null}
                            <li>{c.provider.keepMail}</li>
                          </ol>
                        </>
                      )}
                    </div>
                  ) : null}

                  <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                    <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                      <dt className="text-ink-muted">{c.list.txtHostLabel}</dt>
                      <dd className="mt-1 break-all font-mono text-ink">{item.txtRecordName}</dd>
                    </div>
                    <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                      <dt className="text-ink-muted">{c.list.txtValueLabel}</dt>
                      <dd className="mt-1 break-all font-mono text-ink">{item.txtRecordValue}</dd>
                    </div>
                    <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                      <dt className="text-ink-muted">{c.list.cnameLabel}</dt>
                      {item.cnameTarget ? (
                        <dd className="mt-1 break-all font-mono text-ink">{item.cnameTarget}</dd>
                      ) : (
                        <dd className="mt-1 text-ink [overflow-wrap:anywhere]">{(locale === 'en' ? cnameEn : cnameZh).cnameNotSetUp}</dd>
                      )}
                    </div>
                  </dl>

                  <p className="text-xs text-ink-muted">{certificateService ? c.list.caaNoteConnected : c.list.caaNote}</p>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* 域名健康与 DNS 核验事件日志 */}
      <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{c.events.heading}</h2>
        {events.length === 0 ? (
          <p className="text-sm text-ink-muted">{c.events.empty}</p>
        ) : (
          <ul className="space-y-2">
            {events.map((ev) => (
              <li
                key={ev.id}
                className="flex flex-wrap items-baseline justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-mono font-semibold text-ink">{ev.hostname}</span>
                  <span className="ml-2 text-ink-muted">
                    {ev.templateKey === 'bindCreatedTxtOnly' ? (locale === 'en' ? cnameEn : cnameZh).bindCreatedTxtOnly : c.events[ev.templateKey]}
                  </span>
                </div>
                <time className="font-mono text-ink-subtle">{ev.at} UTC</time>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* OX14 原生 <dialog> 解绑二次确认（不添加冗余 role="dialog" / aria-modal，遵循 mwg: dialog） */}
      {unbindTarget ? (
        <dialog
          ref={dialogRef}
          data-unbind-dialog
          aria-labelledby={unbindTitleId}
          onCancel={(e) => {
            e.preventDefault()
            if (!unbindBusy) closeUnbindDialog(true)
          }}
          className="w-full max-w-md rounded-[var(--radius-card)] border border-line bg-surface p-5 text-ink shadow-[var(--shadow-floating)] [overscroll-behavior:contain] backdrop:overflow-hidden backdrop:[overscroll-behavior:contain] backdrop:bg-scrim"
        >
          <form onSubmit={handleConfirmUnbind} aria-labelledby={unbindTitleId} method="POST" className="space-y-4" noValidate>
            <h3 id={unbindTitleId} className="text-base font-semibold text-ink">
              {c.unbind.dialogTitle}
            </h3>
            <p className="text-sm leading-relaxed text-ink-muted">
              {c.unbind.dialogDesc} <code className="font-mono font-semibold text-ink">{unbindTarget.hostname}</code>
            </p>
            {unbindErrorKind ? (
              <p
                id={unbindErrorId}
                role="alert"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
              >
                {unbindErrorKind === 'mismatch' ? c.unbind.mismatchError : c.unbind.requestError}
              </p>
            ) : null}
            <div className="space-y-1.5">
              <label htmlFor={unbindInputId} className="block text-sm font-medium text-ink">
                {c.unbind.confirmLabel}
              </label>
              <input
                id={unbindInputId}
                ref={unbindInputRef}
                name="confirmHostname"
                type="text"
                value={unbindConfirmText}
                onChange={(e) => {
                  setUnbindConfirmText(e.target.value)
                  if (unbindErrorKind) setUnbindErrorKind(null)
                }}
                placeholder={c.unbind.confirmPlaceholder}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={unbindErrorKind ? 'true' : 'false'}
                aria-describedby={unbindErrorKind ? unbindErrorId : undefined}
                className="w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono text-sm text-ink"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={unbindBusy} className="min-h-11" onClick={() => closeUnbindDialog(true)}>
                {c.unbind.cancelBtn}
              </Button>
              <Button type="submit" variant="danger" disabled={unbindBusy} className="min-h-11">
                {unbindBusy ? c.unbind.submittingBtn : c.unbind.confirmBtn}
              </Button>
            </div>
          </form>
        </dialog>
      ) : null}
    </div>
  )
}
