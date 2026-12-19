// RSC 安全纯领域模型：一键自助诊断分级、主机名校验、敏感凭据/UUID 自动脱敏与支持工单严格五键载荷构造（严禁添加客户端指令或硬编码色值）。
import { z } from 'zod'
import { analyzeHelpRedaction } from '@/components/ui/help-redaction'

export type DiagnosticsLocale = 'zh-CN' | 'en'
export type DiagnosticStatus = 'PASS' | 'WARN' | 'FAIL' | 'UNAVAILABLE'
export type DiagnosticCheckId = 'API_HEALTH' | 'DOMAIN_TLS' | 'SITE_RELEASE' | 'EXTERNAL_PROBES'
export type DiagnosticFixHref = '/site/domains' | '/site/releases' | '/help'

export const DIAGNOSTIC_TICKET_CATEGORIES = ['SITE', 'GENERAL'] as const
export type DiagnosticTicketCategory = (typeof DIAGNOSTIC_TICKET_CATEGORIES)[number]

export const DIAGNOSTIC_TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const
export type DiagnosticTicketPriority = (typeof DIAGNOSTIC_TICKET_PRIORITIES)[number]

export type DiagnosticHttpErrorKind = 'login' | 'forbidden' | 'conflict' | 'invalid_input' | 'unavailable'

export type ProbeHttpInput = { readonly okHttp: boolean; readonly status: number; readonly payload: unknown } | { readonly networkError: true }

export type HealthReasonCode = 'healthy' | 'health_degraded' | 'db_down' | 'health_unreachable'

export interface HealthCheckEvaluation {
  readonly checkId: 'API_HEALTH'
  readonly status: DiagnosticStatus
  readonly dbState: 'ok' | 'down' | 'degraded' | 'unknown'
  readonly profile: string | null
  readonly reasonCode: HealthReasonCode
  readonly fixHref: '/help'
}

export type DomainFailureReasonCode = 'DNS_RECORD_MISMATCH' | 'CAA_RESTRICTED' | 'HOSTNAME_IN_USE' | 'CERTIFICATE_FAILED' | 'SAFE_BROWSING_FLAGGED' | 'OTHER'

export type DomainsReasonCode =
  | 'domain_tls_active'
  | 'no_custom_domain_bound'
  | 'domain_pending_dns_or_tls'
  | 'target_domain_unbound'
  | 'domain_tls_failed'
  | 'domains_forbidden'
  | 'domains_unauthenticated'
  | 'domains_unavailable'

export interface DomainsCheckEvaluation {
  readonly checkId: 'DOMAIN_TLS'
  readonly status: DiagnosticStatus
  readonly boundCount: number
  readonly activeTlsCount: number
  readonly primaryHostname: string | null
  readonly failureReason: DomainFailureReasonCode | null
  readonly externalDnsProbeNotice: boolean
  readonly reasonCode: DomainsReasonCode
  readonly fixHref: '/site/domains'
}

export type ReleasesReasonCode =
  | 'live_release_healthy'
  | 'site_uninitialized'
  | 'no_live_release_yet'
  | 'no_live_release_qa_blocked'
  | 'live_release_degraded'
  | 'live_with_pending_or_warnings'
  | 'releases_forbidden'
  | 'releases_unauthenticated'
  | 'releases_unavailable'

export interface ReleasesCheckEvaluation {
  readonly checkId: 'SITE_RELEASE'
  readonly status: DiagnosticStatus
  readonly hasSite: boolean
  readonly liveVersion: number | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly pendingDraftCount: number
  readonly reasonCode: ReleasesReasonCode
  readonly fixHref: '/site/releases'
}

export interface ExternalProbesCheckEvaluation {
  readonly checkId: 'EXTERNAL_PROBES'
  readonly status: 'UNAVAILABLE'
  readonly fixHref: '/help'
}

export interface DiagnosticRedactionCounts {
  readonly email: number
  readonly bearer: number
  readonly token: number
  readonly phone: number
  readonly uuid: number
}

export interface DiagnosticRedactionResult {
  readonly redactedText: string
  readonly totalRedacted: number
  readonly counts: DiagnosticRedactionCounts
}

