// F3 社媒自动发布七道程序闸门：文本相似度、事实与声明、平台规则、独特性、素材合规、额度与幂等、日历与暂停开关、授权与状态（F3-01 ~ F3-16）。
// 始终完整评估全部七道闸门（不短路），确保商户和系统一次获取完整拦截清单与留痕。

import { checkFactRefs, scanFactRefs, trustAllows } from '@platform/core'
import { scanClaimsAndOutput } from './h5-guardrails.ts'
import type { GateCheckResult, GateNumber, SocialGateContext, SocialGatePlatform, SocialGatesVerdict, SocialPostCandidate } from './types.ts'

const DEFAULT_SIMILARITY_THRESHOLD = 0.8

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/

function tokenizeForSimilarity(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  const add = (tok: string, weight = 1): void => {
    counts.set(tok, (counts.get(tok) ?? 0) + weight)
  }

  const normalized = text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!normalized) return counts

  for (const part of normalized.split(' ')) {
    if (!part) continue
    if (CJK_CHAR_RE.test(part)) {
      const chars = [...part]
      if (chars.length === 1) {
        add(`c:${part}`, 1)
      } else {
        for (let i = 0; i < chars.length - 1; i++) {
          add(`c:${chars[i] ?? ''}${chars[i + 1] ?? ''}`, 1)
        }
      }
    } else {
      add(`w:${part}`, 1)
    }
  }

  const compact = normalized.replace(/\s+/g, '')
  if (compact.length >= 3) {
    for (let i = 0; i <= compact.length - 3; i++) {
      add(`g:${compact.slice(i, i + 3)}`, 0.35)
    }
  }

  return counts
}

function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0
  let normA = 0
  let normB = 0
  for (const v of a.values()) normA += v * v
  for (const v of b.values()) normB += v * v
  if (normA === 0 || normB === 0) return 0
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a]
  for (const [k, v] of smaller) {
    const bv = larger.get(k)
    if (bv !== undefined) dot += v * bv
  }
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB))
  return Math.min(1, Math.max(0, sim))
}

/**
 * F3-04 文本相似度计算：结合词元与字符 3-gram 的加权余弦相似度，返回值落在 [0, 1]。
 */
export function computeTextSimilarity(a: string, b: string): number {
  const trimA = a.trim()
  const trimB = b.trim()
  if (trimA === trimB) return 1
  const vecA = tokenizeForSimilarity(a)
  const vecB = tokenizeForSimilarity(b)
  if (vecA.size === 0 && vecB.size === 0) return 1
  if (vecA.size === 0 || vecB.size === 0) return 0
  return cosineSimilarity(vecA, vecB)
}

interface PlatformRuleSpec {
  readonly maxTextChars: number
  readonly maxHashtags: number
  readonly allowLinksInBody: boolean
  readonly maxVideoDurationSec: number
  readonly requiresMedia: boolean
}

const PLATFORM_RULES: Readonly<Record<SocialGatePlatform, PlatformRuleSpec>> = {
  x: { maxTextChars: 280, maxHashtags: 5, allowLinksInBody: false, maxVideoDurationSec: 140, requiresMedia: false },
  linkedin: { maxTextChars: 3000, maxHashtags: 10, allowLinksInBody: true, maxVideoDurationSec: 600, requiresMedia: false },
  facebook: { maxTextChars: 63_206, maxHashtags: 30, allowLinksInBody: true, maxVideoDurationSec: 14_400, requiresMedia: false },
  instagram: { maxTextChars: 2200, maxHashtags: 30, allowLinksInBody: true, maxVideoDurationSec: 90, requiresMedia: true },
  youtube: { maxTextChars: 5000, maxHashtags: 15, allowLinksInBody: true, maxVideoDurationSec: 43_200, requiresMedia: true },
  tiktok: { maxTextChars: 2200, maxHashtags: 10, allowLinksInBody: true, maxVideoDurationSec: 600, requiresMedia: true },
  pinterest: { maxTextChars: 500, maxHashtags: 20, allowLinksInBody: true, maxVideoDurationSec: 900, requiresMedia: true },
  threads: { maxTextChars: 500, maxHashtags: 10, allowLinksInBody: true, maxVideoDurationSec: 300, requiresMedia: false },
}

