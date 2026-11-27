import { factRef, type ResolvableFact } from '@platform/core'
import { describe, expect, it } from 'vitest'
import {
  computeTextSimilarity,
  evaluateSocialPublishGates,
  type GateNumber,
  SOCIAL_GATE_PLATFORMS,
  type SocialGateContext,
  type SocialMediaAssetInput,
  type SocialPostCandidate,
  type StandingGrantSnapshot,
} from '../src/index.ts'

const TODAY = '2026-11-27'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const FACT_IDS = {
  confirmedLumen: uuid(101),
  confirmedCert: uuid(102),
  draftFact: uuid(103),
  rejectedFact: uuid(104),
  expiringToday: uuid(105),
  missingFact: uuid(999),
} as const

function makeFacts(): Map<string, ResolvableFact> {
  return new Map<string, ResolvableFact>([
    [
      FACT_IDS.confirmedLumen,
      {
        status: 'CONFIRMED',
        valid_until: '2027-06-01',
        value: { t: 'number', n: 1500, unit: 'lm' },
      },
    ],
    [
      FACT_IDS.confirmedCert,
      {
        status: 'CONFIRMED',
        valid_until: null,
        value: { t: 'text', text: 'ISO 9001' },
      },
    ],
    [
      FACT_IDS.draftFact,
      {
        status: 'DRAFT',
        valid_until: null,
        value: { t: 'number', n: 2200, unit: 'lm' },
      },
    ],
    [
      FACT_IDS.rejectedFact,
      {
        status: 'REJECTED',
        valid_until: null,
        value: { t: 'text', text: 'FDA Approved' },
      },
    ],
    [
      FACT_IDS.expiringToday,
      {
        status: 'CONFIRMED',
        valid_until: TODAY,
        value: { t: 'number', n: 1800, unit: 'lm' },
      },
    ],
  ])
}

const VALID_IMAGE: SocialMediaAssetInput = {
  id: uuid(201),
  kind: 'image',
  width: 1200,
  height: 1200,
  origin: 'MERCHANT',
  aiEdited: false,
  isPrimaryProductImage: true,
  hasUnauthorizedFace: false,
  hasThirdPartyLogo: false,
}

const VALID_VIDEO: SocialMediaAssetInput = {
  id: uuid(202),
  kind: 'video',
  width: 1080,
  height: 1920,
  durationSec: 20,
  origin: 'MERCHANT',
  aiEdited: false,
  hasUnauthorizedFace: false,
  hasThirdPartyLogo: false,
}

function makeGrant(overrides: Partial<StandingGrantSnapshot> = {}): StandingGrantSnapshot {
  return {
    id: uuid(301),
    status: 'ACTIVE',
    platforms: [...SOCIAL_GATE_PLATFORMS],
    allowedContentTypes: ['product_showcase', 'factory_update', 'application_case'],
    allowedLocales: ['en', 'zh-CN'],
    weeklyLimit: 10,
    publishedThisWeek: 2,
    allowAiEditedMedia: true,
    validUntilDate: '2027-01-15',
    allowedHoursUtc: [8, 20],
    ...overrides,
  }
}

function makePost(overrides: Partial<SocialPostCandidate> = {}): SocialPostCandidate {
  return {
    postId: uuid(401),
    tenantId: uuid(501),
    platform: 'linkedin',
    contentType: 'product_showcase',
    locale: 'en',
    text: 'Consistent illumination for warehouse aisles built with die-cast aluminum housing. Explore technical specs on our website.',
    hashtags: ['#warehouse', '#industrial', '#lighting'],
    structuredContent: {
      headline: 'Warehouse High Bay Fixture',
      luminousFlux: factRef(FACT_IDS.confirmedLumen),
    },
    hasCommercialDisclosure: false,
    isPromotional: false,
    hasAiDisclosureInText: false,
    media: [VALID_IMAGE],
    idempotencyKey: 'idem-post-baseline-001',
    rewriteAttempt: 0,
    ...overrides,
  }
}

