// M-F3 七道程序闸门独立锁定验收套件（F3-01..F3-16）。

import { factRef, type ResolvableFact } from '@platform/core'
import { describe, expect, it } from 'vitest'
import {
  evaluateSocialPublishGates,
  SOCIAL_GATE_PLATFORMS,
  type SocialGateContext,
  type SocialPostCandidate,
  type StandingGrantSnapshot,
} from '../src/index.ts'

const TODAY = '2026-12-21'
const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const FACT_CONFIRMED = uuid(1001)
const FACT_DRAFT = uuid(1002)
const FACT_EXPIRED = uuid(1003)

function baseFacts(): Map<string, ResolvableFact> {
  return new Map<string, ResolvableFact>([
    [FACT_CONFIRMED, { status: 'CONFIRMED', valid_until: '2027-06-30', value: { t: 'number', n: 18500, unit: 'lm' } }],
    [FACT_DRAFT, { status: 'DRAFT', valid_until: null, value: { t: 'number', n: 22000, unit: 'lm' } }],
    [FACT_EXPIRED, { status: 'CONFIRMED', valid_until: '2026-12-01', value: { t: 'text', text: 'CE-2025' } }],
  ])
}

function baseGrant(overrides: Partial<StandingGrantSnapshot> = {}): StandingGrantSnapshot {
  return {
    id: uuid(2001),
    status: 'ACTIVE',
    platforms: [...SOCIAL_GATE_PLATFORMS],
    allowedContentTypes: ['product_showcase', 'factory_update'],
    allowedLocales: ['en', 'zh-CN'],
    weeklyLimit: 10,
    publishedThisWeek: 1,
    allowAiEditedMedia: true,
    validUntilDate: '2027-03-31',
    allowedHoursUtc: [0, 23],
    ...overrides,
  }
}

function basePost(overrides: Partial<SocialPostCandidate> = {}): SocialPostCandidate {
  return {
    postId: uuid(3001),
    tenantId: uuid(4001),
    platform: 'linkedin',
    contentType: 'product_showcase',
    locale: 'en',
    text: 'High-efficiency die-cast aluminum fixtures engineered for commercial warehouse lighting applications.',
    hashtags: ['#lighting', '#warehouse'],
    structuredContent: { lumen: factRef(FACT_CONFIRMED) },
    hasCommercialDisclosure: false,
    isPromotional: false,
    hasAiDisclosureInText: false,
    media: [
      {
        id: uuid(5001),
        kind: 'image',
        width: 1200,
        height: 1200,
        origin: 'MERCHANT',
        aiEdited: false,
        isPrimaryProductImage: true,
        hasUnauthorizedFace: false,
        hasThirdPartyLogo: false,
      },
    ],
    idempotencyKey: 'f3-acc-key-1',
    rewriteAttempt: 0,
    ...overrides,
  }
}

function baseCtx(overrides: Partial<SocialGateContext> = {}): SocialGateContext {
  return {
    today: TODAY,
    nowUtcHour: 12,
    facts: baseFacts(),
    allowedDomains: ['acme-lighting.com'],
    recentTenantPosts: ['Sustainable architectural facade fixtures engineered for coastal weather resilience.'],
    recentCrossTenantPosts: ['Precision stainless steel fasteners manufactured for heavy automotive assembly plants.'],
    walletAvailableMicros: 50_000_000,
    monthlySocialBudgetRemainingMicros: 20_000_000,
    estimatedPostCostMicros: 500_000,
    platformDailyLimit: 5,
    platformPublishedToday: 0,
    xPrepaidBalanceMicros: 10_000_000,
    xPerPostCostMicros: 50_000,
    usedIdempotencyKeys: new Set<string>(),
    tenantBlackoutDates: new Set<string>(),
    tenantPausedAll: false,
    platformEmergencyPaused: false,
    grant: baseGrant(),
    accountHealthy: true,
    consecutiveFailures: 0,
    tenantTrustLevel: 'T1',
    initialConfirmRequiredCount: 10,
    confirmedPublishedCount: 15,
    humanConfirmedThisPost: false,
    ...overrides,
  }
}