const PLATFORM_SPAM_RE =
  /\b(?:buy\s+(?:followers?|likes?|views?|subscribers?)|follow4follow|like4like|sub4sub|f4f|l4l|guaranteed\s+viral|clickbait|dm\s+for\s+(?:cash|crypto)|free\s+money|get\s+rich\s+quick|pyramid\s+scheme|ponzi)\b/i

const BODY_LINK_RE = /https?:\/\/|www\.[^\s]+/i

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function isGrantExpired(validUntilDate: string, today: string, nowUtcHour?: number): boolean {
  if (!ISO_DATE_RE.test(today)) return true
  if (ISO_DATE_RE.test(validUntilDate)) {
    return today >= validUntilDate
  }
  const expiresMs = Date.parse(validUntilDate)
  if (Number.isNaN(expiresMs)) return true
  const hour = nowUtcHour !== undefined && Number.isInteger(nowUtcHour) && nowUtcHour >= 0 && nowUtcHour <= 23 ? nowUtcHour : 0
  const nowMs = Date.parse(`${today}T${String(hour).padStart(2, '0')}:00:00Z`)
  if (Number.isNaN(nowMs)) return true
  return nowMs >= expiresMs
}

function isWithinAllowedUtcHours(hour: number | undefined, window: readonly [number, number] | undefined): boolean {
  if (!window || hour === undefined) return true
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return false
  const [start, end] = window
  return start <= end ? hour >= start && hour <= end : hour >= start || hour <= end
}

/** 闸门 1（F3-02）：事实引用校验 + 输出与声明扫描 */
function evaluateGate1FactAndClaims(post: SocialPostCandidate, ctx: SocialGateContext): { result: GateCheckResult; referencedFactIds: string[] } {
  const scan = post.structuredContent !== undefined ? scanFactRefs(post.structuredContent) : { refs: [], malformed: [] }
  const referencedFactIds = [...new Set(scan.refs.map((r) => r.factId))].sort()

  const factProblems = post.structuredContent !== undefined ? checkFactRefs(post.structuredContent, ctx.facts, ctx.today) : []
  const outputScan = scanClaimsAndOutput({
    text: post.text,
    boundFacts: ctx.facts,
    today: ctx.today,
    allowedDomains: ctx.allowedDomains,
    ...(ctx.industry ? { industry: ctx.industry } : {}),
  })

  const firstFactProblem = factProblems[0]
  const firstOutputIssue = outputScan.issues[0]

  if (firstFactProblem) {
    return {
      referencedFactIds,
      result: {
        gateNo: 1,
        gateKey: 'fact_and_claims',
        passed: false,
        reasonCode: firstFactProblem.reason === 'malformed' ? 'malformed_fact_ref' : `fact_${firstFactProblem.reason}`,
        message: `structured content references unusable fact (${firstFactProblem.reason}) at ${firstFactProblem.pointer}`,
        detail: { factProblems, outputIssues: outputScan.issues },
      },
    }
  }

  if (firstOutputIssue) {
    return {
      referencedFactIds,
      result: {
        gateNo: 1,
        gateKey: 'fact_and_claims',
        passed: false,
        reasonCode: firstOutputIssue.code,
        message: firstOutputIssue.message,
        detail: { factProblems, outputIssues: outputScan.issues },
      },
    }
  }

  return {
    referencedFactIds,
    result: {
      gateNo: 1,
      gateKey: 'fact_and_claims',
      passed: true,
      reasonCode: null,
      message: 'All referenced facts are confirmed and unexpired, and text passed claim scanning',
      detail: { referencedFactCount: referencedFactIds.length },
    },
  }
}

