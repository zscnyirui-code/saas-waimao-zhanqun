import { DEFAULT_REQUIRED_LEGAL_DOCS, LEGAL_DOC_CATALOG } from '@/app/legal-hold/legal-hold-model'

export type PanelPhase = 'loading' | 'ready' | 'error'

export const PREFLIGHT_PILLAR_KEYS = ['qa_report', 'legal_agreement', 'domain', 'contact_info'] as const
export type PreflightPillarKey = (typeof PREFLIGHT_PILLAR_KEYS)[number]

export type PillarCheckStatus = 'loading' | 'error' | 'pass' | 'warning' | 'blocked'
export type PreflightOverallState = 'loading' | 'error' | 'qahold' | 'ready' | 'done'
export type RemediationHref =
  | `/editor?pageId=${string}`
  | `/facts?product=${string}`
  | `/products/new-sku?tab=copy&product=${string}`
  | '/products/catalog'
  | '/facts'
  | '/editor'
  | '/editor/form-designer'
  | '/legal-hold?next=/onboarding/preflight'
  | '/site/domains'
  | '/site/languages'
  | '/settings/ai/consent'
  | '/settings'
  | '/seo'

export type PostPublishTodoKey = 'custom_domain' | 'kyb_verification' | 'inquiry_escalation' | 'seo_review'
export type PostPublishTodoStatus = 'pending' | 'completed' | 'unknown'

const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const VALID_UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isValidUuidString(value: unknown): value is string {
  return typeof value === 'string' && VALID_UUID_EXACT_RE.test(value.trim())
}

/** 将任意字符串中内嵌的 36 位原始 UUID 替换为 6 位脱敏短码，杜绝 DOM textContent / innerHTML 泄露 UUID。 */
export function redactUuidText(input: string): string {
  return input.replace(RAW_UUID_GLOBAL_RE, (matched) => {
    const compact = matched.replace(/-/g, '').slice(0, 6).toUpperCase()
    return `#${compact}`
  })
}

export function toShortRef(rawId: string | null | undefined, prefix = 'REL'): string {
  if (!rawId || typeof rawId !== 'string') return `${prefix}-000000`
  const compact = rawId
    .replace(/[^0-9a-zA-Z]/g, '')
    .slice(0, 6)
    .toUpperCase()
  return `${prefix}-${compact || '000000'}`
}

/** 核验必签协议版本印章（TERMS / DPA / PRIVACY 最新版本）是否全部存在。 */
export function hasValidLegalConsentStamp(cookieValue: string | null | undefined): boolean {
  if (!cookieValue || typeof cookieValue !== 'string') return false
  const acceptedEntries = new Set(
    cookieValue
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  )
  return DEFAULT_REQUIRED_LEGAL_DOCS.every((kind) => acceptedEntries.has(`${kind}:${LEGAL_DOC_CATALOG[kind].version}`))
}

export interface EffectiveNotificationPrefView {
  readonly channels: readonly string[] | null
  readonly digest: boolean | null
  readonly timeZone: string | null
}

export interface PushDeviceItemView {
  readonly status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'
  readonly label: string | null
}

export interface InquiryEscalationView {
  readonly remindMinutes: number
  readonly escalateMinutes: number
}

export interface ReleaseRowView {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly qaStatus: string | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly publishedAt: string | null
  readonly createdAt: string
}

export interface ReleasesSnapshotView {
  readonly site: {
    readonly id: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly currentReleaseId: string | null
    readonly draftPageCount: number
  } | null
  readonly releases: readonly ReleaseRowView[]
}

export interface QaFindingView {
  readonly severity: 'BLOCKER' | 'WARNING'
  readonly code: string
  readonly locale: string | null
  readonly pointer: string | null
  readonly message: string
}

export interface ReleaseQaReportView {
  readonly status: 'RUNNING' | 'PASSED' | 'FAILED'
  readonly blockingCount: number
  readonly warningCount: number
  readonly findings: readonly QaFindingView[]
}

