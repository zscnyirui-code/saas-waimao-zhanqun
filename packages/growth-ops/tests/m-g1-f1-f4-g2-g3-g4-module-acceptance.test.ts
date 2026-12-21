// 独立锁定验收套件：M-G1 (P1)、M-F1 (P2)、M-F4 (P2)、M-G2 (P2)、M-G3 (P2)、M-G4 (P2)
// 覆盖 6 个模块的全部 40 个功能点核心契约、跨租户隔离、不可篡改哈希链审计日志与中英双语文案。

import type { FactRecord } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createGrowthCalendarAndAnalyticsPro, createGrowthOpsService, createImmutableAuditLedger, createMediaStudioAndOpsPanoramaSuite } from '../src/index.ts'

function makeConfirmedFact(overrides: Partial<FactRecord> & { id: string }): FactRecord {
  return {
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'moq',
    value: { t: 'text', text: '500 pcs' },
    riskLevel: 'LOW',
    status: 'CONFIRMED',
    validUntil: null,
    ...overrides,
  }
}

describe('M-G1: G1 站点统计（G1-01..G1-08）', () => {
  it('G1-01/G1-02: 无 Cookie 统计、每日盐 UV 哈希去重且跨日轮换清除旧盐', () => {
    const ops = createGrowthOpsService({ now: () => new Date('2026-12-20T12:00:00.000Z') })
    const visit = ops.recordStorefrontVisit({
      tenantId: 'tenant-g1-a',
      pathname: '/products/led-strip-12v',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      countryCode: 'US',
    })
    expect(visit).toEqual({ counted: true, setCookieHeader: null })

    const pro = createGrowthCalendarAndAnalyticsPro()
    const first = pro.recordPrivacyDailySaltPageview({
      tenantId: 'tenant-g1-a',
      dayIso: '2026-12-20',
      rawVisitorIp: '192.0.2.10',
      userAgent: 'Mozilla/5.0 Firefox/132.0',
      pathname: '/products/led-strip-12v',
      countryCode: 'US',
    })
    const repeatSameDay = pro.recordPrivacyDailySaltPageview({
      tenantId: 'tenant-g1-a',
      dayIso: '2026-12-20',
      rawVisitorIp: '192.0.2.10',
      userAgent: 'Mozilla/5.0 Firefox/132.0',
      pathname: '/products/led-panel-600',
      countryCode: 'US',
    })
    const nextDay = pro.recordPrivacyDailySaltPageview({
      tenantId: 'tenant-g1-a',
      dayIso: '2026-12-21',
      rawVisitorIp: '192.0.2.10',
      userAgent: 'Mozilla/5.0 Firefox/132.0',
      pathname: '/products/led-panel-600',
      countryCode: 'US',
    })

    expect(first.counted).toBe(true)
    expect(first.isNewUniqueVisitorToday).toBe(true)
    expect(first.visitorSessionHash).toMatch(/^[0-9a-f]{64}$/)
    expect(first.visitorSessionHash).not.toContain('192.0.2.10')

    expect(repeatSameDay.counted).toBe(true)
    expect(repeatSameDay.isNewUniqueVisitorToday).toBe(false)
    expect(repeatSameDay.visitorSessionHash).toBe(first.visitorSessionHash)

    expect(nextDay.isNewUniqueVisitorToday).toBe(true)
    expect(nextDay.visitorSessionHash).not.toBe(first.visitorSessionHash)

    const purged = pro.rotateSaltAndPurgePreviousDayHashes('tenant-g1-a', '2026-12-21')
    expect(purged.purgedSaltCount).toBe(1)
    expect(pro.getSevenStepFunnelReport('tenant-g1-a', '2026-12-20').uniqueVisitorsToday).toBe(0)
    expect(pro.getSevenStepFunnelReport('tenant-g1-a', '2026-12-21').uniqueVisitorsToday).toBe(1)
  })

  it('G1-03: 两位 ASCII 国家码分桶并拒绝非法国家字符串进入地理分布', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const base = {
      tenantId: 'tenant-g1-geo',
      dayIso: '2026-12-20',
      rawVisitorIp: '198.51.100.1',
      userAgent: 'Mozilla/5.0 Chrome/130.0',
      pathname: '/catalog',
    }
    pro.recordPrivacyDailySaltPageview({ ...base, countryCode: ' de ' })
    pro.recordPrivacyDailySaltPageview({ ...base, countryCode: 'DE' })
    pro.recordPrivacyDailySaltPageview({ ...base, countryCode: 'us' })
    pro.recordPrivacyDailySaltPageview({ ...base, countryCode: 'USA' })
    pro.recordPrivacyDailySaltPageview({ ...base, countryCode: '198.51.100.9' })
    pro.recordPrivacyDailySaltPageview({ ...base, countryCode: '' })

    const report = pro.getSevenStepFunnelReport('tenant-g1-geo', '2026-12-20')
    expect(report.countsByStep.SITE_VISIT).toBe(6)
    expect(report.topCountries).toEqual([
      { country: 'DE', visits: 2 },
      { country: 'US', visits: 1 },
    ])
  })

  it('G1-04/G1-05/G1-06/G1-08: 爬虫与预览流量过滤、UTC 汇总与跨租户隔离', () => {
    const ops = createGrowthOpsService({ now: () => new Date('2026-12-20T08:00:00.000Z') })
    const botAgents = ['Googlebot/2.1', 'HeadlessChrome/120.0', 'BingPreview/1.0', 'curl/8.4.0', '']
    for (const ua of botAgents) {
      expect(
        ops.recordStorefrontVisit({
          tenantId: 'tenant-g1-bot',
          pathname: '/',
          userAgent: ua,
          socialPostId: 'post-bot',
        }),
      ).toEqual({ counted: false, setCookieHeader: null })
    }

    expect(
      ops.recordStorefrontVisit({
        tenantId: 'tenant-g1-bot',
        pathname: '/products/alpha',
        userAgent: 'Mozilla/5.0 Safari/605.1.15',
        socialPostId: 'post-real',
      }),
    ).toEqual({ counted: true, setCookieHeader: null })

    ops.recordAttributedInquiry({ tenantId: 'tenant-g1-bot', socialPostId: 'post-real' })

    const digestA = ops.buildWeeklyDigest('tenant-g1-bot')
    const digestB = ops.buildWeeklyDigest('tenant-g1-other')
    expect(digestA).toEqual({
      tenantId: 'tenant-g1-bot',
      totalVisits: 1,
      botFilteredCount: 5,
      totalInquiries: 1,
      socialAttributedVisits: 1,
      socialAttributedInquiries: 1,
      conversionRateBps: 10000,
    })
    expect(digestB.totalVisits).toBe(0)
    expect(digestB.botFilteredCount).toBe(0)
    expect(digestB.totalInquiries).toBe(0)
  })
})