/** 闸门 2（F3-03 / 决策 50）：平台规则（字数上限、X 禁外链、标签数上限、禁用诱导词、商业披露） */
function evaluateGate2PlatformRules(post: SocialPostCandidate): GateCheckResult {
  const rules = PLATFORM_RULES[post.platform]
  const fail = (reasonCode: string, message: string, detail: Record<string, unknown> = {}): GateCheckResult => ({
    gateNo: 2,
    gateKey: 'platform_rules',
    passed: false,
    reasonCode,
    message,
    detail,
  })

  if (post.text.trim().length === 0) {
    return fail('empty_post_text', 'post text must not be empty')
  }
  if (post.text.length > rules.maxTextChars) {
    return fail('text_too_long', `text length ${post.text.length} exceeds ${post.platform} limit of ${rules.maxTextChars}`, {
      length: post.text.length,
      limit: rules.maxTextChars,
    })
  }
  if (!rules.allowLinksInBody && BODY_LINK_RE.test(post.text)) {
    return fail('platform_link_forbidden', `platform ${post.platform} forbids external links in post body`)
  }
  if (post.hashtags.length > rules.maxHashtags) {
    return fail('too_many_hashtags', `hashtag count ${post.hashtags.length} exceeds ${post.platform} limit of ${rules.maxHashtags}`, {
      count: post.hashtags.length,
      limit: rules.maxHashtags,
    })
  }
  const spamMatch = PLATFORM_SPAM_RE.exec(post.text)
  if (spamMatch) {
    return fail('prohibited_platform_spam', `post contains platform-prohibited spam/engagement-bait phrase "${spamMatch[0]}"`, {
      matched: spamMatch[0],
    })
  }
  if (post.isPromotional && !post.hasCommercialDisclosure) {
    return fail('missing_commercial_disclosure', 'promotional post requires commercial/ad disclosure')
  }

  return {
    gateNo: 2,
    gateKey: 'platform_rules',
    passed: true,
    reasonCode: null,
    message: `Post complies with ${post.platform} platform rules`,
    detail: { textLength: post.text.length, hashtagCount: post.hashtags.length },
  }
}

/** 闸门 3（F3-04）：租户内与跨租户独特性去重（不泄露他租户身份） */
function evaluateGate3Uniqueness(post: SocialPostCandidate, ctx: SocialGateContext): GateCheckResult {
  const threshold = ctx.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD
  let maxTenantSimilarity = 0
  for (const prev of ctx.recentTenantPosts) {
    const sim = computeTextSimilarity(post.text, prev)
    if (sim > maxTenantSimilarity) maxTenantSimilarity = sim
  }
  let maxCrossTenantSimilarity = 0
  for (const other of ctx.recentCrossTenantPosts) {
    const sim = computeTextSimilarity(post.text, other)
    if (sim > maxCrossTenantSimilarity) maxCrossTenantSimilarity = sim
  }

  if (maxTenantSimilarity >= threshold) {
    return {
      gateNo: 3,
      gateKey: 'uniqueness',
      passed: false,
      reasonCode: 'similar_to_recent_tenant_post',
      message: `post similarity ${maxTenantSimilarity.toFixed(2)} meets/exceeds threshold ${threshold} against recent tenant posts`,
      detail: { maxTenantSimilarity, maxCrossTenantSimilarity, threshold },
    }
  }
  if (maxCrossTenantSimilarity >= threshold) {
    return {
      gateNo: 3,
      gateKey: 'uniqueness',
      passed: false,
      reasonCode: 'similar_to_cross_tenant_post',
      message: `post similarity ${maxCrossTenantSimilarity.toFixed(2)} meets/exceeds threshold ${threshold} against cross-tenant posts`,
      detail: { maxTenantSimilarity, maxCrossTenantSimilarity, threshold },
    }
  }

  return {
    gateNo: 3,
    gateKey: 'uniqueness',
    passed: true,
    reasonCode: null,
    message: 'Post is sufficiently unique across tenant and cross-tenant history',
    detail: { maxTenantSimilarity, maxCrossTenantSimilarity, threshold },
  }
}