export interface DiagnosticBundleCheckLine {
  readonly checkId: DiagnosticCheckId
  readonly label: string
  readonly status: DiagnosticStatus
  readonly summary: string
  readonly fixHref: DiagnosticFixHref
}

const UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BEARER_HEADER_OR_TOKEN_RE = /(?:\bAuthorization\s*[:=]\s*)?\bBearer[ \t]+[A-Za-z0-9._~+/=-]{6,}/gi
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

const DOMAIN_FAILURE_REASONS = new Set<DomainFailureReasonCode>([
  'DNS_RECORD_MISMATCH',
  'CAA_RESTRICTED',
  'HOSTNAME_IN_USE',
  'CERTIFICATE_FAILED',
  'SAFE_BROWSING_FLAGGED',
  'OTHER',
])

const rawDomainRowSchema = z.object({
  hostname: z.string().min(1).max(512),
  isPrimary: z.boolean().optional(),
  status: z.string(),
  sslStatus: z.string().nullable().optional(),
  failureReason: z.string().nullable().optional(),
})

const rawDomainsPayloadSchema = z.object({
  siteId: z.string().nullable().optional(),
  domains: z.array(rawDomainRowSchema),
})

const rawReleaseRowSchema = z.object({
  id: z.string(),
  version: z.number().int().nonnegative(),
  status: z.string(),
  qaStatus: z.string().nullable().optional(),
  blockingCount: z.number().int().nonnegative().optional(),
  warningCount: z.number().int().nonnegative().optional(),
})

const rawReleasesPayloadSchema = z.object({
  site: z
    .object({
      id: z.string(),
      defaultLocale: z.string().optional(),
      locales: z.array(z.string()).optional(),
      currentReleaseId: z.string().nullable(),
    })
    .nullable(),
  releases: z.array(rawReleaseRowSchema),
})

const strictSupportTicketPayloadSchema = z.strictObject({
  category: z.enum(DIAGNOSTIC_TICKET_CATEGORIES),
  priority: z.enum(DIAGNOSTIC_TICKET_PRIORITIES),
  subject: z
    .string()
    .transform((val) => val.trim())
    .refine((val) => val.length > 0 && val.length <= 200),
  body: z
    .string()
    .transform((val) => val.trim())
    .refine((val) => val.length > 0 && val.length <= 8000),
  idempotencyKey: z
    .string()
    .transform((val) => val.trim())
    .refine((val) => val.length > 0 && val.length <= 128),
})