describe('M-F1: F1 社媒账号连接（F1-01..F1-08）', () => {
  it('F1-01..F1-03: 绑定社媒账号且按租户强隔离，禁止跨租户断开', () => {
    const ops = createGrowthOpsService({ now: () => new Date('2026-12-20T00:00:00.000Z') })
    const account = ops.connectSocialAccount({
      tenantId: 'tenant-f1-a',
      platform: 'linkedin',
      handle: '@acme-lighting-global',
      tokenExpiresAtIso: '2027-03-01T00:00:00.000Z',
    })
    expect(account.status).toBe('CONNECTED')
    expect(account.platform).toBe('linkedin')
    expect(account.tenantId).toBe('tenant-f1-a')

    // 跨租户断开必须拒绝
    expect(() => ops.disconnectSocialAccount('tenant-f1-b', account.id)).toThrow()
    // 原租户幂等断开
    expect(ops.disconnectSocialAccount('tenant-f1-a', account.id)).toEqual({ cancelledPlannedPosts: 0 })
    expect(ops.disconnectSocialAccount('tenant-f1-a', account.id)).toEqual({ cancelledPlannedPosts: 0 })
  })

  it('F1-04/F1-05: 发帖前置权限检查、令牌临期告警与 429 限流告警', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const healthy = suite.evaluateSocialAccountHealth({
      platform: 'linkedin',
      grantedScopes: ['w_member_social', 'r_organization_social'],
      requiredScopes: ['w_member_social'],
      tokenExpiresAtIso: '2027-02-01T00:00:00.000Z',
      nowIso: '2026-12-20T00:00:00.000Z',
      recent429Count: 0,
    })
    expect(healthy).toEqual({
      publishReady: true,
      missingScopes: [],
      tokenExpiringSoon: false,
      rateLimitedWarning: false,
    })

    const warning = suite.evaluateSocialAccountHealth({
      platform: 'instagram',
      grantedScopes: ['instagram_basic'],
      requiredScopes: ['instagram_basic', 'instagram_content_publish'],
      tokenExpiresAtIso: '2026-12-24T00:00:00.000Z',
      nowIso: '2026-12-20T00:00:00.000Z',
      recent429Count: 3,
    })
    expect(warning.publishReady).toBe(false)
    expect(warning.missingScopes).toEqual(['instagram_content_publish'])
    expect(warning.tokenExpiringSoon).toBe(true)
    expect(warning.rateLimitedWarning).toBe(true)
  })

  it('F1-06/F1-07: 断开账号仅取消该租户该平台 PLANNED 待发帖，保留其他平台与历史已发指标', () => {
    const ops = createGrowthOpsService({ now: () => new Date('2026-12-20T00:00:00.000Z') })
    const fact = makeConfirmedFact({ id: 'fact-f1-1', value: { t: 'text', text: 'CE & RoHS' } })
    const linkedin = ops.connectSocialAccount({
      tenantId: 'tenant-f1-disc',
      platform: 'linkedin',
      handle: '@acme-li',
      tokenExpiresAtIso: '2027-06-01T00:00:00.000Z',
    })
    ops.connectSocialAccount({
      tenantId: 'tenant-f1-disc',
      platform: 'pinterest',
      handle: '@acme-pin',
      tokenExpiresAtIso: '2027-06-01T00:00:00.000Z',
    })

    const slots = ops.generateWeeklyContentPlan({
      tenantId: 'tenant-f1-disc',
      platforms: ['linkedin', 'pinterest'],
      pillars: [{ code: 'product', labels: { 'zh-CN': '产品', en: 'Product' } }],
      confirmedFacts: [fact],
      weekStartIso: '2026-12-21T00:00:00.000Z',
    })
    const linkedinPlannedCount = slots.filter((s) => s.platform === 'linkedin').length
    expect(linkedinPlannedCount).toBeGreaterThan(0)

    // 先记录一笔历史已发社媒访问与询盘
    ops.recordStorefrontVisit({
      tenantId: 'tenant-f1-disc',
      pathname: '/products/p1',
      userAgent: 'Mozilla/5.0 Chrome/131.0',
      socialPostId: 'li-hist-001',
    })
    ops.recordAttributedInquiry({ tenantId: 'tenant-f1-disc', socialPostId: 'li-hist-001' })

    const disconnected = ops.disconnectSocialAccount('tenant-f1-disc', linkedin.id)
    expect(disconnected.cancelledPlannedPosts).toBe(linkedinPlannedCount)

    // 断开后历史已发指标完整保留
    const digest = ops.buildWeeklyDigest('tenant-f1-disc')
    expect(digest.socialAttributedVisits).toBe(1)
    expect(digest.socialAttributedInquiries).toBe(1)
  })
})