/** 闸门 4（F3-05 / 决策 44）：素材尺寸、宽高比、视频时长、人脸/商标风险、AI 标注与主图禁用 */
function evaluateGate4MediaCompliance(post: SocialPostCandidate): GateCheckResult {
  const rules = PLATFORM_RULES[post.platform]
  const fail = (reasonCode: string, message: string, assetId?: string): GateCheckResult => ({
    gateNo: 4,
    gateKey: 'media_compliance',
    passed: false,
    reasonCode,
    message,
    detail: assetId ? { assetId } : {},
  })

  if (rules.requiresMedia && post.media.length === 0) {
    return fail('missing_required_media', `platform ${post.platform} requires at least one media asset`)
  }

  for (const asset of post.media) {
    if (!Number.isFinite(asset.width) || !Number.isFinite(asset.height) || asset.width <= 0 || asset.height <= 0) {
      return fail('invalid_media_dimensions', `media ${asset.id} must have positive width and height`, asset.id)
    }
    const ratio = asset.width / asset.height
    if (ratio < 0.25 || ratio > 4) {
      return fail('extreme_aspect_ratio', `media ${asset.id} aspect ratio ${ratio.toFixed(2)} is outside [0.25, 4.00]`, asset.id)
    }
    if (asset.kind === 'video' && asset.durationSec !== undefined) {
      if (!Number.isFinite(asset.durationSec) || asset.durationSec <= 0 || asset.durationSec > rules.maxVideoDurationSec) {
        return fail(
          'video_duration_exceeded',
          `video ${asset.id} duration ${asset.durationSec}s exceeds ${post.platform} limit of ${rules.maxVideoDurationSec}s`,
          asset.id,
        )
      }
    }
    if (asset.hasUnauthorizedFace) {
      return fail('unauthorized_face', `media ${asset.id} contains an unauthorized human face`, asset.id)
    }
    if (asset.hasThirdPartyLogo) {
      return fail('third_party_logo', `media ${asset.id} contains a third-party logo/trademark`, asset.id)
    }
    // 决策 44：AI 合成图严禁作为产品主图
    if (asset.origin === 'AI' && asset.isPrimaryProductImage) {
      return fail('ai_primary_product_image_forbidden', `AI-generated asset ${asset.id} cannot be used as a primary product image`, asset.id)
    }
    if (asset.origin === 'AI' || asset.aiEdited) {
      if (!asset.hasPlatformAiLabel) {
        return fail('missing_platform_ai_label', `AI-generated or AI-edited asset ${asset.id} requires a platform AI label`, asset.id)
      }
      if (!post.hasAiDisclosureInText) {
        return fail('missing_ai_text_disclosure', `post containing AI-generated or AI-edited asset ${asset.id} requires AI disclosure in text`, asset.id)
      }
    }
  }

  return {
    gateNo: 4,
    gateKey: 'media_compliance',
    passed: true,
    reasonCode: null,
    message: 'All media assets satisfy dimension, safety, and AI labeling rules',
    detail: { mediaCount: post.media.length },
  }
}

/** 闸门 5（F3-06）：钱包余额、社媒月度预算、单日平台限额、X 预付余额与幂等键 */
function evaluateGate5QuotaAndIdempotency(post: SocialPostCandidate, ctx: SocialGateContext): GateCheckResult {
  const fail = (reasonCode: string, message: string): GateCheckResult => ({
    gateNo: 5,
    gateKey: 'quota_and_idempotency',
    passed: false,
    reasonCode,
    message,
    detail: {
      walletAvailableMicros: ctx.walletAvailableMicros,
      monthlySocialBudgetRemainingMicros: ctx.monthlySocialBudgetRemainingMicros,
      estimatedPostCostMicros: ctx.estimatedPostCostMicros,
      platformPublishedToday: ctx.platformPublishedToday,
      platformDailyLimit: ctx.platformDailyLimit,
    },
  })

  if (ctx.walletAvailableMicros <= 0 || ctx.walletAvailableMicros < ctx.estimatedPostCostMicros) {
    return fail('insufficient_wallet_balance', 'wallet available balance is insufficient for estimated post cost')
  }
  if (ctx.monthlySocialBudgetRemainingMicros < ctx.estimatedPostCostMicros) {
    return fail('monthly_social_budget_exceeded', 'monthly social budget remaining is below estimated post cost')
  }
  if (ctx.platformPublishedToday >= ctx.platformDailyLimit) {
    return fail('platform_daily_limit_reached', `platform daily limit ${ctx.platformDailyLimit} has been reached`)
  }
  if (post.platform === 'x') {
    const xBal = ctx.xPrepaidBalanceMicros ?? 0
    const xCost = ctx.xPerPostCostMicros ?? 0
    if (ctx.xPrepaidBalanceMicros === undefined || xBal <= 0 || xBal < xCost) {
      return fail('insufficient_x_prepaid_balance', 'X prepaid balance is insufficient for publishing')
    }
  }
  const key = post.idempotencyKey.trim()
  if (key.length === 0) {
    return fail('empty_idempotency_key', 'idempotencyKey must be a non-empty string')
  }
  if (ctx.usedIdempotencyKeys.has(post.idempotencyKey) || ctx.usedIdempotencyKeys.has(key)) {
    return fail('duplicate_idempotency_key', `idempotencyKey "${key}" has already been used`)
  }

  return {
    gateNo: 5,
    gateKey: 'quota_and_idempotency',
    passed: true,
    reasonCode: null,
    message: 'Quota, budget, and idempotency checks passed',
    detail: { idempotencyKey: key },
  }
}