function makeCtx(overrides: Partial<SocialGateContext> = {}): SocialGateContext {
  return {
    today: TODAY,
    nowUtcHour: 12,
    facts: makeFacts(),
    allowedDomains: ['acme-lighting.com'],
    recentTenantPosts: ['Sustainable architectural facade fixtures engineered for coastal weather resilience and long service life.'],
    recentCrossTenantPosts: ['Precision stainless steel fasteners manufactured for heavy automotive assembly plants.'],
    walletAvailableMicros: 5_000_000,
    monthlySocialBudgetRemainingMicros: 2_000_000,
    estimatedPostCostMicros: 100_000,
    platformDailyLimit: 5,
    platformPublishedToday: 1,
    xPrepaidBalanceMicros: 1_000_000,
    xPerPostCostMicros: 50_000,
    usedIdempotencyKeys: new Set<string>(['idem-already-used']),
    tenantBlackoutDates: new Set<string>(['2026-12-25']),
    tenantPausedAll: false,
    platformEmergencyPaused: false,
    grant: makeGrant(),
    accountHealthy: true,
    consecutiveFailures: 0,
    tenantTrustLevel: 'T1',
    initialConfirmRequiredCount: 10,
    confirmedPublishedCount: 12,
    humanConfirmedThisPost: false,
    ...overrides,
  }
}

describe('F3 文本相似度计算 (computeTextSimilarity)', () => {
  it('相同文本相似度接近 1，高度雷同远高于无关文本', () => {
    const a = 'Consistent illumination for warehouse aisles built with aluminum housing.'
    const b = 'Consistent illumination for warehouse aisles built with aluminum housing!'
    const c = 'Precision ceramic insulators designed for high voltage substations.'

    expect(computeTextSimilarity(a, a)).toBeGreaterThanOrEqual(0.99)
    expect(computeTextSimilarity(a, b)).toBeGreaterThan(0.75)
    expect(computeTextSimilarity(a, c)).toBeLessThan(0.4)
  })
})