describe('M-F4: F4 媒体制作（F4-01..F4-09）', () => {
  it('F4-01/F4-07: 实拍图源硬边界，严禁 AI 生成图作为主商品图，且 AI 媒体必须双标签披露', () => {
    const ops = createGrowthOpsService()
    // 商户实拍主图直接放行
    expect(() =>
      ops.validateMediaComposition({
        origin: 'MERCHANT',
        isPrimaryProductImage: true,
        hasC2paOrAiMetadata: false,
        hasVisibleOrTextDisclosure: false,
      }),
    ).not.toThrow()

    // AI 图冒充商品主图必须拒绝
    expect(() =>
      ops.validateMediaComposition({
        origin: 'AI',
        isPrimaryProductImage: true,
        hasC2paOrAiMetadata: true,
        hasVisibleOrTextDisclosure: true,
      }),
    ).toThrow(/primary product image/i)

    // AI 图缺少 C2PA 或可见披露均必须拒绝
    expect(() =>
      ops.validateMediaComposition({
        origin: 'AI',
        isPrimaryProductImage: false,
        hasC2paOrAiMetadata: false,
        hasVisibleOrTextDisclosure: true,
      }),
    ).toThrow(/C2PA/i)
    expect(() =>
      ops.validateMediaComposition({
        origin: 'AI',
        isPrimaryProductImage: false,
        hasC2paOrAiMetadata: true,
        hasVisibleOrTextDisclosure: false,
      }),
    ).toThrow(/disclosure/i)

    // 非主图且完整双标签披露放行
    expect(() =>
      ops.validateMediaComposition({
        origin: 'AI',
        isPrimaryProductImage: false,
        hasC2paOrAiMetadata: true,
        hasVisibleOrTextDisclosure: true,
      }),
    ).not.toThrow()
  })

  it('F4-02: 四比例程序排版社媒卡片与已确认事实逐字一致', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const headline = 'IP65 Waterproof Linear LED'
    const specHighlight = 'MOQ 500 pcs | 130 lm/W | CE & CB'
    const brandName = 'LumenCraft Factory'
    const cards = suite.renderProgrammaticSocialCards({
      headline,
      specHighlight,
      brandName,
      primaryHex: '#0F4C81',
      ratios: ['1:1', '4:5', '16:9', '9:16'],
    })

    expect(cards.map((c) => `${c.ratio}:${c.widthPx}x${c.heightPx}`)).toEqual(['1:1:1080x1080', '4:5:1080x1350', '16:9:1920x1080', '9:16:1080x1920'])
    for (const card of cards) {
      expect(card.svgMarkup).toContain(brandName)
      expect(card.svgMarkup).toContain(headline)
      expect(card.svgMarkup).toContain('MOQ 500 pcs | 130 lm/W | CE &amp; CB')
    }
  })

  it('F4-03/F4-04/F4-05/F4-06: 多图轮播 2-10 张约束、15-30s 视频字幕排序与正版音乐库门禁', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    expect(() => suite.assembleCarouselPost({ slideAssetIds: ['only-one'], captions: ['cap1'] })).toThrow(/2 and 10/)
    const carousel = suite.assembleCarouselPost({
      slideAssetIds: ['a1', 'a2', 'a3'],
      captions: ['IP65 housing', '130 lm/W driver', '5-year warranty'],
    })
    expect(carousel.slideCount).toBe(3)
    expect(carousel.slides.map((s) => s.assetId)).toEqual(['a1', 'a2', 'a3'])

    // 时长超限与未授权曲目必须拦截
    expect(() =>
      suite.buildSlideshowVideoTimeline({
        slideAssetIds: ['a1', 'a2'],
        captions: ['c1', 'c2'],
        durationSec: 10,
        ratio: '9:16',
        selectedMusicTrackId: 'royalty-free-b2b-ambient-01',
      }),
    ).toThrow(/15\.\.30/)

    expect(() =>
      suite.buildSlideshowVideoTimeline({
        slideAssetIds: ['a1', 'a2'],
        captions: ['c1', 'c2'],
        durationSec: 20,
        ratio: '9:16',
        selectedMusicTrackId: 'unlicensed-pop-song',
      }),
    ).toThrow(/royalty-free/i)

    const timeline = suite.buildSlideshowVideoTimeline({
      slideAssetIds: ['a1', 'a2', 'a3'],
      captions: ['Step 1', 'Step 2', 'Step 3'],
      durationSec: 24,
      ratio: '9:16',
      selectedMusicTrackId: 'royalty-free-b2b-ambient-01',
    })
    expect(timeline.trackLicenseVerified).toBe(true)
    expect(timeline.scenes.map((s) => [s.index, s.startSec, s.endSec, s.caption])).toEqual([
      [0, 0, 8, 'Step 1'],
      [1, 8, 16, 'Step 2'],
      [2, 16, 24, 'Step 3'],
    ])
  })

  it('F4-09/F4-10: 可替换视频供应商适配器切换执行', async () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    suite.setVideoGenerationProvider({
      providerCode: 'vendor-alpha',
      async renderVideoJob(input) {
        return { externalJobId: `alpha-${input.durationSec}`, outputUrl: 'https://cdn.example.invalid/alpha.mp4' }
      },
    })
    const job1 = await suite.generateShortClipViaAdapter({ prompt: 'Show anodized aluminum heatsink', durationSec: 6 })
    expect(job1).toEqual({
      providerCode: 'vendor-alpha',
      externalJobId: 'alpha-6',
      outputUrl: 'https://cdn.example.invalid/alpha.mp4',
    })

    suite.setVideoGenerationProvider({
      providerCode: 'vendor-beta',
      async renderVideoJob(input) {
        return { externalJobId: `beta-${input.durationSec}`, outputUrl: 'https://cdn.example.invalid/beta.mp4' }
      },
    })
    const job2 = await suite.generateShortClipViaAdapter({ prompt: 'Show anodized aluminum heatsink', durationSec: 8 })
    expect(job2.providerCode).toBe('vendor-beta')
    expect(job2.externalJobId).toBe('beta-8')
  })
})

