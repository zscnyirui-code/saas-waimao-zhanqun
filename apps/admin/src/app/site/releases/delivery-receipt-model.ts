// 站点交付回执与质检报告纯函数状态模型（客户端与服务端共用，无 'use client' 指令）。

export const EDGE_CNAME_TARGET = 'edge.trade-platform.example'

export type SmokeDeliveryPhase = 'idle' | 'smoke_verifying' | 'live_verified' | 'smoke_rolled_back'

export type TlsCertificateState =
  | 'unconfigured'
  | 'platform_subdomain_preview'
  | 'custom_pending_dns'
  | 'custom_verifying'
  | 'custom_tls_active'
  | 'custom_failed'

export interface CustomDomainDeliveryInput {
  readonly hostname: string
  readonly status: 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED'
}

export interface DeliveryReleaseRowInput {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly qaStatus: string | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly rollbackOfId: string | null
  readonly rollbackOfVersion: number | null
  readonly publishedAt: string | null
  readonly createdAt: string
  readonly smokeStatus?: 'VERIFYING' | 'PASSED' | 'ROLLED_BACK' | null
}

export interface DeliverySnapshotInput {
  readonly publicHost?: string
  /** null: no target is set up; undefined: not told */
  readonly cnameTarget?: string | null
  readonly site: {
    readonly id: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly currentReleaseId: string | null
    readonly draftPageCount: number
  } | null
  readonly releases: readonly DeliveryReleaseRowInput[]
}

export interface TlsDeliverySummary {
  readonly state: TlsCertificateState
  readonly previewHost: string | null
  /** null: not set up, nothing to enter at the DNS provider yet */
  readonly cnameTarget: string | null
  readonly customHostname: string | null
  readonly isThirdPartyCertIssued: boolean
  readonly noindexPreview: boolean
}

export interface LocaleDeliverySummary {
  readonly defaultLocale: string | null
  readonly enabledLocales: readonly string[]
  readonly enabledCount: number
  readonly syncedLocales: readonly string[]
  readonly pendingLocales: readonly string[]
  readonly draftPageCount: number
}

export interface DeliveryReceiptView {
  readonly phase: SmokeDeliveryPhase
  readonly liveReleaseId: string | null
  readonly liveVersion: number | null
  readonly livePublishedAt: string | null
  readonly verifyingReleaseId: string | null
  readonly verifyingVersion: number | null
  readonly failedCandidateId: string | null
  readonly failedCandidateVersion: number | null
  readonly revertedToVersion: number | null
  readonly livePointerConsistent: boolean
  readonly tls: TlsDeliverySummary
  readonly localeSummary: LocaleDeliverySummary
}

export interface LiveReadbackReconciliation {
  readonly consistent: boolean
  readonly liveReleaseId: string | null
  readonly liveVersion: number | null
  readonly unchangedFromExpected: boolean
}

export type QaFindingSeverity = 'BLOCKER' | 'WARNING'

export interface ReleaseQaFindingView {
  readonly id: string
  readonly severity: QaFindingSeverity
  readonly code: string
  readonly locale: string | null
  readonly pointer: string | null
  readonly message: string
}

export interface ReleaseQaReportBody {
  readonly id: string
  readonly source: 'BOUND' | 'LATEST'
  readonly status: 'RUNNING' | 'PASSED' | 'FAILED'
  readonly blockingCount: number
  readonly warningCount: number
  readonly findings: readonly ReleaseQaFindingView[]
  readonly hasMore?: boolean
}

export interface ReleaseQaReportResponse {
  readonly releaseId: string
  readonly report: ReleaseQaReportBody | null
}

export interface PartitionedQaReport {
  readonly status: 'UNRECORDED' | 'RUNNING' | 'PASSED' | 'FAILED'
  readonly source: 'BOUND' | 'LATEST' | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly blockers: readonly ReleaseQaFindingView[]
  readonly warnings: readonly ReleaseQaFindingView[]
  readonly hasMore: boolean
}

