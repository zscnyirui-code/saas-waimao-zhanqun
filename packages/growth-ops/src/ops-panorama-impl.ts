// PKG-37 子模块：I1 运营台 360 全景、五队列吉隆坡时间、Feature Flag、模型预算开关与定向公告 + I2 侵权下线/反通知与执法协查登记 + I5/I6/J5 数据地图、子处理方 30 天预告、三国 72h 泄露倒计时、security.txt 与季度开源复查。

import { createHash, randomUUID } from 'node:crypto'
import { AppError, type AuditSink } from '@platform/core'
import type {
  DataBreachIncidentTimer,
  IpTakedownCase,
  MediaStudioAndOpsPanoramaSuite,
  OpsQueueName,
  Tenant360PanoramaView,
} from './media-studio-and-ops-panorama.ts'

const KL_TIME_ZONE = 'Asia/Kuala_Lumpur' as const
const SUBPROCESSOR_MIN_NOTICE_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

/** I5-05 马来西亚 PDPA(72h) / 新加坡 PDPA(3自然日=72h) / 越南 PDPD(72h) 法定监管通报上限小时数 */
const BREACH_DEADLINE_HOURS_BY_JURISDICTION: Readonly<Record<'MY' | 'SG' | 'VN', number>> = {
  MY: 72,
  SG: 72,
  VN: 72,
}

const klDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: KL_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function formatIsoToKlLocalTime(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) {
    throw new AppError('invalid_input', `invalid timestamp: ${iso}`)
  }
  const parts = klDateTimeFormatter.formatToParts(new Date(ms))
  const lookup = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '00'
  return `${lookup('year')}-${lookup('month')}-${lookup('day')} ${lookup('hour')}:${lookup('minute')}:${lookup('second')} +08:00`
}

interface StoredQueueItem {
  readonly itemId: string
  readonly tenantId: string
  readonly summaryZh: string
  readonly klLocalTime: string
}

interface StoredFeatureFlag {
  readonly enabledGlobally: boolean
  readonly allowedTenants: ReadonlySet<string>
  readonly allowedIndustries: ReadonlySet<string>
  readonly rolloutPercentage: number
}

interface StoredAnnouncement {
  readonly id: string
  readonly titleZh: string
  readonly targetIndustries: ReadonlySet<string> | null
}

interface MutableIpTakedownCase {
  readonly caseId: string
  readonly tenantId: string
  readonly targetPageRoute: string
  readonly claimKind: 'COPYRIGHT' | 'TRADEMARK'
  readonly claimantName: string
  counterNoticeStatement: string | null
  status: IpTakedownCase['status']
}

interface StoredDataMapRecord {
  readonly dataCategory: string
  readonly purpose: string
  readonly legalBasis: string
  readonly storageRegion: string
  readonly retentionMonths: number
}

interface StoredSubprocessorRecord {
  readonly vendorName: string
  readonly serviceRole: string
  readonly dataRegion: string
  readonly announcedAtIso: string
  readonly effectiveAtIso: string
}

interface StoredOssReviewRecord {
  readonly componentName: string
  readonly quarter: string
  readonly currentLicense: string
  readonly approvedToKeep: boolean
  readonly actionRequired: string | null
}

function freezeIpCase(item: MutableIpTakedownCase): IpTakedownCase {
  return Object.freeze({
    caseId: item.caseId,
    tenantId: item.tenantId,
    targetPageRoute: item.targetPageRoute,
    claimKind: item.claimKind,
    status: item.status,
  })
}

export type OpsGovernancePanoramaPick = Omit<
  MediaStudioAndOpsPanoramaSuite,
  | 'evaluateSocialAccountHealth'
  | 'renderProgrammaticSocialCards'
  | 'assembleCarouselPost'
  | 'buildSlideshowVideoTimeline'
  | 'setVideoGenerationProvider'
  | 'generateShortClipViaAdapter'
  | 'diagnoseFunnelDropoff'
  | 'rebalanceNextWeekPillarsFromPerformance'
  | 'buildCrossPlatformSocialReport'
  | 'formatScheduledWeeklyDigestDelivery'
>