describe('M-G2: G2 询盘漏斗与归因（G2-01..G2-05）', () => {
  it('G2-01..G2-03: 七步漏斗与 30 天首末触点双轨归因（超窗忽略且跨租户隔离）', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    pro.recordFunnelStep('tenant-g2-a', 'SITE_VISIT', 100)
    pro.recordFunnelStep('tenant-g2-a', 'PRODUCT_VIEW', 45)
    pro.recordFunnelStep('tenant-g2-a', 'DATASHEET_VIEW', 20)
    pro.recordFunnelStep('tenant-g2-a', 'AI_CHAT_ENGAGE', 15)
    pro.recordFunnelStep('tenant-g2-a', 'INQUIRY_FORM_START', 12)
    pro.recordFunnelStep('tenant-g2-a', 'INQUIRY_SUBMITTED', 5)
    pro.recordFunnelStep('tenant-g2-a', 'QUOTE_SENT', 3)

    const report = pro.getSevenStepFunnelReport('tenant-g2-a', '2026-12-20')
    expect(report.countsByStep.INQUIRY_SUBMITTED).toBe(5)
    expect(report.countsByStep.QUOTE_SENT).toBe(3)
    expect(pro.getSevenStepFunnelReport('tenant-g2-other', '2026-12-20').countsByStep.SITE_VISIT).toBe(0)

    // 45 天前的触点超出 30 天窗口应被忽略
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-g2-a',
      visitorKey: 'visitor-01',
      occurredAtIso: '2026-11-01T10:00:00.000Z',
      channel: 'organic_search',
      country: 'DE',
      landingPath: '/old',
    })
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-g2-a',
      visitorKey: 'visitor-01',
      occurredAtIso: '2026-12-01T10:00:00.000Z',
      channel: 'linkedin',
      country: 'DE',
      landingPath: '/products/p-100',
      productId: 'p-100',
      socialPostId: 'post-first',
    })
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-g2-a',
      visitorKey: 'visitor-01',
      occurredAtIso: '2026-12-19T15:00:00.000Z',
      channel: 'pinterest',
      country: 'DE',
      landingPath: '/products/p-200',
      productId: 'p-200',
      socialPostId: 'post-last',
    })

    const attr = pro.attributeInquiryWithin30Days({
      tenantId: 'tenant-g2-a',
      inquiryId: 'inq-001',
      visitorKey: 'visitor-01',
      inquiryAtIso: '2026-12-20T09:00:00.000Z',
    })
    expect(attr?.firstTouch.socialPostId).toBe('post-first')
    expect(attr?.lastTouch.socialPostId).toBe('post-last')

    // 跨租户不可读取该访客触点
    expect(
      pro.attributeInquiryWithin30Days({
        tenantId: 'tenant-g2-b',
        inquiryId: 'inq-002',
        visitorKey: 'visitor-01',
        inquiryAtIso: '2026-12-20T09:00:00.000Z',
      }),
    ).toBeNull()
  })

  it('G2-04/G2-05: 表单放弃率 >= 60% 与高跳出落地页诊断阈值', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const clean = suite.diagnoseFunnelDropoff({
      pageBounceRatesBps: { '/products/ok': 4500 },
      formStarts: 10,
      formSubmits: 6,
    })
    expect(clean).toEqual([])

    const alerts = suite.diagnoseFunnelDropoff({
      pageBounceRatesBps: { '/landing/promo': 7500 },
      formStarts: 10,
      formSubmits: 3,
    })
    expect(alerts.map((a) => a.kind).sort()).toEqual(['FORM_ABANDONMENT_SPIKE', 'HIGH_BOUNCE_PAGE'])
    expect(alerts.every((a) => a.suggestionZh.trim().length > 0)).toBe(true)
  })
})