export interface SiteDomainRowView {
  readonly hostname: string
  readonly isPrimary: boolean
  readonly status: string
  readonly sslStatus: string | null
  readonly failureReason: string | null
}

export interface SiteDomainsSnapshotView {
  readonly siteId: string | null
  readonly domains: readonly SiteDomainRowView[]
}

export interface SiteInquirySettingsView {
  readonly configured: boolean
  readonly hasRequiredContactFields: boolean
}

export interface KybStatusCaseView {
  readonly status: 'NOT_SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'NEEDS_INFO' | 'REJECTED'
  readonly reviewRound: number
}

export interface ServerPublishValidationFinding {
  readonly severity: 'BLOCKER' | 'WARNING'
  readonly code: string
  readonly message: string
  readonly fixHref: RemediationHref
}

export type ParsedPublishOutcome =
  | { readonly ok: true; readonly release: ReleaseRowView }
  | {
      readonly ok: false
      readonly kind: 'validation_failed'
      readonly findings: readonly ServerPublishValidationFinding[]
    }
  | { readonly ok: false; readonly kind: 'server_failed' | 'forbidden' }

export function parseEffectivePreferenceResponse(payload: unknown): EffectiveNotificationPrefView | null {
  if (!isPlainRecord(payload) || !isPlainRecord(payload.preference)) return null
  const pref = payload.preference
  const channels =
    pref.channels === null ? null : Array.isArray(pref.channels) && pref.channels.every((c) => typeof c === 'string') ? (pref.channels as string[]) : undefined
  if (channels === undefined) return null
  const digest = pref.digest === null || typeof pref.digest === 'boolean' ? pref.digest : null
  const timeZone = typeof pref.timeZone === 'string' ? pref.timeZone : null
  return { channels, digest, timeZone }
}

export interface InquiryChannelChoice {
  /** 读出来时已有的渠道：本页没有开关的渠道原样保留 */
  readonly loadedChannels: readonly string[] | null
  readonly emailSelected: boolean
  readonly emailMode: 'instant' | 'digest'
  readonly webPushSelected: boolean
  readonly remindMinutes: number
  readonly escalateMinutes: number
}

