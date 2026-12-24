// PKG-36（C4-05 跨多页批量改站指令确认与整批回退 + C8-07/09/12/13 域名健康漂移监控、旧域路径批量301迁移、企业邮箱 SPF/DKIM/DMARC 指引与代发回退 + B7-05 词条修改反向定位旧译文）。

import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { applyGuardedPatch, type BlockRegistry, type PageData, validatePageData, validateSite } from '@platform/sitespec'
import { assertSafeIdentifier, assertValidCustomHostname, normalizeHostname } from './shared.ts'

export interface MultiPageBatchPatchPreview {
  readonly batchId: string
  readonly tenantId: string
  readonly affectedPages: readonly {
    readonly pageId: string
    readonly route: string
    readonly summary: string
  }[]
  readonly applied: boolean
}

export interface DomainHealthProbeInput {
  readonly tenantId: string
  readonly hostname: string
  readonly expectedTargetCname: string
  readonly observedCname: string | null
  readonly sslDaysRemaining: number
  readonly httpsReachable: boolean
}

export interface CorporateMailDnsPlan {
  readonly hostname: string
  readonly purpose: 'STAFF_MAILBOX' | 'TRANSACTIONAL' | 'MARKETING'
  readonly effectiveSenderDomain: string
  readonly requiredRecords: readonly { readonly type: 'MX' | 'TXT' | 'CNAME'; readonly host: string; readonly value: string }[]
  readonly dnsVerified: boolean
  readonly effectiveSendingMode: 'CUSTOM_DOMAIN_AUTHENTICATED' | 'PLATFORM_FALLBACK_SENDER'
}

export interface DomainHealthAndBatchPatchSuite {
  // C4-05 跨多页批量改站预览、确认应用与整批一键回退
  stageMultiPagePatchBatch(input: {
    readonly tenantId: string
    readonly site: { readonly settings: unknown; readonly pages: readonly Record<string, unknown>[] }
    readonly locale: string
    readonly perPagePatches: readonly {
      readonly pageId: string
      readonly summary: string
      readonly operations: readonly { readonly op: 'replace' | 'add' | 'remove'; readonly path: string; readonly value?: unknown }[]
    }[]
  }): MultiPageBatchPatchPreview
  commitMultiPagePatchBatch(tenantId: string, batchId: string): { readonly settings: unknown; readonly pages: readonly Record<string, unknown>[] }
  rollbackMultiPagePatchBatch(tenantId: string, batchId: string): { readonly settings: unknown; readonly pages: readonly Record<string, unknown>[] }

  // C8-07 持续监测 DNS 解析漂移、SSL 证书临期（<14天）与 HTTPS 可达性告警
  evaluateDomainHealth(probe: DomainHealthProbeInput): {
    readonly healthy: boolean
    readonly alerts: readonly ('DNS_DRIFT_DETECTED' | 'SSL_EXPIRING_SOON' | 'HTTPS_UNREACHABLE')[]
  }

  // C8-09 旧站换绑域名路径清单 -> 批量 301 重定向表生成
  buildLegacyDomainRedirectMap(input: { readonly legacyPaths: readonly string[]; readonly targetRoutes: readonly string[] }): Readonly<Record<string, string>>

  // C8-12 / C8-13 企业邮箱 SPF/DKIM/DMARC 配置指引、营销发信强制独立子域与未验通时自动回退平台代发域
  planAndVerifyCorporateEmailDns(input: {
    readonly rootDomain: string
    readonly provider: 'GOOGLE_WORKSPACE' | 'MICROSOFT_365' | 'ZOHO' | 'OTHER'
    readonly purpose: 'STAFF_MAILBOX' | 'TRANSACTIONAL' | 'MARKETING'
    readonly sendingSubdomain?: string
    readonly observedTxtRecords?: readonly string[]
    readonly platformFallbackSenderDomain: string
  }): CorporateMailDnsPlan

  // B7-05 术语词条修改后反向扫描全站已发布页面与社媒帖中的旧译文位置
  scanStaleGlossaryUsagesAcrossContent(input: {
    readonly previousTranslation: string
    readonly updatedTranslation: string
    readonly locale: string
    readonly publishedPages: readonly { readonly pageId: string; readonly route: string; readonly renderedTextByLocale: Readonly<Record<string, string>> }[]
    readonly socialPosts: readonly { readonly postId: string; readonly locale: string; readonly captionText: string }[]
  }): {
    readonly affectedPages: readonly { readonly pageId: string; readonly route: string; readonly occurrences: number }[]
    readonly affectedSocialPostIds: readonly string[]
  }
}