export function createOpsGovernancePanoramaPart(opts?: { readonly audit?: AuditSink; readonly now?: () => Date }): OpsGovernancePanoramaPick {
  const clock = opts?.now ?? (() => new Date())
  const tenantPanoramas = new Map<string, Tenant360PanoramaView>()
  const opsQueues = new Map<OpsQueueName, StoredQueueItem[]>([
    ['KYB_REVIEW', []],
    ['PAYMENT_RISK', []],
    ['ABUSE_REPORTS', []],
    ['BILLING_DISPUTES', []],
    ['COMPLIANCE_DSR', []],
  ])
  const featureFlags = new Map<string, StoredFeatureFlag>()
  const modelEndpointControls = new Map<string, { readonly enabled: boolean; readonly dailyCapMicrosUsd: number }>()
  const restrictedProviderEligibility = new Map<string, boolean>()
  const announcements: StoredAnnouncement[] = []
  const ipTakedownCases = new Map<string, MutableIpTakedownCase>()
  const dataMapEntries = new Map<string, StoredDataMapRecord>()
  const subprocessors: StoredSubprocessorRecord[] = []
  const ossReviews = new Map<string, StoredOssReviewRecord>()

  return {
    upsertTenantPanoramaSnapshot(snapshot): Tenant360PanoramaView {
      const tenantId = snapshot.tenantId.trim()
      if (!tenantId) {
        throw new AppError('invalid_input', 'tenantId is required for panorama snapshot')
      }
      const view: Tenant360PanoramaView = Object.freeze({
        tenantId,
        status: snapshot.status,
        trustLevel: snapshot.trustLevel,
        walletAvailableMicros: snapshot.walletAvailableMicros,
        restrictedModelEligible: snapshot.restrictedModelEligible,
        failedWorkflowCount: snapshot.failedWorkflowCount,
        displayTimeZone: KL_TIME_ZONE,
      })
      tenantPanoramas.set(tenantId, view)
      return view
    },

    searchTenantPanorama(query: string): readonly Tenant360PanoramaView[] {
      const q = query.trim().toLowerCase()
      const all = Array.from(tenantPanoramas.values())
      if (!q) {
        return all
      }
      return all.filter((view) => view.tenantId.toLowerCase().includes(q) || view.status.toLowerCase() === q || view.trustLevel.toLowerCase() === q)
    },

    enqueueOpsWorkItem(input): void {
      const bucket = opsQueues.get(input.queue)
      if (!bucket) {
        throw new AppError('invalid_input', `unknown ops queue: ${String(input.queue)}`)
      }
      const klLocalTime = formatIsoToKlLocalTime(input.createdAtIso)
      bucket.push({
        itemId: input.itemId,
        tenantId: input.tenantId,
        summaryZh: input.summaryZh,
        klLocalTime,
      })
    },

    listOpsQueueInKlTime(queue: OpsQueueName) {
      const bucket = opsQueues.get(queue)
      if (!bucket) {
        throw new AppError('invalid_input', `unknown ops queue: ${String(queue)}`)
      }
      return bucket.map((item) => ({
        itemId: item.itemId,
        tenantId: item.tenantId,
        summaryZh: item.summaryZh,
        klLocalTime: item.klLocalTime,
      }))
    },

    upsertFeatureFlag(input): void {
      const flagKey = input.flagKey.trim()
      if (!flagKey) {
        throw new AppError('invalid_input', 'flagKey must be non-empty')
      }
      const pct = input.rolloutPercentage ?? 0
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        throw new AppError('invalid_input', 'rolloutPercentage must be between 0 and 100')
      }
      featureFlags.set(flagKey, {
        enabledGlobally: Boolean(input.enabledGlobally),
        allowedTenants: new Set(input.allowedTenants ?? []),
        allowedIndustries: new Set(input.allowedIndustries ?? []),
        rolloutPercentage: pct,
      })
    },

    isFeatureEnabled(input): boolean {
      const flag = featureFlags.get(input.flagKey)
      if (!flag) {
        return false
      }
      if (flag.enabledGlobally) {
        return true
      }
      if (flag.allowedTenants.has(input.tenantId)) {
        return true
      }
      if (input.industryCode && flag.allowedIndustries.has(input.industryCode)) {
        return true
      }
      if (flag.rolloutPercentage <= 0) {
        return false
      }
      if (flag.rolloutPercentage >= 100) {
        return true
      }
      const digest = createHash('sha256').update(`${input.flagKey}:${input.tenantId}`).digest()
      const bucket = digest.readUInt32BE(0) % 100
      return bucket < flag.rolloutPercentage
    },

    setOpsModelEndpointControl(input): void {
      const endpointKey = input.endpointKey.trim()
      if (!endpointKey || !Number.isFinite(input.dailyCapMicrosUsd) || input.dailyCapMicrosUsd < 0) {
        throw new AppError('invalid_input', 'valid endpointKey and non-negative dailyCapMicrosUsd are required')
      }
      modelEndpointControls.set(
        endpointKey,
        Object.freeze({
          enabled: input.enabled,
          dailyCapMicrosUsd: input.dailyCapMicrosUsd,
        }),
      )
    },

    getOpsModelEndpointControl(endpointKey: string) {
      return modelEndpointControls.get(endpointKey) ?? null
    },

    setOpsTenantRestrictedEligibility(input): void {
      const composite = `${input.tenantId.trim()}::${input.provider.trim()}`
      restrictedProviderEligibility.set(composite, input.eligible)
    },

    isOpsTenantEligibleForProvider(tenantId: string, provider: string): boolean {
      return restrictedProviderEligibility.get(`${tenantId.trim()}::${provider.trim()}`) ?? false
    },

    publishMerchantAnnouncement(input): void {
      const id = input.id.trim()
      const titleZh = input.titleZh.trim()
      if (!id || !titleZh) {
        throw new AppError('invalid_input', 'announcement id and titleZh must be non-empty')
      }
      const targetIndustries = input.targetIndustries && input.targetIndustries.length > 0 ? new Set(input.targetIndustries) : null

      const existingIdx = announcements.findIndex((a) => a.id === id)
      const entry: StoredAnnouncement = { id, titleZh, targetIndustries }
      if (existingIdx >= 0) {
        announcements[existingIdx] = entry
      } else {
        announcements.push(entry)
      }
    },

    listAnnouncementsForTenant(industryCode: string) {
      return announcements
        .filter((ann) => ann.targetIndustries === null || ann.targetIndustries.has(industryCode))
        .map((ann) => ({
          id: ann.id,
          titleZh: ann.titleZh,
        }))
    },

    fileIpInfringementTakedown(input): IpTakedownCase {
      const tenantId = input.tenantId.trim()
      const targetPageRoute = input.targetPageRoute.trim()
      const claimantName = input.claimantName.trim()
      if (!tenantId || !targetPageRoute || !claimantName) {
        throw new AppError('invalid_input', 'IP takedown requires non-empty tenantId, targetPageRoute, and claimantName')
      }

      const record: MutableIpTakedownCase = {
        caseId: `ip-${randomUUID()}`,
        tenantId,
        targetPageRoute,
        claimKind: input.claimKind,
        claimantName,
        counterNoticeStatement: null,
        status: 'PAGE_TAKEN_DOWN',
      }
      ipTakedownCases.set(record.caseId, record)

      void opts?.audit?.record({
        tenantId,
        actor: { type: 'SYSTEM', id: null },
        action: 'compliance.ip_takedown_filed',
        targetType: 'IP_TAKEDOWN_CASE',
        targetId: record.caseId,
        metadata: {
          targetPageRoute,
          claimKind: input.claimKind,
          claimantName,
        },
      })

      return freezeIpCase(record)
    },

    submitMerchantCounterNotice(input): IpTakedownCase {
      const record = ipTakedownCases.get(input.caseId)
      if (!record) {
        throw new AppError('not_found', `IP takedown case ${input.caseId} not found`)
      }
      const statement = input.statement.trim()
      if (!statement) {
        throw new AppError('invalid_input', 'counter-notice statement must be non-empty')
      }
      if (record.status !== 'PAGE_TAKEN_DOWN') {
        throw new AppError('invalid_transition', `cannot file counter-notice from status ${record.status}`)
      }

      record.counterNoticeStatement = statement
      record.status = 'COUNTER_NOTICE_FILED'

      void opts?.audit?.record({
        tenantId: record.tenantId,
        actor: { type: 'SYSTEM', id: null },
        action: 'compliance.ip_counter_notice_filed',
        targetType: 'IP_TAKEDOWN_CASE',
        targetId: record.caseId,
        metadata: {
          targetPageRoute: record.targetPageRoute,
        },
      })

      return freezeIpCase(record)
    },

    resolveIpTakedownCase(input): IpTakedownCase {
      const record = ipTakedownCases.get(input.caseId)
      if (!record) {
        throw new AppError('not_found', `IP takedown case ${input.caseId} not found`)
      }
      if (record.status === 'RESTORED' || record.status === 'PERMANENTLY_REMOVED') {
        throw new AppError('invalid_transition', `IP takedown case ${input.caseId} is already resolved (${record.status})`)
      }

      record.status = input.decision === 'RESTORE_PAGE' ? 'RESTORED' : 'PERMANENTLY_REMOVED'

      void opts?.audit?.record({
        tenantId: record.tenantId,
        actor: { type: 'SYSTEM', id: null },
        action: 'compliance.ip_takedown_resolved',
        targetType: 'IP_TAKEDOWN_CASE',
        targetId: record.caseId,
        metadata: {
          decision: input.decision,
          resultingStatus: record.status,
        },
      })

      return freezeIpCase(record)
    },

    registerLawEnforcementRequest(input) {
      const authorityName = input.authorityName.trim()
      const legalDocumentRef = input.legalDocumentRef.trim()
      const targetTenantId = input.targetTenantId.trim()
      if (!authorityName || !legalDocumentRef || !targetTenantId) {
        throw new AppError('invalid_input', 'authorityName, legalDocumentRef, and targetTenantId are required')
      }

      const recordId = `lea-${randomUUID()}`
      const loggedAtIso = clock().toISOString()

      void opts?.audit?.record({
        tenantId: targetTenantId,
        actor: { type: 'SYSTEM', id: null },
        action: 'compliance.law_enforcement_request_registered',
        targetType: 'TENANT',
        targetId: targetTenantId,
        metadata: {
          recordId,
          authorityName,
          legalDocumentRef,
          loggedAtIso,
        },
      })

      return {
        recordId,
        loggedAtIso,
      }
    },

    upsertDataMapEntry(entry): void {
      const dataCategory = entry.dataCategory.trim()
      const purpose = entry.purpose.trim()
      const legalBasis = entry.legalBasis.trim()
      const storageRegion = entry.storageRegion.trim()
      if (!dataCategory || !purpose || !legalBasis || !storageRegion || entry.retentionMonths <= 0) {
        throw new AppError('invalid_input', 'valid data map fields and positive retentionMonths are required')
      }

      dataMapEntries.set(dataCategory, {
        dataCategory,
        purpose,
        legalBasis,
        storageRegion,
        retentionMonths: entry.retentionMonths,
      })
    },

    listDataMapEntries() {
      return Array.from(dataMapEntries.values()).map((item) => ({
        dataCategory: item.dataCategory,
        purpose: item.purpose,
        storageRegion: item.storageRegion,
        retentionMonths: item.retentionMonths,
      }))
    },

    proposeSubprocessorAddition(input): void {
      const vendorName = input.vendorName.trim()
      const serviceRole = input.serviceRole.trim()
      const dataRegion = input.dataRegion.trim()
      const announcedMs = Date.parse(input.announcedAtIso)
      const effectiveMs = Date.parse(input.effectiveAtIso)

      if (!vendorName || !serviceRole || !dataRegion || Number.isNaN(announcedMs) || Number.isNaN(effectiveMs)) {
        throw new AppError('invalid_input', 'valid vendorName, serviceRole, dataRegion, announcedAtIso, and effectiveAtIso required')
      }

      const minNoticeMs = SUBPROCESSOR_MIN_NOTICE_DAYS * DAY_MS
      if (effectiveMs - announcedMs < minNoticeMs) {
        throw new AppError(
          'precondition_failed',
          `subprocessor addition requires at least ${SUBPROCESSOR_MIN_NOTICE_DAYS} days advance notice before effectiveAtIso`,
        )
      }

      subprocessors.push({
        vendorName,
        serviceRole,
        dataRegion,
        announcedAtIso: input.announcedAtIso,
        effectiveAtIso: input.effectiveAtIso,
      })
    },

    listSubprocessors() {
      return subprocessors.map((sp) => ({
        vendorName: sp.vendorName,
        serviceRole: sp.serviceRole,
        dataRegion: sp.dataRegion,
      }))
    },

    openDataBreachCountdown(input): DataBreachIncidentTimer {
      const discoveredMs = Date.parse(input.discoveredAtIso)
      const nowMs = Date.parse(input.currentNowIso)
      if (Number.isNaN(discoveredMs) || Number.isNaN(nowMs) || input.affectedJurisdictions.length === 0) {
        throw new AppError('invalid_input', 'valid discoveredAtIso, currentNowIso, and non-empty affectedJurisdictions required')
      }

      const deadlinesByJurisdiction: Record<string, { readonly authorityDeadlineIso: string; readonly hoursAllowed: number }> = {}
      const overdueJurisdictions: string[] = []

      for (const jur of input.affectedJurisdictions) {
        const hoursAllowed = BREACH_DEADLINE_HOURS_BY_JURISDICTION[jur]
        if (!hoursAllowed) {
          throw new AppError('invalid_input', `unsupported jurisdiction: ${String(jur)}`)
        }
        const deadlineMs = discoveredMs + hoursAllowed * HOUR_MS
        deadlinesByJurisdiction[jur] = {
          authorityDeadlineIso: new Date(deadlineMs).toISOString(),
          hoursAllowed,
        }
        if (nowMs > deadlineMs) {
          overdueJurisdictions.push(jur)
        }
      }

      return {
        incidentId: `breach-${randomUUID()}`,
        discoveredAtIso: input.discoveredAtIso,
        affectedJurisdictions: [...input.affectedJurisdictions],
        deadlinesByJurisdiction,
        overdueJurisdictions,
      }
    },

    renderWellKnownSecurityTxt(input): string {
      // 字段须是字符串，trim 后非空且无换行、控制字符：不允许借换行往 security.txt 里注入伪造字段
      const clean = (name: string, v: unknown): string => {
        if (typeof v !== 'string') throw new AppError('invalid_input', `security.txt 字段 ${name} 必须是字符串`)
        const t = v.trim()
        let bad = t.length === 0
        for (const ch of t) {
          const c = ch.codePointAt(0) ?? 0
          if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029) bad = true
        }
        if (bad) throw new AppError('invalid_input', `security.txt 字段 ${name} 为空或含换行、控制字符`)
        return t
      }
      const email = clean('securityEmail', input.securityEmail)
      if (!/^[^\s@<>:]+@[^\s@<>:]+\.[^\s@<>:]+$/.test(email)) {
        throw new AppError('invalid_input', 'security.txt 的 securityEmail 不是合法邮箱')
      }
      const canonical = clean('canonicalUrl', input.canonicalUrl)
      let parsed: URL
      try {
        parsed = new URL(canonical)
      } catch {
        throw new AppError('invalid_input', 'security.txt 的 canonicalUrl 不是合法网址')
      }
      if (parsed.protocol !== 'https:' || /\s/.test(canonical)) {
        throw new AppError('invalid_input', 'security.txt 的 canonicalUrl 必须是 https:// 网址')
      }
      const expires = clean('expiresIso', input.expiresIso)
      const expiresMs = Date.parse(expires)
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(expires) || Number.isNaN(expiresMs)) {
        throw new AppError('invalid_input', 'security.txt 的 Expires 必须是 ISO 8601 时间')
      }
      if (expiresMs <= clock().getTime()) {
        throw new AppError('invalid_input', 'security.txt 的 Expires 必须晚于当前时间')
      }

      return [`Contact: mailto:${email}`, `Expires: ${expires}`, 'Preferred-Languages: en, zh', `Canonical: ${canonical}`, ''].join('\n')
    },

    recordQuarterlyOssReview(input) {
      const componentName = input.componentName.trim()
      const quarter = input.quarter.trim()
      if (!componentName || !quarter) {
        throw new AppError('invalid_input', 'componentName and quarter are required')
      }

      const issues: string[] = []
      if (input.licenseChangedToRestricted) {
        issues.push(`组件 ${componentName} 许可证恶化为受限协议（${input.currentLicense}），需锁定旧版并启动替代选型`)
      }
      if (input.unpatchedCriticalCveCount > 0) {
        issues.push(`组件 ${componentName} 存在 ${input.unpatchedCriticalCveCount} 个未修补高危 CVE，须立即升级修复或下线隔离`)
      }

      const approvedToKeep = issues.length === 0
      const actionRequired = approvedToKeep ? null : issues.join('；')

      ossReviews.set(`${quarter}::${componentName}`, {
        componentName,
        quarter,
        currentLicense: input.currentLicense,
        approvedToKeep,
        actionRequired,
      })

      return {
        approvedToKeep,
        actionRequired,
      }
    },
  }
}
