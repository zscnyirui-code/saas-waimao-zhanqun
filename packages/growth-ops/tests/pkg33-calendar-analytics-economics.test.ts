import type { FactRecord } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { type CostComponentKind, createGrowthCalendarAndAnalyticsPro, type FunnelStepName, type IncidentKind } from '../src/index.ts'

const DAY_MS = 24 * 60 * 60 * 1000

function makeConfirmedFact(id: string, subjectType: FactRecord['subjectType'] = 'COMPANY', subjectId = 'comp-1'): FactRecord {
  return {
    id,
    subjectType,
    subjectId,
    attributeKey: 'certification_iso',
    value: { t: 'text', text: `Verified fact ${id}` },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  }
}

function makeProductCatalog(count: number, missingMediaCount = 0) {
  const products: Array<{
    readonly productId: string
    readonly modelCode: string
    readonly hasPublishableMedia: boolean
    readonly confirmedFactId: string
  }> = []
  const facts: FactRecord[] = [makeConfirmedFact('fact-company-iso9001', 'COMPANY', 'comp-1')]

  for (let i = 1; i <= count; i += 1) {
    const productId = `prod-${i}`
    const factId = `fact-prod-${i}`
    const hasPublishableMedia = i <= count - missingMediaCount
    products.push({
      productId,
      modelCode: `MDL-${1000 + i}`,
      hasPublishableMedia,
      confirmedFactId: factId,
    })
    facts.push(makeConfirmedFact(factId, 'PRODUCT', productId))
  }

  return { products, facts }
}