/** 分别保存本人的询盘通知渠道与企业的未读提醒时限（后者只有管理者可改），各自如实报告结果。 */
export async function saveInquiryChannelChoice(
  choice: InquiryChannelChoice,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<{ readonly channelsSaved: boolean; readonly timersSaved: boolean }> {
  const channels = (choice.loadedChannels ?? []).filter((c) => c !== 'IN_APP' && c !== 'EMAIL' && c !== 'WEB_PUSH')
  if (choice.emailSelected) channels.push('EMAIL')
  if (choice.webPushSelected) channels.push('WEB_PUSH')
  const save = (url: string, method: 'PUT' | 'POST', body: unknown) =>
    send(url, {
      method,
      mode: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }).then(
      (res) => res.ok,
      () => false,
    )
  const channelsSaved = await save('/api/notifications/preferences', 'PUT', {
    preferences: [{ eventType: 'inquiry.received', channels, digest: choice.emailSelected && choice.emailMode === 'digest' }],
  })
  const timersSaved = await save('/api/notifications/inquiry-escalation', 'POST', {
    remindMinutes: choice.remindMinutes,
    escalateMinutes: choice.escalateMinutes,
  })
  return { channelsSaved, timersSaved }
}

export function parsePushDevicesResponse(payload: unknown): readonly PushDeviceItemView[] | null {
  if (!isPlainRecord(payload) || !Array.isArray(payload.items)) return null
  const out: PushDeviceItemView[] = []
  for (const item of payload.items) {
    if (!isPlainRecord(item)) return null
    const status = item.status
    if (status !== 'ACTIVE' && status !== 'EXPIRED' && status !== 'REVOKED') return null
    out.push({
      status,
      label: typeof item.label === 'string' ? redactUuidText(item.label) : null,
    })
  }
  return out
}

export function parseInquiryEscalationResponse(payload: unknown): InquiryEscalationView | null {
  if (!isPlainRecord(payload)) return null
  const remind = payload.remindMinutes
  const escalate = payload.escalateMinutes
  if (typeof remind !== 'number' || !Number.isInteger(remind) || remind < 1 || remind > 1440) return null
  if (typeof escalate !== 'number' || !Number.isInteger(escalate) || escalate < 1 || escalate > 10080) return null
  return { remindMinutes: remind, escalateMinutes: escalate }
}

function parseReleaseRow(raw: unknown): ReleaseRowView | null {
  if (!isPlainRecord(raw) || typeof raw.id !== 'string' || typeof raw.version !== 'number' || typeof raw.status !== 'string') {
    return null
  }
  return {
    id: raw.id,
    version: Number(raw.version),
    status: raw.status,
    qaStatus: typeof raw.qaStatus === 'string' ? raw.qaStatus : null,
    blockingCount: typeof raw.blockingCount === 'number' ? raw.blockingCount : 0,
    warningCount: typeof raw.warningCount === 'number' ? raw.warningCount : 0,
    publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
  }
}

export function parseSiteReleasesResponse(payload: unknown): ReleasesSnapshotView | null {
  if (!isPlainRecord(payload) || !Array.isArray(payload.releases)) return null
  let site: ReleasesSnapshotView['site'] = null
  if (payload.site !== null && payload.site !== undefined) {
    if (!isPlainRecord(payload.site) || typeof payload.site.id !== 'string') return null
    site = {
      id: payload.site.id,
      defaultLocale: typeof payload.site.defaultLocale === 'string' ? payload.site.defaultLocale : 'en',
      locales: Array.isArray(payload.site.locales) ? payload.site.locales.filter((x): x is string => typeof x === 'string') : ['en'],
      currentReleaseId: typeof payload.site.currentReleaseId === 'string' ? payload.site.currentReleaseId : null,
      draftPageCount: typeof payload.site.draftPageCount === 'number' ? payload.site.draftPageCount : 0,
    }
  }
  const releases: ReleaseRowView[] = []
  for (const item of payload.releases) {
    const row = parseReleaseRow(item)
    if (!row) return null
    releases.push(row)
  }
  return { site, releases }
}

export function parseReleaseQaReportResponse(payload: unknown): { readonly report: ReleaseQaReportView | null } | null {
  if (!isPlainRecord(payload)) return null
  if (payload.report === null) return { report: null }
  if (!isPlainRecord(payload.report)) return null
  const r = payload.report
  if (r.status !== 'RUNNING' && r.status !== 'PASSED' && r.status !== 'FAILED') return null
  if (!Array.isArray(r.findings)) return null
  const findings: QaFindingView[] = []
  for (const f of r.findings) {
    if (!isPlainRecord(f) || (f.severity !== 'BLOCKER' && f.severity !== 'WARNING') || typeof f.code !== 'string' || typeof f.message !== 'string') {
      return null
    }
    findings.push({
      severity: f.severity,
      code: f.code,
      locale: typeof f.locale === 'string' ? f.locale : null,
      pointer: typeof f.pointer === 'string' ? redactUuidText(f.pointer) : null,
      message: redactUuidText(f.message),
    })
  }
  return {
    report: {
      status: r.status,
      blockingCount: typeof r.blockingCount === 'number' ? r.blockingCount : 0,
      warningCount: typeof r.warningCount === 'number' ? r.warningCount : 0,
      findings,
    },
  }
}

export function parseSiteDomainsResponse(payload: unknown): SiteDomainsSnapshotView | null {
  if (!isPlainRecord(payload) || !Array.isArray(payload.domains)) return null
  const domains: SiteDomainRowView[] = []
  for (const d of payload.domains) {
    if (!isPlainRecord(d) || typeof d.hostname !== 'string' || typeof d.status !== 'string') return null
    domains.push({
      hostname: redactUuidText(d.hostname.trim()),
      isPrimary: Boolean(d.isPrimary),
      status: d.status,
      sslStatus: typeof d.sslStatus === 'string' ? d.sslStatus : null,
      failureReason: typeof d.failureReason === 'string' ? d.failureReason : null,
    })
  }
  return {
    siteId: typeof payload.siteId === 'string' ? payload.siteId : null,
    domains,
  }
}

export function parseSiteInquirySettingsResponse(payload: unknown): SiteInquirySettingsView | null {
  if (!isPlainRecord(payload) || typeof payload.configured !== 'boolean') return null
  let hasRequiredContactFields = false
  if (isPlainRecord(payload.inquiryForm) && Array.isArray(payload.inquiryForm.fields)) {
    const keys = new Set(
      payload.inquiryForm.fields.map((field) => (isPlainRecord(field) && typeof field.key === 'string' ? field.key : '')).filter((k) => k.length > 0),
    )
    hasRequiredContactFields = keys.has('email') && keys.has('message')
  }
  return {
    configured: payload.configured,
    hasRequiredContactFields,
  }
}

export function parseKybStatusResponse(payload: unknown): { readonly case: KybStatusCaseView | null } | null {
  if (!isPlainRecord(payload)) return null
  if (payload.case === null) return { case: null }
  if (!isPlainRecord(payload.case)) return null
  const st = payload.case.status
  if (st !== 'NOT_SUBMITTED' && st !== 'IN_REVIEW' && st !== 'APPROVED' && st !== 'NEEDS_INFO' && st !== 'REJECTED') {
    return null
  }
  return {
    case: {
      status: st,
      reviewRound: typeof payload.case.reviewRound === 'number' ? payload.case.reviewRound : 1,
    },
  }
}

function normalizeRemediationHref(rawUrl: unknown, code: string): RemediationHref {
  // a finding about a text leads to that page or that product
  if (typeof rawUrl === 'string' && /^\/(editor\?pageId=|facts\?product=|products\/new-sku\?tab=copy&product=)[\w=&?-]+$/.test(rawUrl))
    return rawUrl as RemediationHref
  const allowed: readonly RemediationHref[] = [
    '/facts',
    '/editor',
    '/products/catalog',
    '/site/domains',
    '/site/languages',
    '/settings/ai/consent',
    '/settings',
    '/seo',
  ]
  if (typeof rawUrl === 'string' && (allowed as readonly string[]).includes(rawUrl)) {
    return rawUrl as RemediationHref
  }
  return mapQaFindingRemediationHref(code, null)
}

export function parsePublishReleaseOutcome(httpStatus: number, payload: unknown): ParsedPublishOutcome {
  if (httpStatus >= 200 && httpStatus < 300 && isPlainRecord(payload) && payload.ok === true) {
    const release = parseReleaseRow(payload.release)
    if (release) return { ok: true, release }
  }
  if (httpStatus === 422 && isPlainRecord(payload) && payload.ok === false && payload.code === 'validation_failed') {
    const rawFindings = Array.isArray(payload.findings) ? payload.findings : []
    const findings: ServerPublishValidationFinding[] = []
    for (const f of rawFindings) {
      if (!isPlainRecord(f) || typeof f.code !== 'string' || typeof f.message !== 'string') continue
      const severity = f.severity === 'WARNING' ? 'WARNING' : 'BLOCKER'
      findings.push({
        severity,
        code: f.code,
        message: redactUuidText(f.message),
        fixHref: normalizeRemediationHref(f.fixUrl, f.code),
      })
    }
    return { ok: false, kind: 'validation_failed', findings }
  }
  if (httpStatus === 403 && isPlainRecord(payload) && payload.code === 'forbidden') {
    return { ok: false, kind: 'forbidden' }
  }
  return { ok: false, kind: 'server_failed' }
}

export function mapQaFindingRemediationHref(code: string, pointer: string | null): RemediationHref {
  const upper = code.toUpperCase()
  const lowerPtr = (pointer ?? '').toLowerCase()
  if (upper.startsWith('FACT_') || upper.startsWith('CERT_') || upper.includes('CERTIFICATE') || lowerPtr.startsWith('/facts')) {
    return '/facts'
  }
  if (upper.startsWith('SEO_') || upper.startsWith('SITEMAP_') || upper.startsWith('META_') || lowerPtr.includes('metadescription')) {
    return '/seo'
  }
  if (upper.startsWith('LEGAL_') || upper.startsWith('CONSENT_')) {
    return '/settings/ai/consent'
  }
  if (upper.startsWith('DOMAIN_') || upper.startsWith('SSL_')) {
    return '/site/domains'
  }
  if (upper.startsWith('CONTACT_') || upper.startsWith('INQUIRY_')) {
    return '/settings'
  }
  return '/editor'
}

export interface PreflightBlockerItem {
  readonly slotKey: string
  readonly pillar: PreflightPillarKey
  readonly severity: 'BLOCKER'
  readonly code: string
  readonly location: string | null
  readonly message: string
  readonly fixHref: RemediationHref
}

export interface PreflightWarningItem {
  readonly slotKey: string
  readonly pillar: PreflightPillarKey
  readonly code: string
  readonly location: string | null
  readonly message: string
  readonly fixHref: RemediationHref
}

export interface PillarEvaluation {
  readonly key: PreflightPillarKey
  readonly status: PillarCheckStatus
  readonly manageHref: RemediationHref
  /** Replaces the standard wording for the status. */
  readonly note?: string
  readonly activeCustomDomainHostname: string | null
}

export interface PreflightChecklistEvaluation {
  readonly overallState: Exclude<PreflightOverallState, 'done'>
  readonly canPublish: boolean
  readonly pillars: Record<PreflightPillarKey, PillarEvaluation>
  readonly blockers: readonly PreflightBlockerItem[]
  readonly warnings: readonly PreflightWarningItem[]
  readonly activeCustomDomainHostname: string | null
}

export interface PreflightEvaluationInput {
  /** why buyers may not get through the inquiry form although the merchant's own settings are complete */
  readonly buyerFormNote?: string | null
  readonly qaPhase: PanelPhase
  readonly releasesSnapshot: ReleasesSnapshotView | null
  readonly qaReport: ReleaseQaReportView | null
  readonly serverPublishBlockers: readonly ServerPublishValidationFinding[]
  /** what the next publish would mention without refusing it */
  readonly mentions?: readonly ServerPublishValidationFinding[]
  readonly legalConsentActive: boolean
  /** Agreement kinds and versions in force that are not signed yet, as stored. */
  readonly pendingAgreements?: string | null
  readonly domainsPhase: PanelPhase
  readonly domainsSnapshot: SiteDomainsSnapshotView | null
  readonly inquirySettingsPhase: PanelPhase
  readonly inquirySettings: SiteInquirySettingsView | null
  readonly externalChannelsDisabled: boolean
  readonly fallbackMessages: {
    readonly missingReleaseCandidate: string
    readonly missingQaReport: string
    readonly qaBlockedSummary: string
    readonly legalPending: string
    readonly domainUnprovisioned: string
    readonly domainFailedPrefix: string
    readonly contactUnconfigured: string
  }
}

export function selectPreflightCandidateRelease(snapshot: ReleasesSnapshotView | null): ReleaseRowView | null {
  if (!snapshot || snapshot.releases.length === 0) return null
  if (snapshot.site?.currentReleaseId) {
    const newest = snapshot.releases[0]
    if (newest) return newest
  }
  return snapshot.releases[0] ?? null
}

export function evaluatePreflightChecklist(input: PreflightEvaluationInput): PreflightChecklistEvaluation {
  const blockers: PreflightBlockerItem[] = []
  const warnings: PreflightWarningItem[] = []

  // 1. 发布质检报告（qa_report）
  let qaStatus: PillarCheckStatus = 'loading'
  let qaNote: string | undefined
  if (input.qaPhase === 'loading') {
    qaStatus = 'loading'
  } else if (input.qaPhase === 'error' || !input.releasesSnapshot) {
    qaStatus = 'error'
  } else if (input.serverPublishBlockers.length > 0) {
    qaStatus = 'blocked'
    input.serverPublishBlockers.forEach((finding, index) => {
      if (finding.severity === 'WARNING') {
        warnings.push({
          slotKey: `srv-warn-${index}-${finding.code}`,
          pillar: 'qa_report',
          code: finding.code,
          location: null,
          message: finding.message,
          fixHref: finding.fixHref,
        })
      } else {
        blockers.push({
          slotKey: `srv-blk-${index}-${finding.code}`,
          pillar: 'qa_report',
          severity: 'BLOCKER',
          code: finding.code,
          location: null,
          message: finding.message,
          fixHref: finding.fixHref,
        })
      }
    })
    if (!blockers.some((b) => b.pillar === 'qa_report')) {
      blockers.push({
        slotKey: 'srv-blk-fallback',
        pillar: 'qa_report',
        severity: 'BLOCKER',
        code: 'QA_VALIDATION_FAILED',
        location: null,
        message: input.fallbackMessages.qaBlockedSummary,
        fixHref: '/facts',
      })
    }
  } else {
    const candidate = selectPreflightCandidateRelease(input.releasesSnapshot)
    if (!candidate) {
      // Releases only exist once something was published, so the first one cannot be required beforehand.
      // Publishing runs the same checks on the server and switches nothing if one of them fails.
      qaStatus = 'warning'
      qaNote = input.fallbackMessages.missingReleaseCandidate
    } else {
      const report = input.qaReport
      const reportBlockers = (report?.findings ?? []).filter((f) => f.severity === 'BLOCKER')
      const reportWarnings = (report?.findings ?? []).filter((f) => f.severity === 'WARNING')

      reportWarnings.forEach((w, idx) => {
        warnings.push({
          slotKey: `qa-warn-${idx}-${w.code}`,
          pillar: 'qa_report',
          code: w.code,
          location: w.pointer,
          message: w.message,
          fixHref: mapQaFindingRemediationHref(w.code, w.pointer),
        })
      })

      if (!report && candidate.qaStatus !== 'PASSED') {
        qaStatus = 'blocked'
        blockers.push({
          slotKey: 'qa-missing-report',
          pillar: 'qa_report',
          severity: 'BLOCKER',
          code: 'QA_REPORT_MISSING',
          location: '/editor',
          message: input.fallbackMessages.missingQaReport,
          fixHref: '/editor',
        })
      } else if (
        (report && report.status !== 'PASSED') ||
        candidate.qaStatus === 'FAILED' ||
        (report?.blockingCount ?? candidate.blockingCount) > 0 ||
        reportBlockers.length > 0
      ) {
        qaStatus = 'blocked'
        if (reportBlockers.length > 0) {
          reportBlockers.forEach((b, idx) => {
            blockers.push({
              slotKey: `qa-blk-${idx}-${b.code}`,
              pillar: 'qa_report',
              severity: 'BLOCKER',
              code: b.code,
              location: b.pointer,
              message: b.message,
              fixHref: mapQaFindingRemediationHref(b.code, b.pointer),
            })
          })
        } else {
          blockers.push({
            slotKey: 'qa-blk-summary',
            pillar: 'qa_report',
            severity: 'BLOCKER',
            code: 'QA_CHECKS_BLOCKED',
            location: '/editor',
            message: input.fallbackMessages.qaBlockedSummary,
            fixHref: '/editor',
          })
        }
      } else if ((report?.warningCount ?? candidate.warningCount) > 0 || reportWarnings.length > 0) {
        qaStatus = 'warning'
      } else {
        qaStatus = 'pass'
      }
    }
  }

  // 2. 必签协议与数据处理授权（legal_agreement）
  let legalStatus: PillarCheckStatus = 'blocked'
  if (input.legalConsentActive) {
    legalStatus = 'pass'
  }
  if (!input.legalConsentActive) {
    blockers.push({
      slotKey: 'legal-pending',
      pillar: 'legal_agreement',
      severity: 'BLOCKER',
      code: 'LEGAL_AGREEMENT_PENDING',
      location: input.pendingAgreements ?? null,
      message: input.fallbackMessages.legalPending,
      fixHref: '/settings/ai/consent',
    })
  }

  // 3. 域名与访问路由（domain）
  let domainStatus: PillarCheckStatus = 'loading'
  let activeCustomDomainHostname: string | null = null
  if (input.domainsPhase === 'loading') {
    domainStatus = 'loading'
  } else if (input.domainsPhase === 'error' || !input.domainsSnapshot) {
    domainStatus = 'error'
  } else {
    const hasProvisionedSite = Boolean(input.domainsSnapshot.siteId || input.releasesSnapshot?.site?.id)
    const activeRecords = input.domainsSnapshot.domains.filter((d) => d.status !== 'REMOVED')
    const failedDomains = activeRecords.filter(
      (d) =>
        d.status === 'FAILED' ||
        d.sslStatus === 'FAILED' ||
        d.sslStatus === 'EXPIRED' ||
        d.failureReason === 'CAA_RESTRICTED' ||
        d.failureReason === 'HOSTNAME_IN_USE' ||
        d.failureReason === 'CERTIFICATE_FAILED' ||
        d.failureReason === 'SAFE_BROWSING_FLAGGED',
    )
    const verifiedCustom = activeRecords.filter((d) => d.status === 'ACTIVE' && (d.sslStatus === 'ACTIVE' || d.sslStatus === null))
    const pendingCustom = activeRecords.filter(
      (d) => d.status === 'PENDING_DNS' || d.status === 'VERIFYING' || d.sslStatus === 'PENDING' || d.sslStatus === 'ISSUING',
    )

    if (!hasProvisionedSite) {
      domainStatus = 'blocked'
      blockers.push({
        slotKey: 'domain-unprovisioned',
        pillar: 'domain',
        severity: 'BLOCKER',
        code: 'SITE_ROUTING_UNPROVISIONED',
        location: '/site/domains',
        message: input.fallbackMessages.domainUnprovisioned,
        fixHref: '/site/domains',
      })
    } else if (failedDomains.length > 0) {
      domainStatus = 'blocked'
      failedDomains.forEach((d, idx) => {
        blockers.push({
          slotKey: `domain-failed-${idx}-${d.hostname}`,
          pillar: 'domain',
          severity: 'BLOCKER',
          code: d.failureReason ?? 'DOMAIN_VERIFICATION_FAILED',
          location: d.hostname,
          message: `${input.fallbackMessages.domainFailedPrefix} ${d.hostname}${d.failureReason ? ` (${d.failureReason})` : ''}`,
          fixHref: '/site/domains',
        })
      })
    } else {
      activeCustomDomainHostname = verifiedCustom[0]?.hostname ?? null
      domainStatus = pendingCustom.length > 0 ? 'warning' : 'pass'
    }
  }

  // 4. 经营与询盘联系方式配置（contact_info）
  let contactStatus: PillarCheckStatus = 'loading'
  if (input.inquirySettingsPhase === 'loading') {
    contactStatus = 'loading'
  } else if (input.inquirySettingsPhase === 'error' || !input.inquirySettings) {
    contactStatus = 'error'
  } else if (!input.inquirySettings.configured || !input.inquirySettings.hasRequiredContactFields) {
    contactStatus = 'blocked'
    blockers.push({
      slotKey: 'contact-unconfigured',
      pillar: 'contact_info',
      severity: 'BLOCKER',
      code: 'CONTACT_INQUIRY_UNCONFIGURED',
      location: '/settings',
      message: input.fallbackMessages.contactUnconfigured,
      fixHref: '/settings',
    })
  } else if (input.externalChannelsDisabled) {
    contactStatus = 'warning'
  } else {
    contactStatus = 'pass'
  }

  const formNote = contactStatus === 'pass' || contactStatus === 'warning' ? (input.buyerFormNote ?? undefined) : undefined
  if (formNote) contactStatus = 'warning'

  const pillars: Record<PreflightPillarKey, PillarEvaluation> = {
    qa_report: { key: 'qa_report', status: qaStatus, manageHref: '/editor', activeCustomDomainHostname: null, note: qaNote },
    legal_agreement: { key: 'legal_agreement', status: legalStatus, manageHref: '/legal-hold?next=/onboarding/preflight', activeCustomDomainHostname: null },
    domain: { key: 'domain', status: domainStatus, manageHref: '/site/domains', activeCustomDomainHostname },
    contact_info: { key: 'contact_info', status: contactStatus, manageHref: '/editor/form-designer', activeCustomDomainHostname: null, note: formNote },
  }

  const statuses = [qaStatus, legalStatus, domainStatus, contactStatus]
  ;(input.mentions ?? []).forEach((finding, index) => {
    warnings.push({
      slotKey: `mention-${index}-${finding.code}`,
      pillar: 'qa_report',
      code: finding.code,
      location: null,
      message: finding.message,
      fixHref: finding.fixHref,
    })
  })

  let overallState: Exclude<PreflightOverallState, 'done'> = 'ready'
  if (statuses.includes('loading')) {
    overallState = 'loading'
  } else if (statuses.includes('error')) {
    overallState = 'error'
  } else if (statuses.includes('blocked') || blockers.length > 0) {
    overallState = 'qahold'
  } else {
    overallState = 'ready'
  }

  return {
    overallState,
    canPublish: overallState === 'ready',
    pillars,
    blockers,
    warnings,
    activeCustomDomainHostname,
  }
}

export interface PostPublishTodoItem {
  readonly key: PostPublishTodoKey
  readonly status: PostPublishTodoStatus
  readonly href: '/site/domains' | '/settings/kyb' | '/settings/notifications' | '/seo'
}

export interface PostPublishTodosInput {
  readonly domainsPhase: PanelPhase
  readonly hasActiveCustomDomain: boolean
  readonly kybPhase: PanelPhase
  readonly kybCase: KybStatusCaseView | null
  readonly escalationPhase: PanelPhase
  readonly channelsConfirmed: boolean
  readonly webPushSelected: boolean
  readonly activePushDeviceCount: number
  readonly qaPhase: PanelPhase
  readonly publishedWarningCount: number
}

/** 根据真实接口快照派生上线后跟进待办；任何接口不可读（error/loading/403）一律标记 unknown，绝不伪造 completed。 */
export function buildPostPublishTodos(input: PostPublishTodosInput): readonly PostPublishTodoItem[] {
  const customDomainStatus: PostPublishTodoStatus = input.domainsPhase !== 'ready' ? 'unknown' : input.hasActiveCustomDomain ? 'completed' : 'pending'

  const kybStatus: PostPublishTodoStatus = input.kybPhase !== 'ready' ? 'unknown' : input.kybCase?.status === 'APPROVED' ? 'completed' : 'pending'

  const escalationStatus: PostPublishTodoStatus =
    input.escalationPhase !== 'ready'
      ? 'unknown'
      : input.channelsConfirmed && (!input.webPushSelected || input.activePushDeviceCount > 0)
        ? 'completed'
        : 'pending'

  const seoStatus: PostPublishTodoStatus = input.qaPhase !== 'ready' ? 'unknown' : input.publishedWarningCount === 0 ? 'completed' : 'pending'

  return [
    { key: 'custom_domain', status: customDomainStatus, href: '/site/domains' },
    { key: 'kyb_verification', status: kybStatus, href: '/settings/kyb' },
    { key: 'inquiry_escalation', status: escalationStatus, href: '/settings/notifications' },
    { key: 'seo_review', status: seoStatus, href: '/seo' },
  ]
}