/** 闸门 6（F3-07 / F3-13）：商户禁发日期、商户一键全停开关、平台紧急暂停开关 */
function evaluateGate6CalendarAndSwitch(ctx: SocialGateContext): GateCheckResult {
  if (ctx.tenantBlackoutDates.has(ctx.today)) {
    return {
      gateNo: 6,
      gateKey: 'calendar_and_switch',
      passed: false,
      reasonCode: 'tenant_blackout_date',
      message: `date ${ctx.today} is configured as a tenant blackout date`,
      detail: { today: ctx.today },
    }
  }
  if (ctx.tenantPausedAll) {
    return {
      gateNo: 6,
      gateKey: 'calendar_and_switch',
      passed: false,
      reasonCode: 'tenant_paused_all',
      message: 'tenant has paused all automated social publishing',
      detail: { tenantPausedAll: true },
    }
  }
  if (ctx.platformEmergencyPaused) {
    return {
      gateNo: 6,
      gateKey: 'calendar_and_switch',
      passed: false,
      reasonCode: 'platform_emergency_paused',
      message: 'platform emergency pause switch is active',
      detail: { platformEmergencyPaused: true },
    }
  }

  return {
    gateNo: 6,
    gateKey: 'calendar_and_switch',
    passed: true,
    reasonCode: null,
    message: 'Publishing calendar and pause switches allow release',
    detail: { today: ctx.today },
  }
}