describe('F2 四周滚动内容日历与 F3 发布重试溯源', () => {
  it('generateFourWeekRollingCalendar 生成覆盖 weekIndex 0..3 的多平台排期槽位并绑定目标市场时区', () => {
    const pro = createGrowthCalendarAndAnalyticsPro({
      now: () => new Date('2026-12-07T00:00:00.000Z'),
    })
    const { products, facts } = makeProductCatalog(8)
    const startMondayIso = '2026-12-07T00:00:00.000Z'

    const cal = pro.generateFourWeekRollingCalendar({
      tenantId: 'tenant-cal-1',
      startMondayIso,
      targetMarketTimezone: 'Europe/Berlin',
      storefrontBaseUrl: 'https://lumina-lighting.example.com',
      platformFrequenciesPerWeek: {
        linkedin: 2,
        facebook: 3,
        instagram: 2,
      },
      products,
      companyConfirmedFacts: facts,
    })

    expect(cal.slots.length).toBe(28)
    expect(new Set(cal.slots.map((s) => s.weekIndex))).toEqual(new Set([0, 1, 2, 3]))
    expect(new Set(cal.slots.map((s) => s.platform))).toEqual(new Set(['linkedin', 'facebook', 'instagram']))

    const validFactIds = new Set(facts.map((f) => f.id))
    const startMs = Date.parse(startMondayIso)
    const fourWeeksEndMs = startMs + 28 * DAY_MS

    for (const slot of cal.slots) {
      expect(slot.tenantId).toBe('tenant-cal-1')
      expect(slot.status).toBe('PLANNED')
      expect(slot.targetTimezone).toBe('Europe/Berlin')
      expect(validFactIds.has(slot.sourceFactId)).toBe(true)
      const scheduledMs = Date.parse(slot.scheduledAtIso)
      expect(scheduledMs).toBeGreaterThanOrEqual(startMs)
      expect(scheduledMs).toBeLessThan(fourWeeksEndMs)
    }
  })

  it('产品充足时 14 天内同一 productId 绝不重复排入产品展示帖（相邻同产品间隔 >= 14 天）', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const { products, facts } = makeProductCatalog(10)

    const cal = pro.generateFourWeekRollingCalendar({
      tenantId: 'tenant-cal-dedup',
      startMondayIso: '2026-12-07T00:00:00.000Z',
      targetMarketTimezone: 'America/New_York',
      storefrontBaseUrl: 'https://apex-appliance.example.com',
      platformFrequenciesPerWeek: {
        linkedin: 2,
        facebook: 2,
      },
      products,
      companyConfirmedFacts: facts,
    })

    const showcaseSlots = cal.slots.filter((s) => s.pillarKind === 'PRODUCT_SHOWCASE' && s.productId !== null)
    expect(showcaseSlots.length).toBeGreaterThan(0)

    const timestampsByProduct = new Map<string, number[]>()
    for (const slot of showcaseSlots) {
      if (!slot.productId) continue
      const list = timestampsByProduct.get(slot.productId) ?? []
      list.push(Date.parse(slot.scheduledAtIso))
      timestampsByProduct.set(slot.productId, list)
    }

    for (const [, times] of timestampsByProduct) {
      const sorted = [...times].sort((a, b) => a - b)
      for (let i = 1; i < sorted.length; i += 1) {
        const prev = sorted[i - 1] ?? 0
        const curr = sorted[i] ?? 0
        expect(curr - prev).toBeGreaterThanOrEqual(14 * DAY_MS)
      }
    }
  })

  it('硬广促销类（PROMO_OFFER）占比严格 <= 30%（promoRatioBps <= 3000），且每槽位带完整 UTM 参数', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const { products, facts } = makeProductCatalog(8)

    const cal = pro.generateFourWeekRollingCalendar({
      tenantId: 'tenant-cal-utm',
      startMondayIso: '2026-12-07T00:00:00.000Z',
      targetMarketTimezone: 'Europe/London',
      storefrontBaseUrl: 'https://nordic-brew.example.com',
      platformFrequenciesPerWeek: {
        linkedin: 3,
        facebook: 3,
        pinterest: 4,
      },
      products,
      companyConfirmedFacts: facts,
    })

    expect(cal.promoRatioBps).toBeGreaterThanOrEqual(0)
    expect(cal.promoRatioBps).toBeLessThanOrEqual(3000)

    const promoCount = cal.slots.filter((s) => s.pillarKind === 'PROMO_OFFER').length
    const actualPromoBps = Math.round((promoCount / cal.slots.length) * 10_000)
    expect(actualPromoBps).toBeLessThanOrEqual(3000)

    for (const slot of cal.slots) {
      const parsed = new URL(slot.utmLandingUrl)
      expect(parsed.origin).toBe('https://nordic-brew.example.com')
      expect((parsed.searchParams.get('utm_source') ?? '').toLowerCase()).toContain(slot.platform)
      expect(parsed.searchParams.get('utm_medium')).toBe('social')
      expect((parsed.searchParams.get('utm_campaign') ?? '').trim().length).toBeGreaterThan(0)
      expect((parsed.searchParams.get('utm_content') ?? '').trim().length).toBeGreaterThan(0)
    }
  })

  it('对 hasPublishableMedia === false 的产品列入 missingMediaShotList，并输出 mondayPreviewDigest', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const { products, facts } = makeProductCatalog(6, 2)

    const cal = pro.generateFourWeekRollingCalendar({
      tenantId: 'tenant-cal-shotlist',
      startMondayIso: '2026-12-07T00:00:00.000Z',
      targetMarketTimezone: 'Asia/Dubai',
      storefrontBaseUrl: 'https://gulf-led.example.com',
      platformFrequenciesPerWeek: {
        linkedin: 2,
        facebook: 2,
      },
      products,
      companyConfirmedFacts: facts,
    })

    expect(cal.missingMediaShotList).toHaveLength(2)
    expect(cal.missingMediaShotList.map((m) => m.productId).sort()).toEqual(['prod-5', 'prod-6'])
    expect(cal.missingMediaShotList.map((m) => m.modelCode).sort()).toEqual(['MDL-1005', 'MDL-1006'])
    for (const item of cal.missingMediaShotList) {
      expect(item.suggestionZh.trim().length).toBeGreaterThan(0)
    }

    // 缺少可发布素材的产品不应被排入产品展示帖
    const scheduledProductIds = new Set(cal.slots.map((s) => s.productId).filter((id): id is string => id !== null))
    expect(scheduledProductIds.has('prod-5')).toBe(false)
    expect(scheduledProductIds.has('prod-6')).toBe(false)

    expect(Date.parse(cal.mondayPreviewDigest.weekStartIso)).toBe(Date.parse('2026-12-07T00:00:00.000Z'))
    expect(cal.mondayPreviewDigest.upcomingPostCount).toBeGreaterThan(0)
    expect(cal.mondayPreviewDigest.estimatedWalletMicrosUsd).toBeGreaterThan(0)
    expect(cal.mondayPreviewDigest.summaryZh.trim().length).toBeGreaterThan(0)
    expect(cal.mondayPreviewDigest.summaryEn.trim().length).toBeGreaterThan(0)
  })

  it('publishSlotWithRetryAndProvenance 前 2 次瞬时网络抛错、第 3 次成功时自动重试并完整记录发布溯源', async () => {
    const pro = createGrowthCalendarAndAnalyticsPro({
      now: () => new Date('2026-12-08T09:15:00.000Z'),
    })
    const { products, facts } = makeProductCatalog(4)
    const cal = pro.generateFourWeekRollingCalendar({
      tenantId: 'tenant-pub-ok',
      startMondayIso: '2026-12-07T00:00:00.000Z',
      targetMarketTimezone: 'Europe/Berlin',
      storefrontBaseUrl: 'https://lumina.example.com',
      platformFrequenciesPerWeek: { linkedin: 2 },
      products,
      companyConfirmedFacts: facts,
    })

    const targetSlot = cal.slots[0]
    expect(targetSlot).toBeDefined()
    if (!targetSlot) return

    const observedAttempts: number[] = []
    const provenance = await pro.publishSlotWithRetryAndProvenance({
      slot: targetSlot,
      promptVersion: 'social.linkedin.v3.1',
      standingGrantId: 'grant-li-2026-01',
      publisherFn: async (attempt) => {
        observedAttempts.push(attempt)
        if (attempt < 3) {
          throw new Error(`transient upstream timeout on attempt ${attempt}`)
        }
        return { externalPostId: 'urn:li:share:77889900' }
      },
    })

    expect(observedAttempts).toEqual([1, 2, 3])
    expect(provenance.slotId).toBe(targetSlot.slotId)
    expect(provenance.tenantId).toBe('tenant-pub-ok')
    expect(provenance.platform).toBe('linkedin')
    expect(provenance.externalPostId).toBe('urn:li:share:77889900')
    expect(provenance.attemptsUsed).toBe(3)
    expect(provenance.promptVersion).toBe('social.linkedin.v3.1')
    expect(provenance.referencedFactIds).toContain(targetSlot.sourceFactId)
    expect(provenance.standingGrantId).toBe('grant-li-2026-01')
    expect(Number.isNaN(Date.parse(provenance.publishedAtIso))).toBe(false)

    expect(pro.listPublishProvenance('tenant-pub-ok')).toHaveLength(1)
    expect(pro.listPublishProvenance('tenant-pub-ok')[0]?.externalPostId).toBe('urn:li:share:77889900')
    expect(pro.listPublishProvenance('other-tenant')).toHaveLength(0)
  })

  it('publishSlotWithRetryAndProvenance 连续 3 次全部失败时抛错且绝不伪造成功溯源记录', async () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const { products, facts } = makeProductCatalog(4)
    const cal = pro.generateFourWeekRollingCalendar({
      tenantId: 'tenant-pub-fail',
      startMondayIso: '2026-12-07T00:00:00.000Z',
      targetMarketTimezone: 'Europe/Berlin',
      storefrontBaseUrl: 'https://lumina.example.com',
      platformFrequenciesPerWeek: { facebook: 1 },
      products,
      companyConfirmedFacts: facts,
    })

    const slot = cal.slots[0]
    expect(slot).toBeDefined()
    if (!slot) return

    const attempts: number[] = []
    await expect(
      pro.publishSlotWithRetryAndProvenance({
        slot,
        promptVersion: 'social.fb.v1.0',
        standingGrantId: 'grant-fb-09',
        publisherFn: async (attempt) => {
          attempts.push(attempt)
          throw new Error(`503 gateway unavailable #${attempt}`)
        },
      }),
    ).rejects.toThrow()

    expect(attempts).toEqual([1, 2, 3])
    expect(pro.listPublishProvenance('tenant-pub-fail')).toHaveLength(0)
  })
})