const SSL_EXPIRING_THRESHOLD_DAYS = 14
const DANGEROUS_MARKUP_RE = /<\s*(?:script|iframe|object|embed)\b|javascript:/i
const LEGACY_FILE_EXT_RE = /\.(?:html?|php|aspx?|jsp)$/i
const HOME_ALIAS_PATHS = new Set(['/', '/index', '/home', '/default', '/main'])

interface SiteSnapshot {
  readonly settings: unknown
  readonly pages: readonly Record<string, unknown>[]
}

interface MutablePageShape {
  id: string
  route: string
  document: {
    schemaVersion: unknown
    locales: Record<string, unknown>
  }
  [key: string]: unknown
}

interface StagedBatchState {
  readonly batchId: string
  readonly tenantId: string
  readonly originalSite: SiteSnapshot
  readonly patchedSite: SiteSnapshot
  committed: boolean
}

function isMutablePageShape(page: unknown): page is MutablePageShape {
  if (!page || typeof page !== 'object') return false
  const candidate = page as Partial<MutablePageShape>
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.route === 'string' &&
    !!candidate.document &&
    typeof candidate.document === 'object' &&
    !!candidate.document.locales &&
    typeof candidate.document.locales === 'object' &&
    !Array.isArray(candidate.document.locales)
  )
}

function containsDangerousMarkup(value: unknown): boolean {
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (typeof cur === 'string') {
      if (DANGEROUS_MARKUP_RE.test(cur)) return true
      continue
    }
    if (cur === null || typeof cur !== 'object') continue
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item)
      continue
    }
    // Object.keys 比 Object.values 快得多，几十万个小对象的值上差别明显
    for (const k of Object.keys(cur)) stack.push((cur as Record<string, unknown>)[k])
  }
  return false
}

function countInquiryEntriesForLocale(
  settings: { header?: { inquiryButton?: { enabled?: boolean } } } | null,
  pages: readonly Record<string, unknown>[],
  locale: string,
  registry: BlockRegistry,
): number {
  let count = settings?.header?.inquiryButton?.enabled === true ? 1 : 0
  for (const page of pages) {
    if (!isMutablePageShape(page)) continue
    const localeData = page.document.locales[locale]
    if (!localeData) continue
    count += validatePageData(localeData, registry).inquiryEntries
  }
  return count
}