function buildPreviewHost(siteId: string | null | undefined): string | null {
  if (!siteId) return null
  const prefix = siteId
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8)
    .toLowerCase()
  if (!prefix) return null
  return `site-${prefix}.preview.trade-platform.example`
}

function deriveTlsSummary(
  siteId: string | null | undefined,
  customDomain?: CustomDomainDeliveryInput | null,
  publicHost?: string,
  cnameTarget: string | null = EDGE_CNAME_TARGET,
): TlsDeliverySummary {
  const previewHost = publicHost ?? buildPreviewHost(siteId)
  if (customDomain?.hostname) {
    const cleanHost = customDomain.hostname.trim().toLowerCase()
    const stateMap: Record<CustomDomainDeliveryInput['status'], TlsCertificateState> = {
      PENDING_DNS: 'custom_pending_dns',
      VERIFYING: 'custom_verifying',
      ACTIVE: 'custom_tls_active',
      FAILED: 'custom_failed',
    }
    const active = customDomain.status === 'ACTIVE'
    return {
      state: stateMap[customDomain.status],
      previewHost,
      cnameTarget,
      customHostname: cleanHost,
      isThirdPartyCertIssued: active,
      noindexPreview: !active,
    }
  }

  if (siteId) {
    return {
      state: 'platform_subdomain_preview',
      previewHost,
      cnameTarget,
      customHostname: null,
      isThirdPartyCertIssued: false,
      noindexPreview: true,
    }
  }

  return {
    state: 'unconfigured',
    previewHost: null,
    cnameTarget,
    customHostname: null,
    isThirdPartyCertIssued: false,
    noindexPreview: true,
  }
}

function isVerifyingCandidate(row: DeliveryReleaseRowInput): boolean {
  return row.smokeStatus === 'VERIFYING' || row.status === 'READY' || row.status === 'BUILDING'
}

function isPostQaSmokeRollback(row: DeliveryReleaseRowInput): boolean {
  if (row.smokeStatus === 'ROLLED_BACK' || row.status === 'SMOKE_FAILED') return true
  return row.status === 'FAILED' && row.qaStatus === 'PASSED' && row.blockingCount === 0
}