describe('G1..G4 每日盐 UV 去重、七步转化漏斗、30 天首末次双轨归因与经营周报', () => {
  it('recordPrivacyDailySaltPageview 同日同 IP+UA 多次访问仅记 1 名 UV，且自动过滤爬虫 UA', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const chromeUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'

    const first = pro.recordPrivacyDailySaltPageview({
      tenantId: 'tenant-uv',
      dayIso: '2026-11-28',
      rawVisitorIp: '198.51.100.25',
      userAgent: chromeUa,
      pathname: '/en/products/led-highbay',
      countryCode: 'US',
      channel: 'organic_search',
    })
    expect(first.counted).toBe(true)
    expect(first.isNewUniqueVisitorToday).toBe(true)
    expect(first.visitorSessionHash.length).toBeGreaterThanOrEqual(16)
    expect(first.visitorSessionHash).not.toContain('198.51.100.25')

    const secondSameVisitor = pro.recordPrivacyDailySaltPageview({
      tenantId: 'tenant-uv',
      dayIso: '2026-11-28',
      rawVisitorIp: '198.51.100.25',
      userAgent: chromeUa,
      pathname: '/en/contact',
      countryCode: 'US',
    })
    expect(secondSameVisitor.counted).toBe(true)
    expect(secondSameVisitor.isNewUniqueVisitorToday).toBe(false)
    expect(secondSameVisitor.visitorSessionHash).toBe(first.visitorSessionHash)

    const googlebot = pro.recordPrivacyDailySaltPageview({
      tenantId: 'tenant-uv',
      dayIso: '2026-11-28',
      rawVisitorIp: '66.249.66.1',
      userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      pathname: '/en/products/led-highbay',
      countryCode: 'US',
    })
    expect(googlebot.counted).toBe(false)
    expect(googlebot.isNewUniqueVisitorToday).toBe(false)

    const report = pro.getSevenStepFunnelReport('tenant-uv', '2026-11-28')
    expect(report.uniqueVisitorsToday).toBe(1)
  })

  it('rotateSaltAndPurgePreviousDayHashes 跨日轮换盐值并清除旧日哈希，禁止跨日追踪同一访客', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/133.0'

    const day1 = pro.recordPrivacyDailySaltPageview({
      tenantId: 'tenant-salt',
      dayIso: '2026-11-28',
      rawVisitorIp: '203.0.113.88',
      userAgent: ua,
      pathname: '/de/products',
      countryCode: 'DE',
    })
    expect(day1.isNewUniqueVisitorToday).toBe(true)

    const rotated = pro.rotateSaltAndPurgePreviousDayHashes('tenant-salt', '2026-11-29')
    expect(rotated.purgedSaltCount).toBeGreaterThanOrEqual(1)

    // 再次对同一天执行清理应返回 0，证明旧日盐与哈希桶已被真正删除而非假返回
    const rotatedAgain = pro.rotateSaltAndPurgePreviousDayHashes('tenant-salt', '2026-11-29')
    expect(rotatedAgain.purgedSaltCount).toBe(0)

    const day2 = pro.recordPrivacyDailySaltPageview({
      tenantId: 'tenant-salt',
      dayIso: '2026-11-29',
      rawVisitorIp: '203.0.113.88',
      userAgent: ua,
      pathname: '/de/products',
      countryCode: 'DE',
    })
    expect(day2.isNewUniqueVisitorToday).toBe(true)
    expect(day2.visitorSessionHash).not.toBe(day1.visitorSessionHash)
    expect(day2.visitorSessionHash).not.toContain('203.0.113.88')
    expect(pro.getSevenStepFunnelReport('tenant-salt', '2026-11-29').uniqueVisitorsToday).toBe(1)
  })

  it('recordFunnelStep + getSevenStepFunnelReport 完整统计全部 7 步转化漏斗与国家访问排行', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const ua = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36'

    for (const [idx, country] of ['DE', 'DE', 'DE', 'US', 'US', 'FR'].entries()) {
      pro.recordPrivacyDailySaltPageview({
        tenantId: 'tenant-funnel',
        dayIso: '2026-11-28',
        rawVisitorIp: `192.0.2.${10 + idx}`,
        userAgent: ua,
        pathname: '/en',
        countryCode: country,
      })
    }

    const baseline = pro.getSevenStepFunnelReport('tenant-funnel', '2026-11-28')

    const stepTargets: ReadonlyArray<readonly [FunnelStepName, number]> = [
      ['SITE_VISIT', 120],
      ['PRODUCT_VIEW', 80],
      ['DATASHEET_VIEW', 45],
      ['AI_CHAT_ENGAGE', 28],
      ['INQUIRY_FORM_START', 18],
      ['INQUIRY_SUBMITTED', 11],
      ['QUOTE_SENT', 5],
    ]
    for (const [step, count] of stepTargets) {
      pro.recordFunnelStep('tenant-funnel', step, count)
    }

    const report = pro.getSevenStepFunnelReport('tenant-funnel', '2026-11-28')
    expect(report.uniqueVisitorsToday).toBe(6)
    expect(report.countsByStep.SITE_VISIT).toBe(baseline.countsByStep.SITE_VISIT + 120)
    expect(report.countsByStep.PRODUCT_VIEW).toBe(80)
    expect(report.countsByStep.DATASHEET_VIEW).toBe(45)
    expect(report.countsByStep.AI_CHAT_ENGAGE).toBe(28)
    expect(report.countsByStep.INQUIRY_FORM_START).toBe(18)
    expect(report.countsByStep.INQUIRY_SUBMITTED).toBe(11)
    expect(report.countsByStep.QUOTE_SENT).toBe(5)

    expect(report.topCountries.slice(0, 3)).toEqual([
      { country: 'DE', visits: 3 },
      { country: 'US', visits: 2 },
      { country: 'FR', visits: 1 },
    ])
  })

  it('recordTouchpointForVisitor + attributeInquiryWithin30Days 实现 30 天内首次与末次双轨五维归因', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()

    // 第 1 天：经 LinkedIn 帖子访问产品 A
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-attr',
      visitorKey: 'visitor-hans',
      occurredAtIso: '2026-11-05T08:30:00.000Z',
      channel: 'linkedin',
      country: 'DE',
      landingPath: '/de/products/industrial-floodlight',
      productId: 'prod-A',
      socialPostId: 'li-post-2026-88',
    })

    // 第 5 天：经邮件点击访问证书页
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-attr',
      visitorKey: 'visitor-hans',
      occurredAtIso: '2026-11-09T13:00:00.000Z',
      channel: 'email',
      country: 'DE',
      landingPath: '/de/certifications',
      productId: null,
      socialPostId: null,
    })

    // 第 10 天：经自然搜索访问首页后提交询盘
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-attr',
      visitorKey: 'visitor-hans',
      occurredAtIso: '2026-11-14T10:00:00.000Z',
      channel: 'organic_search',
      country: 'DE',
      landingPath: '/de',
      productId: null,
      socialPostId: null,
    })

    const attributed = pro.attributeInquiryWithin30Days({
      tenantId: 'tenant-attr',
      inquiryId: 'inq-de-1001',
      visitorKey: 'visitor-hans',
      inquiryAtIso: '2026-11-14T10:12:00.000Z',
    })

    expect(attributed).not.toBeNull()
    expect(attributed?.inquiryId).toBe('inq-de-1001')
    expect(attributed?.firstTouch).toEqual({
      channel: 'linkedin',
      country: 'DE',
      landingPath: '/de/products/industrial-floodlight',
      productId: 'prod-A',
      socialPostId: 'li-post-2026-88',
      occurredAtIso: '2026-11-05T08:30:00.000Z',
    })
    expect(attributed?.lastTouch).toEqual({
      channel: 'organic_search',
      country: 'DE',
      landingPath: '/de',
      productId: null,
      socialPostId: null,
      occurredAtIso: '2026-11-14T10:00:00.000Z',
    })
  })

  it('attributeInquiryWithin30Days 自动剔除超过 30 天窗口的陈旧触点，绝不误归因', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()

    // 仅存在 45 天前的陈旧触点 -> 返回 null
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-attr-exp',
      visitorKey: 'visitor-stale-only',
      occurredAtIso: '2026-10-01T08:00:00.000Z',
      channel: 'facebook',
      country: 'GB',
      landingPath: '/en/promo',
      productId: 'prod-old',
      socialPostId: 'fb-old-1',
    })

    expect(
      pro.attributeInquiryWithin30Days({
        tenantId: 'tenant-attr-exp',
        inquiryId: 'inq-stale-1',
        visitorKey: 'visitor-stale-only',
        inquiryAtIso: '2026-11-15T08:00:00.000Z',
      }),
    ).toBeNull()

    // 混合 45 天前陈旧触点 + 12 天前有效触点 + 当日触点 -> 首次触点取 12 天前，剔除 45 天前
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-attr-exp',
      visitorKey: 'visitor-mixed',
      occurredAtIso: '2026-10-01T08:00:00.000Z',
      channel: 'facebook',
      country: 'GB',
      landingPath: '/en/old-campaign',
      productId: 'prod-old',
      socialPostId: 'fb-expired-99',
    })
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-attr-exp',
      visitorKey: 'visitor-mixed',
      occurredAtIso: '2026-11-03T09:00:00.000Z',
      channel: 'linkedin',
      country: 'GB',
      landingPath: '/en/products/air-purifier',
      productId: 'prod-ap-1',
      socialPostId: 'li-fresh-12',
    })
    pro.recordTouchpointForVisitor({
      tenantId: 'tenant-attr-exp',
      visitorKey: 'visitor-mixed',
      occurredAtIso: '2026-11-15T07:50:00.000Z',
      channel: 'direct',
      country: 'GB',
      landingPath: '/en/inquiry',
      productId: null,
      socialPostId: null,
    })

    const mixedAttr = pro.attributeInquiryWithin30Days({
      tenantId: 'tenant-attr-exp',
      inquiryId: 'inq-mixed-2',
      visitorKey: 'visitor-mixed',
      inquiryAtIso: '2026-11-15T08:00:00.000Z',
    })

    expect(mixedAttr).not.toBeNull()
    expect(mixedAttr?.firstTouch.channel).toBe('linkedin')
    expect(mixedAttr?.firstTouch.socialPostId).toBe('li-fresh-12')
    expect(mixedAttr?.lastTouch.channel).toBe('direct')
  })

  it('generateActionableWeeklyReport 支持 zh-CN 与 en 双语，严格输出 3 条带非空 dataEvidence 的经营建议', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()
    const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1.15'

    for (let i = 1; i <= 5; i += 1) {
      pro.recordPrivacyDailySaltPageview({
        tenantId: 'tenant-weekly',
        dayIso: '2026-11-28',
        rawVisitorIp: `198.51.100.${i}`,
        userAgent: ua,
        pathname: '/en/products/espresso-maker',
        countryCode: 'US',
      })
    }
    pro.recordFunnelStep('tenant-weekly', 'PRODUCT_VIEW', 40)
    pro.recordFunnelStep('tenant-weekly', 'INQUIRY_FORM_START', 20)
    pro.recordFunnelStep('tenant-weekly', 'INQUIRY_SUBMITTED', 4)
    pro.recordFunnelStep('tenant-weekly', 'QUOTE_SENT', 2)

    const zhReport = pro.generateActionableWeeklyReport({
      tenantId: 'tenant-weekly',
      dayIso: '2026-11-28',
      locale: 'zh-CN',
    })
    const enReport = pro.generateActionableWeeklyReport({
      tenantId: 'tenant-weekly',
      dayIso: '2026-11-28',
      locale: 'en',
    })

    expect(zhReport.tenantId).toBe('tenant-weekly')
    expect(zhReport.locale).toBe('zh-CN')
    expect(zhReport.uniqueVisitors).toBe(5)
    expect(zhReport.inquiriesCount).toBe(4)
    expect(zhReport.quotesSentCount).toBe(2)
    expect(zhReport.recommendations).toHaveLength(3)

    expect(enReport.tenantId).toBe('tenant-weekly')
    expect(enReport.locale).toBe('en')
    expect(enReport.recommendations).toHaveLength(3)

    for (let i = 0; i < 3; i += 1) {
      const zhRec = zhReport.recommendations[i]
      const enRec = enReport.recommendations[i]
      expect(zhRec).toBeDefined()
      expect(enRec).toBeDefined()
      if (!zhRec || !enRec) continue

      expect(zhRec.code.trim().length).toBeGreaterThan(0)
      expect(zhRec.dataEvidence.trim().length).toBeGreaterThan(0)
      expect(zhRec.actionText.trim().length).toBeGreaterThan(0)
      expect(zhRec.actionText).toMatch(/[\u4e00-\u9fff]/)

      expect(enRec.code.trim().length).toBeGreaterThan(0)
      expect(enRec.dataEvidence.trim().length).toBeGreaterThan(0)
      expect(enRec.actionText.trim().length).toBeGreaterThan(0)
      expect(enRec.actionText).toMatch(/[A-Za-z]/)
      expect(enRec.actionText).not.toBe(zhRec.actionText)
    }
  })
})