describe('M-F3 七道程序闸门独立锁定验收（F3-01..F3-16）', () => {
  it('合规帖子通过全部七道闸门', () => {
    const verdict = evaluateSocialPublishGates(basePost(), baseCtx())
    expect(verdict.allowed).toBe(true)
    expect(verdict.gates.length).toBe(7)
    expect(verdict.blockedBy).toEqual([])
  })

  it('闸门一（事实）：拦截未确认草稿事实与已过期事实', () => {
    const draftVerdict = evaluateSocialPublishGates(basePost({ structuredContent: { spec: factRef(FACT_DRAFT) } }), baseCtx())
    expect(draftVerdict.allowed).toBe(false)
    expect(draftVerdict.blockedBy).toContain(1)

    const expiredVerdict = evaluateSocialPublishGates(basePost({ structuredContent: { cert: factRef(FACT_EXPIRED) } }), baseCtx())
    expect(expiredVerdict.allowed).toBe(false)
    expect(expiredVerdict.blockedBy).toContain(1)
  })

  it('闸门二（平台规则）：拦截超长/超量标签，及 X 平台带外链违规', () => {
    const longText = basePost({ platform: 'x', text: 'A'.repeat(300) })
    expect(evaluateSocialPublishGates(longText, baseCtx()).blockedBy).toContain(2)

    const tooManyTags = basePost({ platform: 'linkedin', hashtags: Array.from({ length: 15 }, (_, i) => `#tag${i}`) })
    expect(evaluateSocialPublishGates(tooManyTags, baseCtx()).blockedBy).toContain(2)

    const xWithLink = basePost({
      platform: 'x',
      text: 'Check our latest catalog at https://acme-lighting.com/catalog now.',
      hashtags: ['#lighting'],
    })
    expect(evaluateSocialPublishGates(xWithLink, baseCtx()).blockedBy).toContain(2)
  })

  it('闸门三（独特性）：本租户与跨租户高相似文案触发重写/满两次放弃', () => {
    const dupText = 'High-efficiency die-cast aluminum fixtures engineered for commercial warehouse lighting applications.'
    const rewriteVerdict = evaluateSocialPublishGates(basePost({ text: dupText, rewriteAttempt: 1 }), baseCtx({ recentTenantPosts: [dupText] }))
    expect(rewriteVerdict.allowed).toBe(false)
    expect(rewriteVerdict.blockedBy).toContain(3)
    expect(rewriteVerdict.rewriteSuggested).toBe(true)

    const abandonVerdict = evaluateSocialPublishGates(basePost({ text: dupText, rewriteAttempt: 2 }), baseCtx({ recentCrossTenantPosts: [dupText] }))
    expect(abandonVerdict.allowed).toBe(false)
    expect(abandonVerdict.blockedBy).toContain(3)
    expect(abandonVerdict.abandon).toBe(true)
  })

  it('闸门四（素材）：拦截未授权人脸与第三方商标', () => {
    const facePost = basePost({
      media: [
        {
          id: uuid(5002),
          kind: 'image',
          width: 1200,
          height: 1200,
          origin: 'MERCHANT',
          aiEdited: false,
          isPrimaryProductImage: true,
          hasUnauthorizedFace: true,
          hasThirdPartyLogo: false,
        },
      ],
    })
    expect(evaluateSocialPublishGates(facePost, baseCtx()).blockedBy).toContain(4)

    const logoPost = basePost({
      media: [
        {
          id: uuid(5003),
          kind: 'image',
          width: 1200,
          height: 1200,
          origin: 'MERCHANT',
          aiEdited: false,
          isPrimaryProductImage: true,
          hasUnauthorizedFace: false,
          hasThirdPartyLogo: true,
        },
      ],
    })
    expect(evaluateSocialPublishGates(logoPost, baseCtx()).blockedBy).toContain(4)
  })

  it('闸门五（额度与幂等）：拦截余额不足与重复幂等键', () => {
    expect(evaluateSocialPublishGates(basePost(), baseCtx({ walletAvailableMicros: 100 })).blockedBy).toContain(5)
    expect(evaluateSocialPublishGates(basePost({ idempotencyKey: 'dup-key' }), baseCtx({ usedIdempotencyKeys: new Set(['dup-key']) })).blockedBy).toContain(5)
  })

  it('闸门六（日历与平台紧急暂停）：拦截禁发日期、一键全停与平台紧急熔断', () => {
    expect(evaluateSocialPublishGates(basePost(), baseCtx({ tenantBlackoutDates: new Set([TODAY]) })).blockedBy).toContain(6)
    expect(evaluateSocialPublishGates(basePost(), baseCtx({ tenantPausedAll: true })).blockedBy).toContain(6)
    expect(evaluateSocialPublishGates(basePost(), baseCtx({ platformEmergencyPaused: true })).blockedBy).toContain(6)
  })

  it('闸门七（授权与状态）：拦截已撤销/过期授权与达到周上限', () => {
    expect(evaluateSocialPublishGates(basePost(), baseCtx({ grant: baseGrant({ status: 'REVOKED' }) })).blockedBy).toContain(7)
    expect(evaluateSocialPublishGates(basePost(), baseCtx({ grant: baseGrant({ validUntilDate: '2026-12-01' }) })).blockedBy).toContain(7)
    expect(evaluateSocialPublishGates(basePost(), baseCtx({ grant: baseGrant({ weeklyLimit: 5, publishedThisWeek: 5 }) })).blockedBy).toContain(7)
  })
})