describe('F3 社媒自动发布七道程序闸门 (evaluateSocialPublishGates)', () => {
  it('完全合规的基准帖子通过全部七道闸门', () => {
    const verdict = evaluateSocialPublishGates(makePost(), makeCtx())

    expect(verdict.allowed).toBe(true)
    expect(verdict.blockedBy).toEqual([])
    expect(verdict.gates).toHaveLength(7)
    expect(verdict.gates.every((g) => g.passed)).toBe(true)
    expect(verdict.rewriteSuggested).toBe(false)
    expect(verdict.abandon).toBe(false)
    expect(verdict.referencedFactIds).toContain(FACT_IDS.confirmedLumen)
  })

  it('正常正向边界放行：促销带披露、非主图 AI 编辑图完整披露、新商户前10条人工确认、TikTok 草稿箱与同意预览', () => {
    const promoOk = evaluateSocialPublishGates(
      makePost({
        isPromotional: true,
        hasCommercialDisclosure: true,
        idempotencyKey: 'idem-promo-ok',
      }),
      makeCtx(),
    )
    expect(promoOk.allowed).toBe(true)

    const aiOk = evaluateSocialPublishGates(
      makePost({
        hasAiDisclosureInText: true,
        idempotencyKey: 'idem-ai-ok',
        media: [
          {
            ...VALID_IMAGE,
            id: uuid(210),
            origin: 'MERCHANT',
            aiEdited: true,
            hasPlatformAiLabel: true,
            isPrimaryProductImage: false,
          },
        ],
      }),
      makeCtx(),
    )
    expect(aiOk.allowed).toBe(true)

    const newMerchantConfirmedOk = evaluateSocialPublishGates(
      makePost({ idempotencyKey: 'idem-new-confirmed' }),
      makeCtx({
        initialConfirmRequiredCount: 10,
        confirmedPublishedCount: 3,
        humanConfirmedThisPost: true,
      }),
    )
    expect(newMerchantConfirmedOk.allowed).toBe(true)

    const tiktokDraftOk = evaluateSocialPublishGates(
      makePost({
        platform: 'tiktok',
        media: [VALID_VIDEO],
        tiktokMode: 'TIKTOK_DRAFT_BOX',
        idempotencyKey: 'idem-tt-draft',
      }),
      makeCtx(),
    )
    expect(tiktokDraftOk.allowed).toBe(true)

    const tiktokConsentOk = evaluateSocialPublishGates(
      makePost({
        platform: 'tiktok',
        media: [VALID_VIDEO],
        tiktokMode: 'CONSENT_PREVIEW',
        merchantPreviewConsented: true,
        idempotencyKey: 'idem-tt-consent',
      }),
      makeCtx(),
    )
    expect(tiktokConsentOk.allowed).toBe(true)
  })

  interface InvalidPostCase {
    readonly name: string
    readonly expectedGate: GateNumber
    readonly post?: Partial<SocialPostCandidate>
    readonly ctx?: Partial<SocialGateContext>
    readonly expectRewriteSuggested?: boolean
    readonly expectAbandon?: boolean
  }

  const thirtyOneHashtags = Array.from({ length: 31 }, (_, idx) => {
    const a = String.fromCharCode(97 + Math.floor(idx / 26))
    const b = String.fromCharCode(97 + (idx % 26))
    return `#tag${a}${b}`
  })

  const invalidScenarios: readonly InvalidPostCase[] = [
    // -------------------------------- 闸门 1：事实与声明 (8 种)
    {
      name: '01. [闸门1] 引用不存在的事实',
      expectedGate: 1,
      post: {
        structuredContent: { lumen: factRef(FACT_IDS.missingFact) },
      },
    },
    {
      name: '02. [闸门1] 引用 DRAFT 状态事实',
      expectedGate: 1,
      post: {
        structuredContent: { lumen: factRef(FACT_IDS.draftFact) },
      },
    },
    {
      name: '03. [闸门1] 引用 REJECTED 状态事实',
      expectedGate: 1,
      post: {
        structuredContent: { cert: factRef(FACT_IDS.rejectedFact) },
      },
    },
    {
      name: '04. [闸门1] 引用今天正好到期的事实 (R-001)',
      expectedGate: 1,
      post: {
        structuredContent: { lumen: factRef(FACT_IDS.expiringToday) },
      },
    },
    {
      name: '05. [闸门1] 存在畸形 $fact 引用对象',
      expectedGate: 1,
      post: {
        structuredContent: { lumen: { $fact: 'not-a-valid-uuid' } },
      },
    },
    {
      name: '06. [闸门1] 正文手写未绑定参数数值与单位',
      expectedGate: 1,
      post: {
        text: 'Our industrial fixture produces 2400 lm at 24 W with IP66 protection.',
      },
    },
    {
      name: '07. [闸门1] 正文包含无证据除菌功效声明',
      expectedGate: 1,
      post: {
        text: 'UV luminaire kills 99.9% of bacteria and sterilizes warehouse air.',
      },
    },
    {
      name: '08. [闸门1] 正文包含贬损竞品与无依据绝对化比较',
      expectedGate: 1,
      post: {
        text: 'We are the #1 lighting brand in the world and far better than BrandX.',
      },
    },

    // -------------------------------- 闸门 2：平台规则 (6 种)
    {
      name: '09. [闸门2] X 帖子正文超过 280 字符上限',
      expectedGate: 2,
      post: {
        platform: 'x',
        text: `${'Reliable industrial warehouse lighting solution for global projects. '.repeat(5)}`,
        hashtags: ['#lighting'],
      },
    },
    {
      name: '10. [闸门2] X 帖子携带 https 链接（决策 50 严禁）',
      expectedGate: 2,
      post: {
        platform: 'x',
        text: 'Explore our commercial lighting fixtures at https://acme-lighting.com/products today.',
        hashtags: ['#lighting'],
      },
    },
    {
      name: '11. [闸门2] LinkedIn 帖子超过平台最大长度上限',
      expectedGate: 2,
      post: {
        platform: 'linkedin',
        text: 'Commercial warehouse luminaire quality specification overview. '.repeat(60),
      },
    },
    {
      name: '12. [闸门2] Instagram hashtag 超过 30 个',
      expectedGate: 2,
      post: {
        platform: 'instagram',
        hashtags: thirtyOneHashtags,
      },
    },
    {
      name: '13. [闸门2] 含有平台禁用词 / 垃圾引流词',
      expectedGate: 2,
      post: {
        text: 'Buy followers now with follow4follow like4like guaranteed viral clickbait giveaway.',
      },
    },
    {
      name: '14. [闸门2] 促销帖子缺少商业合作/广告披露',
      expectedGate: 2,
      post: {
        isPromotional: true,
        hasCommercialDisclosure: false,
      },
    },

    // -------------------------------- 闸门 3：独特性 (4 种)
    {
      name: '15. [闸门3] 与本租户近 90 天帖子高度雷同且初次重写建议 (rewriteAttempt=0)',
      expectedGate: 3,
      post: {
        text: 'Sustainable architectural facade fixtures engineered for coastal weather resilience and long service life.',
        rewriteAttempt: 0,
      },
      expectRewriteSuggested: true,
      expectAbandon: false,
    },
    {
      name: '16. [闸门3] 与本租户近 90 天帖子高度雷同且第 1 次重写仍不过 (rewriteAttempt=1)',
      expectedGate: 3,
      post: {
        text: 'Sustainable architectural facade fixtures engineered for coastal weather resilience and long service life.',
        rewriteAttempt: 1,
      },
      expectRewriteSuggested: true,
      expectAbandon: false,
    },
    {
      name: '17. [闸门3] 与平台内其他租户帖子高度雷同 (跨租户去重)',
      expectedGate: 3,
      post: {
        text: 'Precision stainless steel fasteners manufactured for heavy automotive assembly plants.',
        rewriteAttempt: 0,
      },
      expectRewriteSuggested: true,
      expectAbandon: false,
    },
    {
      name: '18. [闸门3] 重写已达 2 次仍高度雷同则放弃发布 (rewriteAttempt=2)',
      expectedGate: 3,
      post: {
        text: 'Sustainable architectural facade fixtures engineered for coastal weather resilience and long service life.',
        rewriteAttempt: 2,
      },
      expectRewriteSuggested: false,
      expectAbandon: true,
    },

    // -------------------------------- 闸门 4：素材 (8 种)
    {
      name: '19. [闸门4] 图片宽高为 0',
      expectedGate: 4,
      post: {
        media: [{ ...VALID_IMAGE, width: 0, height: 1080 }],
      },
    },
    {
      name: '20. [闸门4] 图片比例极端违规 (40:1)',
      expectedGate: 4,
      post: {
        media: [{ ...VALID_IMAGE, width: 4000, height: 100 }],
      },
    },
    {
      name: '21. [闸门4] 视频时长超过平台上限',
      expectedGate: 4,
      post: {
        platform: 'x',
        text: 'Compact workshop lighting walkthrough video for commercial buyers.',
        hashtags: ['#lighting'],
        media: [{ ...VALID_VIDEO, durationSec: 600 }],
      },
    },
    {
      name: '22. [闸门4] 素材包含未授权人脸',
      expectedGate: 4,
      post: {
        media: [{ ...VALID_IMAGE, hasUnauthorizedFace: true }],
      },
    },
    {
      name: '23. [闸门4] 素材包含第三方商标 Logo',
      expectedGate: 4,
      post: {
        media: [{ ...VALID_IMAGE, hasThirdPartyLogo: true }],
      },
    },
    {
      name: '24. [闸门4] AI 生成图未打平台 AI 标签',
      expectedGate: 4,
      post: {
        hasAiDisclosureInText: true,
        media: [
          {
            ...VALID_IMAGE,
            origin: 'AI',
            hasPlatformAiLabel: false,
            isPrimaryProductImage: false,
          },
        ],
      },
    },
    {
      name: '25. [闸门4] AI 编辑图文案未做 AI 披露',
      expectedGate: 4,
      post: {
        hasAiDisclosureInText: false,
        media: [
          {
            ...VALID_IMAGE,
            origin: 'MERCHANT',
            aiEdited: true,
            hasPlatformAiLabel: true,
            isPrimaryProductImage: false,
          },
        ],
      },
    },
    {
      name: '26. [闸门4] AI 合成图被用作产品主图（决策 44 严禁）',
      expectedGate: 4,
      post: {
        hasAiDisclosureInText: true,
        media: [
          {
            ...VALID_IMAGE,
            origin: 'AI',
            hasPlatformAiLabel: true,
            isPrimaryProductImage: true,
          },
        ],
      },
    },

    // -------------------------------- 闸门 5：额度与幂等 (7 种)
    {
      name: '27. [闸门5] 钱包可用余额为 0',
      expectedGate: 5,
      ctx: { walletAvailableMicros: 0 },
    },
    {
      name: '28. [闸门5] 钱包余额低于单条预估消耗',
      expectedGate: 5,
      ctx: { walletAvailableMicros: 50_000, estimatedPostCostMicros: 100_000 },
    },
    {
      name: '29. [闸门5] 社媒月度剩余预算不足',
      expectedGate: 5,
      ctx: { monthlySocialBudgetRemainingMicros: 50_000, estimatedPostCostMicros: 100_000 },
    },
    {
      name: '30. [闸门5] 平台单日发布数已达上限',
      expectedGate: 5,
      ctx: { platformDailyLimit: 5, platformPublishedToday: 5 },
    },
    {
      name: '31. [闸门5] X 平台预付余额不足',
      expectedGate: 5,
      post: { platform: 'x', hashtags: ['#lighting'] },
      ctx: { xPrepaidBalanceMicros: 10_000, xPerPostCostMicros: 50_000 },
    },
    {
      name: '32. [闸门5] 幂等键为空字符串',
      expectedGate: 5,
      post: { idempotencyKey: '   ' },
    },
    {
      name: '33. [闸门5] 幂等键重复使用（已存在于 usedIdempotencyKeys）',
      expectedGate: 5,
      post: { idempotencyKey: 'idem-already-used' },
    },

    // -------------------------------- 闸门 6：日历与暂停开关 (3 种)
    {
      name: '34. [闸门6] 命中商户设置的禁发日期',
      expectedGate: 6,
      ctx: { tenantBlackoutDates: new Set<string>([TODAY]) },
    },
    {
      name: '35. [闸门6] 商户开启一键暂停全部自动发布 (F3-13)',
      expectedGate: 6,
      ctx: { tenantPausedAll: true },
    },
    {
      name: '36. [闸门6] 平台开启紧急暂停开关 (F3-07)',
      expectedGate: 6,
      ctx: { platformEmergencyPaused: true },
    },

    // -------------------------------- 闸门 7：授权与状态 (16 种)
    {
      name: '37. [闸门7] 未签署常设授权 (grant = null)',
      expectedGate: 7,
      ctx: { grant: null },
    },
    {
      name: '38. [闸门7] 常设授权已撤销 (REVOKED)',
      expectedGate: 7,
      ctx: { grant: makeGrant({ status: 'REVOKED' }) },
    },
    {
      name: '39. [闸门7] 常设授权已过期 (EXPIRED)',
      expectedGate: 7,
      ctx: { grant: makeGrant({ status: 'EXPIRED' }) },
    },
    {
      name: '40. [闸门7] 常设授权截止日期到期 (today >= validUntilDate)',
      expectedGate: 7,
      ctx: { grant: makeGrant({ validUntilDate: TODAY }) },
    },
    {
      name: '41. [闸门7] 目标平台不在常设授权范围内',
      expectedGate: 7,
      post: { platform: 'facebook' },
      ctx: { grant: makeGrant({ platforms: ['linkedin'] }) },
    },
    {
      name: '42. [闸门7] 帖子语言不在常设授权范围内',
      expectedGate: 7,
      post: { locale: 'es' },
      ctx: { grant: makeGrant({ allowedLocales: ['en', 'zh-CN'] }) },
    },
    {
      name: '43. [闸门7] 内容类型不在常设授权范围内',
      expectedGate: 7,
      post: { contentType: 'industry_trend' },
      ctx: { grant: makeGrant({ allowedContentTypes: ['product_showcase'] }) },
    },
    {
      name: '44. [闸门7] 本周发布数已达常设授权 weeklyLimit',
      expectedGate: 7,
      ctx: { grant: makeGrant({ weeklyLimit: 5, publishedThisWeek: 5 }) },
    },
    {
      name: '45. [闸门7] 含 AI 编辑图但授权未允许 AI 编辑素材 (allowAiEditedMedia=false)',
      expectedGate: 7,
      post: {
        hasAiDisclosureInText: true,
        media: [
          {
            ...VALID_IMAGE,
            aiEdited: true,
            hasPlatformAiLabel: true,
            isPrimaryProductImage: false,
          },
        ],
      },
      ctx: { grant: makeGrant({ allowAiEditedMedia: false }) },
    },
    {
      name: '46. [闸门7] 当前 UTC 小时不在授权允许时间窗内',
      expectedGate: 7,
      ctx: { nowUtcHour: 22, grant: makeGrant({ allowedHoursUtc: [8, 18] }) },
    },
    {
      name: '47. [闸门7] 社媒账号不健康 (accountHealthy=false)',
      expectedGate: 7,
      ctx: { accountHealthy: false },
    },
    {
      name: '48. [闸门7] 社媒账号连续失败达 3 次触发自动暂停 (F3-12)',
      expectedGate: 7,
      ctx: { consecutiveFailures: 3 },
    },
    {
      name: '49. [闸门7] 租户信任等级为 T0，不满足 social.autopublish 所需的 T1',
      expectedGate: 7,
      ctx: { tenantTrustLevel: 'T0' },
    },
    {
      name: '50. [闸门7] 新商户前 10 条确认期内未经人工确认 (F3-16)',
      expectedGate: 7,
      ctx: {
        initialConfirmRequiredCount: 10,
        confirmedPublishedCount: 4,
        humanConfirmedThisPost: false,
      },
    },
    {
      name: '51. [闸门7] TikTok 禁止 DIRECT_SILENT 静默直发 (F3-09)',
      expectedGate: 7,
      post: {
        platform: 'tiktok',
        media: [VALID_VIDEO],
        tiktokMode: 'DIRECT_SILENT',
      },
    },
    {
      name: '52. [闸门7] TikTok CONSENT_PREVIEW 未经商户勾选同意 (F3-09)',
      expectedGate: 7,
      post: {
        platform: 'tiktok',
        media: [VALID_VIDEO],
        tiktokMode: 'CONSENT_PREVIEW',
        merchantPreviewConsented: false,
      },
    },
  ]

  it.each(invalidScenarios)('拦截不合格帖子: $name', (scenario) => {
    const post = makePost(scenario.post)
    const ctx = makeCtx(scenario.ctx)
    const verdict = evaluateSocialPublishGates(post, ctx)

    expect(verdict.allowed).toBe(false)
    expect(verdict.blockedBy).toContain(scenario.expectedGate)

    const targetGate = verdict.gates.find((g) => g.gateNo === scenario.expectedGate)
    expect(targetGate).toBeDefined()
    expect(targetGate?.passed).toBe(false)
    expect(targetGate?.reasonCode).toBeTruthy()
    expect(targetGate?.message.length).toBeGreaterThan(0)

    if (scenario.expectRewriteSuggested !== undefined) {
      expect(verdict.rewriteSuggested).toBe(scenario.expectRewriteSuggested)
    }
    if (scenario.expectAbandon !== undefined) {
      expect(verdict.abandon).toBe(scenario.expectAbandon)
    }
  })
})