describe('I4 单位经济毛利核算与 I6 告警分级路由', () => {
  it('recordTenantCostAndRevenue + getTenantUnitEconomics 准确汇总六类成本科目并精确核算毛利与毛利率（bps）', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()

    const ledgerEntries: ReadonlyArray<{
      readonly component: CostComponentKind
      readonly rawCostMicrosUsd: number
      readonly billedRevenueMicrosUsd: number
    }> = [
      { component: 'MODEL_CALL', rawCostMicrosUsd: 200_000, billedRevenueMicrosUsd: 350_000 },
      { component: 'MODEL_CALL', rawCostMicrosUsd: 100_000, billedRevenueMicrosUsd: 150_000 },
      { component: 'OCR_PARSE', rawCostMicrosUsd: 100_000, billedRevenueMicrosUsd: 150_000 },
      { component: 'OBJECT_STORAGE', rawCostMicrosUsd: 50_000, billedRevenueMicrosUsd: 80_000 },
      { component: 'CDN_EGRESS', rawCostMicrosUsd: 70_000, billedRevenueMicrosUsd: 100_000 },
      { component: 'SOCIAL_AGGREGATOR', rawCostMicrosUsd: 120_000, billedRevenueMicrosUsd: 100_000 },
      { component: 'EMAIL_SMS', rawCostMicrosUsd: 60_000, billedRevenueMicrosUsd: 70_000 },
    ]

    for (const entry of ledgerEntries) {
      pro.recordTenantCostAndRevenue({
        tenantId: 'tenant-econ-1',
        component: entry.component,
        rawCostMicrosUsd: entry.rawCostMicrosUsd,
        billedRevenueMicrosUsd: entry.billedRevenueMicrosUsd,
        modelKey: entry.component === 'MODEL_CALL' ? 'claude-sonnet-4-5' : undefined,
        industryCode: 'lighting',
      })
    }

    // 另一租户成本绝不串入本租户台账
    pro.recordTenantCostAndRevenue({
      tenantId: 'tenant-econ-other',
      component: 'MODEL_CALL',
      rawCostMicrosUsd: 999_000,
      billedRevenueMicrosUsd: 1_500_000,
    })

    const econ = pro.getTenantUnitEconomics('tenant-econ-1')
    expect(econ.tenantId).toBe('tenant-econ-1')
    expect(econ.billedRevenueMicrosUsd).toBe(1_000_000)
    expect(econ.rawCostMicrosUsd).toBe(700_000)
    expect(econ.grossProfitMicrosUsd).toBe(300_000)
    expect(econ.grossMarginBps).toBe(3000)
    expect(econ.breakdownByComponent).toEqual({
      MODEL_CALL: 300_000,
      OCR_PARSE: 100_000,
      OBJECT_STORAGE: 50_000,
      CDN_EGRESS: 70_000,
      SOCIAL_AGGREGATOR: 120_000,
      EMAIL_SMS: 60_000,
    })
  })

  it('routePlatformAlert 严格将四大高危故障路由为 P1 半夜叫人，其余常规异常路由为 P2 工作时间队列', () => {
    const pro = createGrowthCalendarAndAnalyticsPro()

    const p1Incidents: readonly IncidentKind[] = ['WIDESPREAD_SITE_OUTAGE', 'INQUIRY_PIPELINE_LOSS', 'PAYMENT_WEBHOOK_BACKLOG', 'SUSPECTED_DATA_BREACH']
    for (const kind of p1Incidents) {
      expect(pro.routePlatformAlert(kind)).toEqual({
        incidentKind: kind,
        severity: 'P1_PAGE_IMMEDIATELY_24X7',
        wakeOnCallAtNight: true,
      })
    }

    const p2Incidents: readonly IncidentKind[] = ['SINGLE_DOMAIN_SSL_DELAY', 'SOCIAL_POST_RATE_LIMITED', 'TRANSLATION_BATCH_SLOW']
    for (const kind of p2Incidents) {
      expect(pro.routePlatformAlert(kind)).toEqual({
        incidentKind: kind,
        severity: 'P2_BUSINESS_HOURS_QUEUE',
        wakeOnCallAtNight: false,
      })
    }
  })
})