const rawTicketReceiptSchema = z.object({
  id: z.string().regex(UUID_EXACT_RE),
  status: z.enum(['OPEN', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED']),
})

/** 校验可选目标域名输入；空串表示巡检全部已绑定域名，单尾根点允许规范化去除。 */
export function validateTargetHostname(raw: string): { readonly valid: boolean; readonly normalized: string | null } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { valid: true, normalized: null }
  }
  if (trimmed === '.' || trimmed.includes('..') || trimmed.includes('[') || trimmed.includes(']') || trimmed.includes('://') || /[\s/\\?#:@]/.test(trimmed)) {
    return { valid: false, normalized: null }
  }
  const withoutTrailingDot = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed
  const lower = withoutTrailingDot.toLowerCase()
  if (!lower || lower.length > 253) {
    return { valid: false, normalized: null }
  }
  const labels = lower.split('.')
  if (labels.length < 2) {
    return { valid: false, normalized: null }
  }
  for (const label of labels) {
    if (!HOST_LABEL_RE.test(label)) {
      return { valid: false, normalized: null }
    }
  }
  return { valid: true, normalized: lower }
}

/** 剥离文本中的所有 36 位内部 UUID，并返回替换计数。 */
export function scrubDiagnosticUuids(text: string, replacement = '[REDACTED_UUID]'): { readonly text: string; readonly uuidCount: number } {
  if (!text) return { text: '', uuidCount: 0 }
  let uuidCount = 0
  UUID_GLOBAL_RE.lastIndex = 0
  const scrubbed = text.replace(UUID_GLOBAL_RE, () => {
    uuidCount += 1
    return replacement
  })
  return { text: scrubbed, uuidCount }
}

/** 对任意排障日志或摘要执行全量敏感脱敏：Bearer 认证头、36 位 UUID、API 密钥令牌、电子邮箱与电话号码。 */
export function redactDiagnosticText(raw: string): DiagnosticRedactionResult {
  if (!raw) {
    return {
      redactedText: '',
      totalRedacted: 0,
      counts: { email: 0, bearer: 0, token: 0, phone: 0, uuid: 0 },
    }
  }

  let bearerCount = 0
  BEARER_HEADER_OR_TOKEN_RE.lastIndex = 0
  const afterBearer = raw.replace(BEARER_HEADER_OR_TOKEN_RE, () => {
    bearerCount += 1
    return '[REDACTED_BEARER]'
  })

  const { text: afterUuid, uuidCount } = scrubDiagnosticUuids(afterBearer, '[REDACTED_UUID]')
  const preview = analyzeHelpRedaction(afterUuid)
  const normalizedAuthText = preview.redactedText.replaceAll('[REDACTED_CREDENTIAL]', '[REDACTED_TOKEN]')
  const finalSweep = scrubDiagnosticUuids(normalizedAuthText, '[REDACTED_UUID]')

  const counts: DiagnosticRedactionCounts = {
    email: preview.counts.email,
    bearer: bearerCount,
    token: preview.counts.credential,
    phone: preview.counts.phone,
    uuid: uuidCount + finalSweep.uuidCount,
  }

  return {
    redactedText: finalSweep.text,
    totalRedacted: counts.email + counts.bearer + counts.token + counts.phone + counts.uuid,
    counts,
  }
}

function sanitizeSafeProfile(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const clean = scrubDiagnosticUuids(raw.trim()).text
  if (!clean || clean.length > 32 || /[@\s]/.test(clean)) return null
  return clean
}

/** 评估 GET /api/health 探针结果。 */
export function evaluateHealthProbe(input: ProbeHttpInput): HealthCheckEvaluation {
  if ('networkError' in input) {
    return {
      checkId: 'API_HEALTH',
      status: 'UNAVAILABLE',
      dbState: 'unknown',
      profile: null,
      reasonCode: 'health_unreachable',
      fixHref: '/help',
    }
  }

  const record = input.payload && typeof input.payload === 'object' ? (input.payload as Record<string, unknown>) : null
  const profile = sanitizeSafeProfile(record?.profile)

  if (input.status === 501 || input.status === 502 || input.status === 504) {
    return {
      checkId: 'API_HEALTH',
      status: 'UNAVAILABLE',
      dbState: 'unknown',
      profile,
      reasonCode: 'health_unreachable',
      fixHref: '/help',
    }
  }

  if (input.status === 503 || record?.ok === false || record?.db === 'down') {
    return {
      checkId: 'API_HEALTH',
      status: 'FAIL',
      dbState: 'down',
      profile,
      reasonCode: 'db_down',
      fixHref: '/help',
    }
  }

  if (input.okHttp && record?.ok === true && record?.db === 'ok') {
    return {
      checkId: 'API_HEALTH',
      status: 'PASS',
      dbState: 'ok',
      profile,
      reasonCode: 'healthy',
      fixHref: '/help',
    }
  }

  return {
    checkId: 'API_HEALTH',
    status: 'WARN',
    dbState: 'degraded',
    profile,
    reasonCode: 'health_degraded',
    fixHref: '/help',
  }
}

function normalizeFailureReason(raw: string | null | undefined): DomainFailureReasonCode | null {
  if (!raw) return null
  if (DOMAIN_FAILURE_REASONS.has(raw as DomainFailureReasonCode)) {
    return raw as DomainFailureReasonCode
  }
  return 'OTHER'
}

/** 评估 GET /api/site/domains 域名解析与 TLS 证书巡检结果。 */
export function evaluateDomainsProbe(input: ProbeHttpInput, targetHostname?: string | null): DomainsCheckEvaluation {
  const normalizedTarget = targetHostname ? targetHostname.trim().toLowerCase() : null

  if ('networkError' in input || !input.okHttp) {
    const status = 'networkError' in input ? 0 : input.status
    const reasonCode: DomainsReasonCode = status === 403 ? 'domains_forbidden' : status === 401 ? 'domains_unauthenticated' : 'domains_unavailable'
    return {
      checkId: 'DOMAIN_TLS',
      status: 'UNAVAILABLE',
      boundCount: 0,
      activeTlsCount: 0,
      primaryHostname: normalizedTarget,
      failureReason: null,
      externalDnsProbeNotice: true,
      reasonCode,
      fixHref: '/site/domains',
    }
  }

  const parsed = rawDomainsPayloadSchema.safeParse(input.payload)
  if (!parsed.success) {
    return {
      checkId: 'DOMAIN_TLS',
      status: 'UNAVAILABLE',
      boundCount: 0,
      activeTlsCount: 0,
      primaryHostname: normalizedTarget,
      failureReason: null,
      externalDnsProbeNotice: true,
      reasonCode: 'domains_unavailable',
      fixHref: '/site/domains',
    }
  }

  const boundDomains = parsed.data.domains
    .filter((d) => d.status !== 'REMOVED')
    .map((d) => ({
      hostname: scrubDiagnosticUuids(d.hostname.trim().toLowerCase()).text,
      isPrimary: Boolean(d.isPrimary),
      status: d.status,
      sslStatus: d.sslStatus ?? null,
      failureReason: normalizeFailureReason(d.failureReason),
    }))

  const boundCount = boundDomains.length
  const activeTlsCount = boundDomains.filter((d) => d.status === 'ACTIVE' && d.sslStatus === 'ACTIVE').length
  const primaryCandidate = boundDomains.find((d) => d.isPrimary) ?? boundDomains[0] ?? null

  if (normalizedTarget) {
    const matched = boundDomains.find((d) => d.hostname === normalizedTarget)
    if (!matched) {
      return {
        checkId: 'DOMAIN_TLS',
        status: 'FAIL',
        boundCount,
        activeTlsCount,
        primaryHostname: normalizedTarget,
        failureReason: null,
        externalDnsProbeNotice: true,
        reasonCode: 'target_domain_unbound',
        fixHref: '/site/domains',
      }
    }

    if (matched.status === 'FAILED' || matched.sslStatus === 'FAILED' || matched.sslStatus === 'EXPIRED' || matched.failureReason !== null) {
      return {
        checkId: 'DOMAIN_TLS',
        status: 'FAIL',
        boundCount,
        activeTlsCount,
        primaryHostname: matched.hostname,
        failureReason: matched.failureReason ?? 'OTHER',
        externalDnsProbeNotice: true,
        reasonCode: 'domain_tls_failed',
        fixHref: '/site/domains',
      }
    }

    if (matched.status === 'ACTIVE' && matched.sslStatus === 'ACTIVE') {
      return {
        checkId: 'DOMAIN_TLS',
        status: 'PASS',
        boundCount,
        activeTlsCount,
        primaryHostname: matched.hostname,
        failureReason: null,
        externalDnsProbeNotice: true,
        reasonCode: 'domain_tls_active',
        fixHref: '/site/domains',
      }
    }

    return {
      checkId: 'DOMAIN_TLS',
      status: 'WARN',
      boundCount,
      activeTlsCount,
      primaryHostname: matched.hostname,
      failureReason: null,
      externalDnsProbeNotice: true,
      reasonCode: 'domain_pending_dns_or_tls',
      fixHref: '/site/domains',
    }
  }

  if (boundCount === 0) {
    return {
      checkId: 'DOMAIN_TLS',
      status: 'WARN',
      boundCount: 0,
      activeTlsCount: 0,
      primaryHostname: null,
      failureReason: null,
      externalDnsProbeNotice: true,
      reasonCode: 'no_custom_domain_bound',
      fixHref: '/site/domains',
    }
  }

  const failedDomain = boundDomains.find((d) => d.status === 'FAILED' || d.sslStatus === 'FAILED' || d.sslStatus === 'EXPIRED' || d.failureReason !== null)
  if (failedDomain) {
    return {
      checkId: 'DOMAIN_TLS',
      status: 'FAIL',
      boundCount,
      activeTlsCount,
      primaryHostname: failedDomain.hostname,
      failureReason: failedDomain.failureReason ?? 'OTHER',
      externalDnsProbeNotice: true,
      reasonCode: 'domain_tls_failed',
      fixHref: '/site/domains',
    }
  }

  if (activeTlsCount === boundCount && activeTlsCount > 0) {
    return {
      checkId: 'DOMAIN_TLS',
      status: 'PASS',
      boundCount,
      activeTlsCount,
      primaryHostname: primaryCandidate?.hostname ?? null,
      failureReason: null,
      externalDnsProbeNotice: true,
      reasonCode: 'domain_tls_active',
      fixHref: '/site/domains',
    }
  }

  return {
    checkId: 'DOMAIN_TLS',
    status: 'WARN',
    boundCount,
    activeTlsCount,
    primaryHostname: primaryCandidate?.hostname ?? null,
    failureReason: null,
    externalDnsProbeNotice: true,
    reasonCode: 'domain_pending_dns_or_tls',
    fixHref: '/site/domains',
  }
}

/** 评估 GET /api/site/releases 站点线上发布版本与质检健康度。 */
export function evaluateReleasesProbe(input: ProbeHttpInput): ReleasesCheckEvaluation {
  if ('networkError' in input || !input.okHttp) {
    const status = 'networkError' in input ? 0 : input.status
    const reasonCode: ReleasesReasonCode = status === 403 ? 'releases_forbidden' : status === 401 ? 'releases_unauthenticated' : 'releases_unavailable'
    return {
      checkId: 'SITE_RELEASE',
      status: 'UNAVAILABLE',
      hasSite: false,
      liveVersion: null,
      blockingCount: 0,
      warningCount: 0,
      pendingDraftCount: 0,
      reasonCode,
      fixHref: '/site/releases',
    }
  }

  const parsed = rawReleasesPayloadSchema.safeParse(input.payload)
  if (!parsed.success) {
    return {
      checkId: 'SITE_RELEASE',
      status: 'UNAVAILABLE',
      hasSite: false,
      liveVersion: null,
      blockingCount: 0,
      warningCount: 0,
      pendingDraftCount: 0,
      reasonCode: 'releases_unavailable',
      fixHref: '/site/releases',
    }
  }

  const { site, releases } = parsed.data
  if (!site) {
    return {
      checkId: 'SITE_RELEASE',
      status: 'WARN',
      hasSite: false,
      liveVersion: null,
      blockingCount: 0,
      warningCount: 0,
      pendingDraftCount: 0,
      reasonCode: 'site_uninitialized',
      fixHref: '/site/releases',
    }
  }

  const liveRelease = site.currentReleaseId ? (releases.find((r) => r.id === site.currentReleaseId) ?? null) : null
  const pendingDraftCount = releases.filter(
    (r) => r.id !== site.currentReleaseId && (r.status === 'DRAFT' || r.status === 'QUEUED' || r.status === 'BUILDING'),
  ).length
  const totalBlocking = releases.reduce((acc, r) => Math.max(acc, r.blockingCount ?? 0), 0)
  const totalWarnings = releases.reduce((acc, r) => Math.max(acc, r.warningCount ?? 0), 0)
  const anyFailedOrBlocked = releases.some((r) => r.status === 'FAILED' || r.qaStatus === 'FAILED' || (r.blockingCount ?? 0) > 0)

  if (!liveRelease) {
    if (anyFailedOrBlocked) {
      return {
        checkId: 'SITE_RELEASE',
        status: 'FAIL',
        hasSite: true,
        liveVersion: null,
        blockingCount: totalBlocking,
        warningCount: totalWarnings,
        pendingDraftCount,
        reasonCode: 'no_live_release_qa_blocked',
        fixHref: '/site/releases',
      }
    }
    return {
      checkId: 'SITE_RELEASE',
      status: 'WARN',
      hasSite: true,
      liveVersion: null,
      blockingCount: 0,
      warningCount: totalWarnings,
      pendingDraftCount,
      reasonCode: 'no_live_release_yet',
      fixHref: '/site/releases',
    }
  }

  const liveBlocking = liveRelease.blockingCount ?? 0
  const liveWarnings = liveRelease.warningCount ?? 0

  if (liveRelease.status === 'FAILED' || liveRelease.qaStatus === 'FAILED' || liveBlocking > 0) {
    return {
      checkId: 'SITE_RELEASE',
      status: 'FAIL',
      hasSite: true,
      liveVersion: liveRelease.version,
      blockingCount: liveBlocking,
      warningCount: liveWarnings,
      pendingDraftCount,
      reasonCode: 'live_release_degraded',
      fixHref: '/site/releases',
    }
  }

  if (liveWarnings > 0 || pendingDraftCount > 0 || anyFailedOrBlocked || totalWarnings > 0) {
    return {
      checkId: 'SITE_RELEASE',
      status: 'WARN',
      hasSite: true,
      liveVersion: liveRelease.version,
      blockingCount: totalBlocking,
      warningCount: Math.max(liveWarnings, totalWarnings),
      pendingDraftCount,
      reasonCode: 'live_with_pending_or_warnings',
      fixHref: '/site/releases',
    }
  }

  return {
    checkId: 'SITE_RELEASE',
    status: 'PASS',
    hasSite: true,
    liveVersion: liveRelease.version,
    blockingCount: 0,
    warningCount: 0,
    pendingDraftCount: 0,
    reasonCode: 'live_release_healthy',
    fixHref: '/site/releases',
  }
}

/** 外部支付网关与社媒渠道实时探针：未连接时诚实返回 UNAVAILABLE，绝不伪造通过或误判失败。 */
export function evaluateExternalChannelProbes(): ExternalProbesCheckEvaluation {
  return {
    checkId: 'EXTERNAL_PROBES',
    status: 'UNAVAILABLE',
    fixHref: '/help',
  }
}

/** 固定 UTC 时间格式渲染，避免服务端/客户端时区漂移。 */
export function formatDiagnosticUtcTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return `${parsed.toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

/** 组装自动脱敏后的诊断摘要包（不超过支持工单正文上限）。 */
export function buildRedactedDiagnosticBundle(input: {
  readonly locale: DiagnosticsLocale
  readonly checkedAtIso: string | null
  readonly targetHostname: string | null
  readonly checks: readonly DiagnosticBundleCheckLine[]
  readonly merchantNote: string
  readonly preScrubbedUuidCount?: number
}): DiagnosticRedactionResult {
  const isEn = input.locale === 'en'
  const utcLabel = formatDiagnosticUtcTimestamp(input.checkedAtIso) ?? (isEn ? 'Pending initial run' : '待完成首次巡检')
  const headerTitle = isEn ? '[Self-Diagnostics Summary]' : '【自助诊断巡检摘要】'
  const checkedLine = isEn ? `Checked At: ${utcLabel}` : `巡检时间：${utcLabel}`
  const hostLine = input.targetHostname
    ? isEn
      ? `Target Hostname: ${input.targetHostname}`
      : `指定核验域名：${input.targetHostname}`
    : isEn
      ? 'Target Scope: All bound domains & storefront runtime'
      : '巡检范围：全部已绑定域名与站点运行环境'

  const checkLines = input.checks.map((item) => `- [${item.status}] ${item.label}: ${item.summary} (${isEn ? 'Action' : '处理入口'}: ${item.fixHref})`)

  const trimmedNote = input.merchantNote.trim()
  const noteSection = trimmedNote ? ['', isEn ? '[Merchant Notes]' : '【补充现象与日志备注】', trimmedNote] : []

  const rawBundle = [headerTitle, checkedLine, hostLine, '', ...checkLines, ...noteSection].join('\n')
  const redacted = redactDiagnosticText(rawBundle)
  const extraUuids = Math.max(0, input.preScrubbedUuidCount ?? 0)
  const maxBodyChars = 7800
  const boundedText = redacted.redactedText.length > maxBodyChars ? `${redacted.redactedText.slice(0, maxBodyChars)}\n...[TRUNCATED]` : redacted.redactedText

  const counts: DiagnosticRedactionCounts = {
    ...redacted.counts,
    uuid: redacted.counts.uuid + extraUuids,
  }

  return {
    redactedText: boundedText,
    totalRedacted: redacted.totalRedacted + extraUuids,
    counts,
  }
}

/** 生成不含 36 位 UUID 格式的紧凑工单幂等键（12..128 字符）。 */
export function createDiagnosticIdempotencyKey(): string {
  const tsPart = Date.now().toString(36)
  const bytes = new Uint8Array(10)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `diag_tkt_${tsPart}_${hex}`
}

/** 构造严格对齐 POST /api/support/tickets z.strictObject 的五键脱敏载荷。 */
export function buildDiagnosticTicketPayload(input: {
  readonly category: DiagnosticTicketCategory
  readonly priority: DiagnosticTicketPriority
  readonly subject: string
  readonly bundleBody: string
  readonly idempotencyKey: string
}):
  | {
      readonly ok: true
      readonly payload: {
        readonly category: DiagnosticTicketCategory
        readonly priority: DiagnosticTicketPriority
        readonly subject: string
        readonly body: string
        readonly idempotencyKey: string
      }
    }
  | {
      readonly ok: false
      readonly error: 'subject_required' | 'subject_too_long' | 'body_required' | 'invalid_category' | 'invalid_priority' | 'invalid_idempotency_key'
    } {
  if (!DIAGNOSTIC_TICKET_CATEGORIES.includes(input.category)) {
    return { ok: false, error: 'invalid_category' }
  }
  if (!DIAGNOSTIC_TICKET_PRIORITIES.includes(input.priority)) {
    return { ok: false, error: 'invalid_priority' }
  }

  const cleanSubject = redactDiagnosticText(input.subject).redactedText.trim()
  if (!cleanSubject) {
    return { ok: false, error: 'subject_required' }
  }
  if (cleanSubject.length > 200) {
    return { ok: false, error: 'subject_too_long' }
  }

  const cleanBody = redactDiagnosticText(input.bundleBody).redactedText.trim().slice(0, 8000)
  if (!cleanBody) {
    return { ok: false, error: 'body_required' }
  }

  const cleanKey = scrubDiagnosticUuids(input.idempotencyKey.trim(), 'ref').text
  if (!cleanKey || cleanKey.length > 128) {
    return { ok: false, error: 'invalid_idempotency_key' }
  }

  const verified = strictSupportTicketPayloadSchema.safeParse({
    category: input.category,
    priority: input.priority,
    subject: cleanSubject,
    body: cleanBody,
    idempotencyKey: cleanKey,
  })
  if (!verified.success) {
    return { ok: false, error: 'subject_required' }
  }

  return {
    ok: true,
    payload: {
      category: verified.data.category,
      priority: verified.data.priority,
      subject: verified.data.subject,
      body: verified.data.body,
      idempotencyKey: verified.data.idempotencyKey,
    },
  }
}

/** 解析 POST /api/support/tickets 成功响应并转换为不含 36 位 UUID 的可读回执。 */
export function parseDiagnosticTicketReceipt(raw: unknown): { readonly refCode: string; readonly status: string } | null {
  const parsed = rawTicketReceiptSchema.safeParse(raw)
  if (!parsed.success) return null
  return {
    refCode: formatDiagnosticTicketRef(parsed.data.id),
    status: parsed.data.status,
  }
}

/** 将内部 36 位工单 UUID 转换为短参考编号（如 DIAG-TKT-CCCC77），彻底杜绝原始 UUID 暴露。 */
export function formatDiagnosticTicketRef(ticketId: string): string {
  const hexOnly = ticketId.replace(/[^0-9a-fA-F]/g, '').toUpperCase()
  const tail = hexOnly.length >= 6 ? hexOnly.slice(-6) : hexOnly.padStart(6, '0')
  return `DIAG-TKT-${tail}`
}

/** 映射支持工单 HTTP 错误码至前端双语提示分类。 */
export function classifyDiagnosticHttpError(status: number): DiagnosticHttpErrorKind {
  if (status === 401) return 'login'
  if (status === 403) return 'forbidden'
  if (status === 409) return 'conflict'
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'invalid_input'
  return 'unavailable'
}