export function deriveDeliveryReceipt(
  snapshot: DeliverySnapshotInput | null,
  options?: {
    readonly customDomain?: CustomDomainDeliveryInput | null
    readonly syncedLocales?: readonly string[]
  },
): DeliveryReceiptView {
  const site = snapshot?.site ?? null
  const releases = snapshot?.releases ?? []

  const currentLive =
    (site?.currentReleaseId ? releases.find((r) => r.id === site.currentReleaseId) : undefined) ?? releases.find((r) => r.status === 'LIVE') ?? null

  const livePointerConsistent =
    currentLive === null
      ? site?.currentReleaseId == null
      : currentLive.status === 'LIVE' && (site?.currentReleaseId == null || site.currentReleaseId === currentLive.id)

  const newerCandidates = [...releases]
    .filter((r) => {
      if (!currentLive) return true
      if (r.id === currentLive.id) return false
      return r.version > currentLive.version || r.createdAt > currentLive.createdAt
    })
    .sort((a, b) => {
      if (b.version !== a.version) return b.version - a.version
      return b.createdAt.localeCompare(a.createdAt)
    })

  const latestCandidate = newerCandidates[0] ?? null

  const enabledLocales = site?.locales ?? []
  const syncedSet = new Set(options?.syncedLocales ?? (currentLive ? enabledLocales : []))
  const syncedLocales = enabledLocales.filter((loc) => syncedSet.has(loc))
  const pendingLocales = enabledLocales.filter((loc) => !syncedSet.has(loc))

  const tls = deriveTlsSummary(site?.id, options?.customDomain, snapshot?.publicHost, snapshot ? snapshot.cnameTarget : null)
  const localeSummary: LocaleDeliverySummary = {
    defaultLocale: site?.defaultLocale ?? null,
    enabledLocales,
    enabledCount: enabledLocales.length,
    syncedLocales,
    pendingLocales,
    draftPageCount: site?.draftPageCount ?? 0,
  }

  if (latestCandidate && isVerifyingCandidate(latestCandidate)) {
    return {
      phase: 'smoke_verifying',
      liveReleaseId: currentLive?.id ?? null,
      liveVersion: currentLive?.version ?? null,
      livePublishedAt: currentLive ? (currentLive.publishedAt ?? currentLive.createdAt) : null,
      verifyingReleaseId: latestCandidate.id,
      verifyingVersion: latestCandidate.version,
      failedCandidateId: null,
      failedCandidateVersion: null,
      revertedToVersion: null,
      livePointerConsistent,
      tls,
      localeSummary,
    }
  }

  if (currentLive && latestCandidate && isPostQaSmokeRollback(latestCandidate)) {
    return {
      phase: 'smoke_rolled_back',
      liveReleaseId: currentLive.id,
      liveVersion: currentLive.version,
      livePublishedAt: currentLive.publishedAt ?? currentLive.createdAt,
      verifyingReleaseId: null,
      verifyingVersion: null,
      failedCandidateId: latestCandidate.id,
      failedCandidateVersion: latestCandidate.version,
      revertedToVersion: currentLive.version,
      livePointerConsistent,
      tls,
      localeSummary,
    }
  }

  if (currentLive) {
    if (currentLive.smokeStatus === 'VERIFYING') {
      return {
        phase: 'smoke_verifying',
        liveReleaseId: currentLive.id,
        liveVersion: currentLive.version,
        livePublishedAt: currentLive.publishedAt ?? currentLive.createdAt,
        verifyingReleaseId: currentLive.id,
        verifyingVersion: currentLive.version,
        failedCandidateId: null,
        failedCandidateVersion: null,
        revertedToVersion: null,
        livePointerConsistent,
        tls,
        localeSummary,
      }
    }

    return {
      phase: 'live_verified',
      liveReleaseId: currentLive.id,
      liveVersion: currentLive.version,
      livePublishedAt: currentLive.publishedAt ?? currentLive.createdAt,
      verifyingReleaseId: null,
      verifyingVersion: null,
      failedCandidateId: null,
      failedCandidateVersion: null,
      revertedToVersion: null,
      livePointerConsistent,
      tls,
      localeSummary,
    }
  }

  return {
    phase: 'idle',
    liveReleaseId: null,
    liveVersion: null,
    livePublishedAt: null,
    verifyingReleaseId: null,
    verifyingVersion: null,
    failedCandidateId: null,
    failedCandidateVersion: null,
    revertedToVersion: null,
    livePointerConsistent,
    tls,
    localeSummary,
  }
}

export function reconcileLiveVersionAfterReadback(
  expectedLiveVersion: number | null,
  expectedLiveId: string | null,
  freshSnapshot: DeliverySnapshotInput,
): LiveReadbackReconciliation {
  const fresh = deriveDeliveryReceipt(freshSnapshot)
  const unchangedFromExpected = fresh.liveVersion === expectedLiveVersion && fresh.liveReleaseId === expectedLiveId
  return {
    consistent: fresh.livePointerConsistent && unchangedFromExpected,
    liveReleaseId: fresh.liveReleaseId,
    liveVersion: fresh.liveVersion,
    unchangedFromExpected,
  }
}

export function partitionQaFindings(report: ReleaseQaReportBody | null): PartitionedQaReport {
  if (!report) {
    return {
      status: 'UNRECORDED',
      source: null,
      blockingCount: 0,
      warningCount: 0,
      blockers: [],
      warnings: [],
      hasMore: false,
    }
  }

  const blockers: ReleaseQaFindingView[] = []
  const warnings: ReleaseQaFindingView[] = []
  for (const item of report.findings) {
    if (item.severity === 'BLOCKER') blockers.push(item)
    else warnings.push(item)
  }

  return {
    status: report.status,
    source: report.source,
    blockingCount: report.blockingCount,
    warningCount: report.warningCount,
    blockers,
    warnings,
    hasMore: Boolean(report.hasMore),
  }
}