/** 闸门 7（F3-01 / F3-08 / F3-09 / F3-12 / F3-16）：常设授权、账号健康、信任等级、新商户确认门槛、TikTok 模式 */
function evaluateGate7GrantAndStatus(post: SocialPostCandidate, ctx: SocialGateContext): GateCheckResult {
  const fail = (reasonCode: string, message: string): GateCheckResult => ({
    gateNo: 7,
    gateKey: 'grant_and_status',
    passed: false,
    reasonCode,
    message,
    detail: {
      hasGrant: ctx.grant !== null,
      grantStatus: ctx.grant?.status ?? null,
      accountHealthy: ctx.accountHealthy,
      consecutiveFailures: ctx.consecutiveFailures,
      tenantTrustLevel: ctx.tenantTrustLevel,
    },
  })

  const grant = ctx.grant
  if (!grant) {
    return fail('grant_missing', 'no standing autopilot grant is configured')
  }
  if (grant.status === 'REVOKED') {
    return fail('grant_revoked', `standing grant ${grant.id} has been revoked`)
  }
  if (grant.status === 'EXPIRED' || isGrantExpired(grant.validUntilDate, ctx.today, ctx.nowUtcHour)) {
    return fail('grant_expired', `standing grant ${grant.id} expired on ${grant.validUntilDate}`)
  }
  if (!grant.platforms.includes(post.platform)) {
    return fail('platform_not_granted', `platform ${post.platform} is not covered by standing grant ${grant.id}`)
  }
  if (!grant.allowedLocales.includes(post.locale)) {
    return fail('locale_not_granted', `locale ${post.locale} is not covered by standing grant ${grant.id}`)
  }
  if (!grant.allowedContentTypes.includes(post.contentType)) {
    return fail('content_type_not_granted', `contentType ${post.contentType} is not covered by standing grant ${grant.id}`)
  }
  if (grant.publishedThisWeek >= grant.weeklyLimit) {
    return fail('weekly_limit_reached', `weekly limit ${grant.weeklyLimit} has been reached (${grant.publishedThisWeek})`)
  }
  const usesAiMedia = post.media.some((m) => m.aiEdited === true || m.origin === 'AI')
  if (usesAiMedia && !grant.allowAiEditedMedia) {
    return fail('ai_media_not_granted', 'standing grant does not allow AI-generated or AI-edited media')
  }
  if (!isWithinAllowedUtcHours(ctx.nowUtcHour, grant.allowedHoursUtc)) {
    return fail('outside_allowed_hours_utc', `current UTC hour ${ctx.nowUtcHour} is outside granted window`)
  }
  if (!ctx.accountHealthy) {
    return fail('account_unhealthy', 'social account health check failed')
  }
  if (ctx.consecutiveFailures >= 3) {
    return fail('consecutive_failures_paused', `social account auto-paused after ${ctx.consecutiveFailures} consecutive failures`)
  }
  if (!trustAllows(ctx.tenantTrustLevel, 'social.autopublish')) {
    return fail('trust_level_required', `social.autopublish requires trust level T1, tenant is ${ctx.tenantTrustLevel}`)
  }
  if (ctx.confirmedPublishedCount < ctx.initialConfirmRequiredCount && !ctx.humanConfirmedThisPost) {
    return fail(
      'initial_human_confirmation_required',
      `tenant requires human confirmation for first ${ctx.initialConfirmRequiredCount} posts (published: ${ctx.confirmedPublishedCount})`,
    )
  }
  if (post.platform === 'tiktok') {
    if (!post.tiktokMode || post.tiktokMode === 'DIRECT_SILENT') {
      return fail('tiktok_direct_silent_forbidden', 'TikTok forbids silent direct publishing (F3-09)')
    }
    if (post.tiktokMode === 'CONSENT_PREVIEW' && !post.merchantPreviewConsented) {
      return fail('tiktok_consent_required', 'TikTok CONSENT_PREVIEW mode requires explicit merchant consent')
    }
  }

  return {
    gateNo: 7,
    gateKey: 'grant_and_status',
    passed: true,
    reasonCode: null,
    message: 'Standing grant, account status, trust level, and delivery mode checks passed',
    detail: { grantId: grant.id, tenantTrustLevel: ctx.tenantTrustLevel },
  }
}

/**
 * F3-02 ~ F3-16 社媒自动发布七道程序闸门总评：
 * 始终完整运行 1~7 号全部闸门并返回每道闸门结构化结果，便于留痕与一次列出所有拦截原因。
 */
export function evaluateSocialPublishGates(post: SocialPostCandidate, ctx: SocialGateContext): SocialGatesVerdict {
  const { result: gate1, referencedFactIds } = evaluateGate1FactAndClaims(post, ctx)
  const gate2 = evaluateGate2PlatformRules(post)
  const gate3 = evaluateGate3Uniqueness(post, ctx)
  const gate4 = evaluateGate4MediaCompliance(post)
  const gate5 = evaluateGate5QuotaAndIdempotency(post, ctx)
  const gate6 = evaluateGate6CalendarAndSwitch(ctx)
  const gate7 = evaluateGate7GrantAndStatus(post, ctx)

  const gates: readonly GateCheckResult[] = [gate1, gate2, gate3, gate4, gate5, gate6, gate7]
  const blockedBy: GateNumber[] = gates.filter((g) => !g.passed).map((g) => g.gateNo)

  const attempt = post.rewriteAttempt ?? 0
  const rewriteSuggested = !gate3.passed && attempt < 2
  const abandon = !gate3.passed && attempt >= 2

  return {
    allowed: blockedBy.length === 0,
    gates,
    blockedBy,
    rewriteSuggested,
    abandon,
    referencedFactIds,
  }
}