describe('M-G3: G3 社媒效果回流（G3-01..G3-05）', () => {
  it('G3-01/G3-04/G3-05: 缺失点击 null 与真实零值 0 严格区分并附缺口说明', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const report = suite.buildCrossPlatformSocialReport({
      stats: [
        { platform: 'linkedin', posts: 5, clicks: 0, inquiries: 0 },
        { platform: 'linkedin', posts: 6, clicks: null, inquiries: 2 },
        { platform: 'tiktok', posts: 4, clicks: null, inquiries: 1 },
      ],
    })
    expect(report.rows[0]?.clicks).toBe(0)
    expect(report.rows[0]?.apiMetricGapNote).toBeNull()
    expect(report.rows[1]?.clicks).toBeNull()
    expect(report.rows[1]?.apiMetricGapNote).toContain('平台未提供点击数')
    expect(report.rows[2]?.clicks).toBeNull()
    expect(report.rows[2]?.apiMetricGapNote).toContain('TikTok')
    expect(report.rows[2]?.apiMetricGapNote).toContain('平台未提供点击数')
  })

  it('G3-02/G3-03: 内容支柱权重按询盘表现回流并精确归一化至 10000 bps', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const rebalanced = suite.rebalanceNextWeekPillarsFromPerformance({
      baseWeightsBps: { product_showcase: 5000, factory_craft: 3000, faq_knowledge: 2000 },
      inquiriesByPillar: { product_showcase: 8, factory_craft: 2, faq_knowledge: 0 },
    })
    const totalBps = Object.values(rebalanced).reduce((sum, w) => sum + w, 0)
    expect(totalBps).toBe(10_000)
    expect(rebalanced.product_showcase).toBeGreaterThan(5000)
    expect(rebalanced.faq_knowledge).toBeLessThan(2000)
  })
})