function normalizeLegacyMapKey(rawPath: string): string {
  const withoutQuery = rawPath.trim().split(/[?#]/)[0] ?? ''
  const withLeadingSlash = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`
  if (withLeadingSlash.length > 1) {
    return withLeadingSlash.replace(/\/+$/, '')
  }
  return '/'
}

function cleanPathForMatching(normalizedPath: string): string {
  const lowered = normalizedPath.toLowerCase().replace(LEGACY_FILE_EXT_RE, '')
  if (lowered.length > 1) {
    return lowered.replace(/\/+$/, '')
  }
  return '/'
}

function stripSlugBoilerplate(segment: string): string {
  return segment.replace(/-(?:us|policy|notice|page|info|service|services|conditions)$/g, '').replace(/^(?:our|the)-/g, '')
}

function splitSlugWords(pathStr: string): string[] {
  return pathStr
    .split(/[/-]+/)
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length > 0 && w !== 'us' && w !== 'policy' && w !== 'page')
}

function matchBestTargetRoute(legacyKey: string, normalizedTargets: readonly string[]): string | null {
  const targetSet = new Set(normalizedTargets)
  const cleaned = cleanPathForMatching(legacyKey)

  if (HOME_ALIAS_PATHS.has(cleaned) && targetSet.has('/')) {
    return '/'
  }
  if (targetSet.has(cleaned)) {
    return cleaned
  }

  const stemmedSegments = cleaned
    .split('/')
    .filter(Boolean)
    .map((seg) => stripSlugBoilerplate(seg))
  const stemmedPath = `/${stemmedSegments.join('/')}`
  if (stemmedPath.length > 1 && targetSet.has(stemmedPath)) {
    return stemmedPath
  }

  const legacyWords = splitSlugWords(cleaned)
  if (legacyWords.length === 0) return null

  let bestRoute: string | null = null
  let bestScore = 0

  for (const target of normalizedTargets) {
    if (target === '/') continue
    const targetWords = splitSlugWords(target)
    if (targetWords.length === 0) continue

    const targetWordSet = new Set(targetWords)
    let shared = 0
    for (const w of legacyWords) {
      if (targetWordSet.has(w)) {
        shared += 1
      }
    }
    if (shared === 0) continue

    const score = shared / Math.max(legacyWords.length, targetWords.length)
    if (score > bestScore) {
      bestScore = score
      bestRoute = target
    }
  }

  return bestScore >= 0.5 ? bestRoute : null
}

function buildMxRecordValue(provider: 'GOOGLE_WORKSPACE' | 'MICROSOFT_365' | 'ZOHO' | 'OTHER', targetDomain: string): string {
  switch (provider) {
    case 'GOOGLE_WORKSPACE':
      return '1 smtp.google.com'
    case 'MICROSOFT_365':
      return `0 ${targetDomain.replace(/\./g, '-')}.mail.protection.outlook.com`
    case 'ZOHO':
      return '10 mx.zoho.com'
    case 'OTHER':
      return `10 mail.${targetDomain}`
  }
}

function buildSpfRecordValue(provider: 'GOOGLE_WORKSPACE' | 'MICROSOFT_365' | 'ZOHO' | 'OTHER', fallbackDomain: string): string {
  switch (provider) {
    case 'GOOGLE_WORKSPACE':
      return `v=spf1 include:_spf.google.com include:${fallbackDomain} ~all`
    case 'MICROSOFT_365':
      return `v=spf1 include:spf.protection.outlook.com include:${fallbackDomain} ~all`
    case 'ZOHO':
      return `v=spf1 include:zoho.com include:${fallbackDomain} ~all`
    case 'OTHER':
      return `v=spf1 mx include:${fallbackDomain} ~all`
  }
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function glossaryTranslationPattern(translation: string, useWordBoundaries: boolean): string {
  const literal = escapeRegExp(translation)
  if (!useWordBoundaries) return literal
  // 与术语保护规则一致：仅在 ASCII 字母、数字或下划线端点要求词界。
  const prefix = /^[A-Za-z0-9_]/.test(translation) ? '(?<![A-Za-z0-9_])' : ''
  const suffix = /[A-Za-z0-9_]$/.test(translation) ? '(?![A-Za-z0-9_])' : ''
  return `${prefix}${literal}${suffix}`
}

/** 只数确实还需要更新的旧译文。已改好的长译名可含旧译名，短译名却不能遮掉外面的旧译名。 */
function staleTranslationCounter(previous: string, updated: string, locale: string): (text: string) => number {
  const useWordBoundaries = locale.split('-')[0]?.toLowerCase() === 'en'
  const oldPattern = new RegExp(glossaryTranslationPattern(previous, useWordBoundaries), 'gi')
  // 若只是大小写修订，只有新写法的精确大小写才不再过时。
  const caseOnlyChange = previous.length === updated.length && new RegExp(escapeRegExp(previous), 'i').test(updated)
  const updatedPattern =
    updated.length >= previous.length ? new RegExp(glossaryTranslationPattern(updated, useWordBoundaries), caseOnlyChange ? 'g' : 'gi') : null

  return (text) => {
    const replacements = updatedPattern ? text.matchAll(updatedPattern) : null
    let replacement = replacements?.next().value
    let count = 0
    for (const hit of text.matchAll(oldPattern)) {
      const end = hit.index + hit[0].length
      while (replacement && replacement.index + replacement[0].length < end) replacement = replacements?.next().value
      if (!replacement || replacement.index > hit.index) count++
    }
    return count
  }
}

export function createDomainHealthAndBatchPatchSuite(deps: { readonly blockRegistry: BlockRegistry }): DomainHealthAndBatchPatchSuite {
  const stagedBatches = new Map<string, StagedBatchState>()

  return {
    stageMultiPagePatchBatch(input) {
      const tenantId = assertSafeIdentifier(input.tenantId, 'tenantId')
      const locale = assertSafeIdentifier(input.locale, 'locale')
      if (input.perPagePatches.length === 0) {
        throw new AppError('invalid_input', 'perPagePatches must contain at least one page patch')
      }

      const originalSite = structuredClone({
        settings: input.site.settings,
        pages: input.site.pages,
      })
      const workingSite = structuredClone(originalSite) as {
        settings: unknown
        pages: Record<string, unknown>[]
      }

      const preValidation = validateSite(workingSite, deps.blockRegistry)
      if (!preValidation.ok || !preValidation.settings) {
        throw new AppError('validation_failed', 'site is missing required structure or pages before batch patch', {
          issues: preValidation.issues.filter((issue) => issue.level === 'error'),
        })
      }

      const affectedPages: Array<{ readonly pageId: string; readonly route: string; readonly summary: string }> = []

      for (const pagePatch of input.perPagePatches) {
        for (const op of pagePatch.operations) {
          if (op.value !== undefined && containsDangerousMarkup(op.value)) {
            throw new AppError('validation_failed', 'batch patch contains disallowed script or embedded markup')
          }
        }

        const targetPage = workingSite.pages.find((p) => isMutablePageShape(p) && p.id === pagePatch.pageId)
        if (!isMutablePageShape(targetPage)) {
          throw new AppError('validation_failed', `page ${pagePatch.pageId} not found in site`)
        }

        const currentLocaleData = targetPage.document.locales[locale]
        if (!currentLocaleData) {
          throw new AppError('validation_failed', `locale ${locale} not found on page ${pagePatch.pageId}`)
        }

        const patched = applyGuardedPatch(currentLocaleData as PageData, pagePatch.operations, deps.blockRegistry)
        targetPage.document.locales[locale] = patched.data

        affectedPages.push({
          pageId: targetPage.id,
          route: targetPage.route,
          summary: pagePatch.summary,
        })
      }

      const postValidation = validateSite(workingSite, deps.blockRegistry)
      if (!postValidation.ok || !postValidation.settings) {
        throw new AppError('validation_failed', 'batch patched site violates site-level constraints', {
          issues: postValidation.issues.filter((issue) => issue.level === 'error'),
        })
      }

      if (countInquiryEntriesForLocale(postValidation.settings, workingSite.pages, locale, deps.blockRegistry) === 0) {
        throw new AppError('validation_failed', 'cannot remove the last inquiry entry of the site')
      }

      const batchId = randomUUID()
      stagedBatches.set(batchId, {
        batchId,
        tenantId,
        originalSite,
        patchedSite: workingSite,
        committed: false,
      })

      return {
        batchId,
        tenantId,
        affectedPages,
        applied: false,
      }
    },

    commitMultiPagePatchBatch(tenantId, batchId) {
      const tid = assertSafeIdentifier(tenantId, 'tenantId')
      const batch = stagedBatches.get(batchId)
      if (!batch) {
        throw new AppError('not_found', `patch batch not found: ${batchId}`)
      }
      if (batch.tenantId !== tid) {
        throw new AppError('forbidden', `patch batch ${batchId} does not belong to tenant ${tid}`)
      }

      batch.committed = true
      return structuredClone(batch.patchedSite)
    },

    rollbackMultiPagePatchBatch(tenantId, batchId) {
      const tid = assertSafeIdentifier(tenantId, 'tenantId')
      const batch = stagedBatches.get(batchId)
      if (!batch) {
        throw new AppError('not_found', `patch batch not found: ${batchId}`)
      }
      if (batch.tenantId !== tid) {
        throw new AppError('forbidden', `patch batch ${batchId} does not belong to tenant ${tid}`)
      }

      batch.committed = false
      return structuredClone(batch.originalSite)
    },

    evaluateDomainHealth(probe) {
      assertSafeIdentifier(probe.tenantId, 'tenantId')
      assertValidCustomHostname(probe.hostname)
      const expectedCname = normalizeHostname(probe.expectedTargetCname)
      const observedCname = probe.observedCname !== null ? normalizeHostname(probe.observedCname) : ''

      const alerts: Array<'DNS_DRIFT_DETECTED' | 'SSL_EXPIRING_SOON' | 'HTTPS_UNREACHABLE'> = []
      if (observedCname.length === 0 || observedCname !== expectedCname) {
        alerts.push('DNS_DRIFT_DETECTED')
      }
      if (probe.sslDaysRemaining < SSL_EXPIRING_THRESHOLD_DAYS) {
        alerts.push('SSL_EXPIRING_SOON')
      }
      if (!probe.httpsReachable) {
        alerts.push('HTTPS_UNREACHABLE')
      }

      return {
        healthy: alerts.length === 0,
        alerts,
      }
    },

    buildLegacyDomainRedirectMap(input) {
      const normalizedTargets = input.targetRoutes.map((r) => normalizeLegacyMapKey(r))
      const redirectMap: Record<string, string> = {}

      for (const rawLegacy of input.legacyPaths) {
        if (rawLegacy.trim().length === 0) continue
        const legacyKey = normalizeLegacyMapKey(rawLegacy)
        const matchedTarget = matchBestTargetRoute(legacyKey, normalizedTargets)
        if (matchedTarget !== null && matchedTarget !== legacyKey) {
          redirectMap[legacyKey] = matchedTarget
        }
      }

      return Object.freeze(redirectMap)
    },

    planAndVerifyCorporateEmailDns(input) {
      const rootDomain = assertValidCustomHostname(input.rootDomain)
      const fallbackDomain = assertValidCustomHostname(input.platformFallbackSenderDomain)

      let effectiveSenderDomain = rootDomain
      if (input.purpose === 'MARKETING') {
        if (!input.sendingSubdomain || input.sendingSubdomain.trim().length === 0) {
          throw new AppError('validation_failed', 'marketing emails must use a dedicated sending subdomain')
        }
        const normalizedSub = assertValidCustomHostname(input.sendingSubdomain)
        if (normalizedSub === rootDomain || !normalizedSub.endsWith(`.${rootDomain}`)) {
          throw new AppError('validation_failed', `marketing sending subdomain must be a child subdomain under ${rootDomain}`)
        }
        effectiveSenderDomain = normalizedSub
      } else if (input.sendingSubdomain && input.sendingSubdomain.trim().length > 0) {
        effectiveSenderDomain = assertValidCustomHostname(input.sendingSubdomain)
      }

      const requiredRecords: Array<{ readonly type: 'MX' | 'TXT' | 'CNAME'; readonly host: string; readonly value: string }> = [
        {
          type: 'MX',
          host: effectiveSenderDomain,
          value: buildMxRecordValue(input.provider, effectiveSenderDomain),
        },
        {
          type: 'TXT',
          host: effectiveSenderDomain,
          value: buildSpfRecordValue(input.provider, fallbackDomain),
        },
        {
          type: 'TXT',
          host: `default._domainkey.${effectiveSenderDomain}`,
          value: 'v=DKIM1; k=rsa; s=email',
        },
        {
          type: 'TXT',
          host: `_dmarc.${effectiveSenderDomain}`,
          value: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${rootDomain}`,
        },
      ]

      const requiredTxtValues = requiredRecords.filter((rec) => rec.type === 'TXT').map((rec) => rec.value)
      const observedSet = new Set((input.observedTxtRecords ?? []).map((v) => v.trim()))
      const dnsVerified = requiredTxtValues.length > 0 && requiredTxtValues.every((expectedTxt) => observedSet.has(expectedTxt))

      return {
        hostname: rootDomain,
        purpose: input.purpose,
        effectiveSenderDomain,
        requiredRecords,
        dnsVerified,
        effectiveSendingMode: dnsVerified ? 'CUSTOM_DOMAIN_AUTHENTICATED' : 'PLATFORM_FALLBACK_SENDER',
      }
    },

    scanStaleGlossaryUsagesAcrossContent(input) {
      const needle = input.previousTranslation.trim()
      const updated = input.updatedTranslation.trim()
      const targetLocale = input.locale.trim()
      if (needle.length === 0 || targetLocale.length === 0 || needle === updated) {
        return {
          affectedPages: [],
          affectedSocialPostIds: [],
        }
      }

      const countStale = staleTranslationCounter(needle, updated, targetLocale)
      const affectedPages: Array<{ readonly pageId: string; readonly route: string; readonly occurrences: number }> = []
      for (const page of input.publishedPages) {
        const localizedText = page.renderedTextByLocale[targetLocale]
        if (typeof localizedText !== 'string' || localizedText.length === 0) continue
        const occurrences = countStale(localizedText)
        if (occurrences > 0) {
          affectedPages.push({
            pageId: page.pageId,
            route: page.route,
            occurrences,
          })
        }
      }

      const affectedSocialPostIds: string[] = []
      for (const post of input.socialPosts) {
        if (post.locale !== targetLocale) continue
        if (countStale(post.captionText) > 0) {
          affectedSocialPostIds.push(post.postId)
        }
      }

      return {
        affectedPages,
        affectedSocialPostIds,
      }
    },
  }
}