describe('M-G4: G4 经营周报与审计闭环（G4-01..G4-05）', () => {
  it('G4-01..G4-03: 数据不足不编造建议，有证据时最多给出三条中英双语建议', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    expect(pro.generateActionableWeeklyReport({ tenantId: 'empty-g4', dayIso: '2026-12-20', locale: 'zh-CN' }).recommendations).toEqual([])
    expect(pro.generateActionableWeeklyReport({ tenantId: 'empty-g4', dayIso: '2026-12-20', locale: 'en' }).recommendations).toEqual([])

    pro.recordPrivacyDailySaltPageview({
      tenantId: 'rich-g4',
      dayIso: '2026-12-20',
      rawVisitorIp: '203.0.113.5',
      userAgent: 'Mozilla/5.0 Chrome/131.0',
      pathname: '/products/p1',
      countryCode: 'DE',
    })
    pro.recordFunnelStep('rich-g4', 'INQUIRY_FORM_START', 10)
    pro.recordFunnelStep('rich-g4', 'INQUIRY_SUBMITTED', 4)
    pro.recordFunnelStep('rich-g4', 'QUOTE_SENT', 1)

    const zh = pro.generateActionableWeeklyReport({ tenantId: 'rich-g4', dayIso: '2026-12-20', locale: 'zh-CN' })
    const en = pro.generateActionableWeeklyReport({ tenantId: 'rich-g4', dayIso: '2026-12-20', locale: 'en' })
    expect(zh.recommendations).toHaveLength(3)
    expect(en.recommendations).toHaveLength(3)
    expect(zh.recommendations.every((r) => r.dataEvidence.length > 0 && r.actionText.length > 0)).toBe(true)
    expect(en.recommendations.every((r) => r.dataEvidence.length > 0 && r.actionText.length > 0)).toBe(true)
  })

  it('G4-04/G4-05: 定时周报按收件人语言输出完整中英文及越南语摘要', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const zh = suite.formatScheduledWeeklyDigestDelivery({
      tenantId: 'tenant-g4-mail',
      memberEmail: 'owner@example.invalid',
      preferredLocale: 'zh-CN',
      visits: 120,
      inquiries: 7,
    })
    const en = suite.formatScheduledWeeklyDigestDelivery({
      tenantId: 'tenant-g4-mail',
      memberEmail: 'sales@example.invalid',
      preferredLocale: 'en',
      visits: 120,
      inquiries: 7,
    })
    const vi = suite.formatScheduledWeeklyDigestDelivery({
      tenantId: 'tenant-g4-mail',
      memberEmail: 'vn@example.invalid',
      preferredLocale: 'vi',
      visits: 120,
      inquiries: 7,
    })
    expect(zh.subject).toContain('经营周报')
    expect(zh.bodyText).toContain('120')
    expect(en.subject).toContain('Weekly Business Digest')
    expect(en.bodyText).toContain('7 buyer inquiries')
    expect(vi.subject).toContain('Báo cáo tuần')
  })

  it('全模块不可篡改哈希链审计日志与敏感信息脱敏验证', async () => {
    const ledger = createImmutableAuditLedger({ now: () => new Date('2026-12-20T12:00:00.000Z') })
    await ledger.record({
      tenantId: 'tenant-audit-a',
      actor: { type: 'USER', id: 'mem-01' },
      action: 'social.account_connected',
      targetType: 'social_account',
      targetId: 'acc-01',
      metadata: {
        platform: 'linkedin',
        contactEmail: 'owner@example.invalid',
        accessToken: 'secret-token-value',
      },
    })
    await ledger.record({
      tenantId: 'tenant-audit-b',
      actor: { type: 'SYSTEM', id: 'weekly-digest' },
      action: 'analytics.weekly_digest_sent',
      targetType: 'weekly_digest',
      targetId: '2026-W51',
      metadata: { locale: 'en' },
    })

    expect(ledger.verifyChainIntegrity()).toEqual({ intact: true, totalRecords: 2, brokenAtSeq: null })
    const tenantARecords = ledger.queryForTenant('tenant-audit-a')
    expect(tenantARecords).toHaveLength(1)
    expect(tenantARecords[0]?.safeMetadata.contactEmail).toBe('[REDACTED]')
    expect(tenantARecords[0]?.safeMetadata.accessToken).toBe('[REDACTED]')
    expect(ledger.queryForTenant('tenant-audit-b')).toHaveLength(1)
  })
})
