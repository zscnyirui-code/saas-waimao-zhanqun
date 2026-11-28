import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import {
  type CardAspectRatio,
  createImmutableAuditLedger,
  createMediaStudioAndOpsPanoramaSuite,
  type OpsQueueName,
  type VideoGenerationProviderAdapter,
} from '../src/index.ts'

describe('F1-04 / F1-05 社媒发帖前置权限检查与账号令牌/限流健康监控', () => {
  it('缺失必选 OAuth scope 时标记 publishReady === false 并完整列出 missingScopes，齐全且健康时允许发布', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const missingResult = suite.evaluateSocialAccountHealth({
      platform: 'instagram',
      grantedScopes: ['instagram_basic', 'pages_show_list'],
      requiredScopes: ['instagram_basic', 'instagram_content_publish', 'pages_show_list', 'pages_read_engagement'],
      tokenExpiresAtIso: '2026-12-28T00:00:00.000Z',
      nowIso: '2026-11-28T00:00:00.000Z',
      recent429Count: 0,
    })

    expect(missingResult.publishReady).toBe(false)
    expect(missingResult.missingScopes).toEqual(['instagram_content_publish', 'pages_read_engagement'])
    expect(missingResult.tokenExpiringSoon).toBe(false)
    expect(missingResult.rateLimitedWarning).toBe(false)

    const healthyResult = suite.evaluateSocialAccountHealth({
      platform: 'linkedin',
      grantedScopes: ['r_organization_social', 'w_organization_social', 'rw_organization_admin'],
      requiredScopes: ['r_organization_social', 'w_organization_social'],
      tokenExpiresAtIso: '2026-12-25T00:00:00.000Z',
      nowIso: '2026-11-28T00:00:00.000Z',
      recent429Count: 0,
    })

    expect(healthyResult).toEqual({
      publishReady: true,
      missingScopes: [],
      tokenExpiringSoon: false,
      rateLimitedWarning: false,
    })
  })

  it('令牌距过期不足 7 天标记 tokenExpiringSoon === true，近期高频 429 标记 rateLimitedWarning === true，已过期则阻断发布', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const expiringAndRateLimited = suite.evaluateSocialAccountHealth({
      platform: 'facebook',
      grantedScopes: ['pages_manage_posts', 'pages_read_engagement'],
      requiredScopes: ['pages_manage_posts', 'pages_read_engagement'],
      tokenExpiresAtIso: '2026-12-01T12:00:00.000Z', // 仅剩 3.5 天（< 7 天）
      nowIso: '2026-11-28T00:00:00.000Z',
      recent429Count: 5,
    })

    expect(expiringAndRateLimited.missingScopes).toEqual([])
    expect(expiringAndRateLimited.tokenExpiringSoon).toBe(true)
    expect(expiringAndRateLimited.rateLimitedWarning).toBe(true)

    const expiredResult = suite.evaluateSocialAccountHealth({
      platform: 'tiktok',
      grantedScopes: ['video.publish', 'user.info.basic'],
      requiredScopes: ['video.publish'],
      tokenExpiresAtIso: '2026-11-27T23:59:59.000Z',
      nowIso: '2026-11-28T00:00:00.000Z',
      recent429Count: 0,
    })

    expect(expiredResult.publishReady).toBe(false)
    expect(expiredResult.tokenExpiringSoon).toBe(true)
  })
})

describe('F4-01..05, 10 四比例图文卡片程序排版、多图轮播、15-30s 视频清单与正版音乐守卫', () => {
  it('renderProgrammaticSocialCards 输出全部 4 种标准比例合法 SVG 并对标题/卖点做 XML/HTML 转义防注入', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const ratios: readonly CardAspectRatio[] = ['1:1', '4:5', '16:9', '9:16']

    const cards = suite.renderProgrammaticSocialCards({
      headline: 'IP66 High-Bay <script>alert("xss")</script> & 190lm/W',
      specHighlight: '50,000h L80B10 "UL & ENEC"',
      brandName: 'Lumina Industrial',
      primaryHex: '#0F4C81',
      ratios,
    })

    expect(cards).toHaveLength(4)
    const expectedDims: Record<CardAspectRatio, { readonly widthPx: number; readonly heightPx: number }> = {
      '1:1': { widthPx: 1080, heightPx: 1080 },
      '4:5': { widthPx: 1080, heightPx: 1350 },
      '16:9': { widthPx: 1920, heightPx: 1080 },
      '9:16': { widthPx: 1080, heightPx: 1920 },
    }

    for (const card of cards) {
      expect(card.widthPx).toBe(expectedDims[card.ratio].widthPx)
      expect(card.heightPx).toBe(expectedDims[card.ratio].heightPx)
      expect(card.svgMarkup).toContain('<svg')
      expect(card.svgMarkup).toContain('</svg>')
      expect(card.svgMarkup).toContain('#0F4C81')
      expect(card.svgMarkup).toContain('Lumina Industrial')
      expect(card.svgMarkup).toContain('190lm/W')
      expect(card.svgMarkup).not.toContain('<script>')
      expect(card.svgMarkup).toContain('&lt;script&gt;')
      expect(card.svgMarkup).toContain('&amp;')
    }
  })

  it('assembleCarouselPost 支持 2–10 张轮播图组装，少于 2 张或超过 10 张抛出 AppError', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const valid = suite.assembleCarouselPost({
      slideAssetIds: ['asset-1', 'asset-2', 'asset-3'],
      captions: ['IP66 Die-Cast Housing', 'MeanWell Driver Inside', '5-Year Warranty'],
    })

    expect(valid.slideCount).toBe(3)
    expect(valid.slides).toEqual([
      { assetId: 'asset-1', caption: 'IP66 Die-Cast Housing' },
      { assetId: 'asset-2', caption: 'MeanWell Driver Inside' },
      { assetId: 'asset-3', caption: '5-Year Warranty' },
    ])

    const maxValid = suite.assembleCarouselPost({
      slideAssetIds: Array.from({ length: 10 }, (_, idx) => `asset-${idx + 1}`),
      captions: Array.from({ length: 10 }, (_, idx) => `Slide ${idx + 1}`),
    })
    expect(maxValid.slideCount).toBe(10)

    expect(() =>
      suite.assembleCarouselPost({
        slideAssetIds: ['only-one'],
        captions: ['Single slide'],
      }),
    ).toThrow(AppError)

    expect(() =>
      suite.assembleCarouselPost({
        slideAssetIds: Array.from({ length: 11 }, (_, idx) => `asset-${idx + 1}`),
        captions: Array.from({ length: 11 }, (_, idx) => `Slide ${idx + 1}`),
      }),
    ).toThrow(AppError)
  })

  it('buildSlideshowVideoTimeline 强制 15..30 秒时长，拒绝非平台正版免版税曲目，合法曲目输出首尾闭合分镜时间轴', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const baseAssets = ['img-front', 'img-detail', 'img-lab']
    const baseCaptions = ['CNC Aluminum Body', 'Zero Flicker Driver', 'TUV & UL Certified']

    // 时长越界拦截（< 15s 或 > 30s）
    expect(() =>
      suite.buildSlideshowVideoTimeline({
        slideAssetIds: baseAssets,
        captions: baseCaptions,
        durationSec: 12,
        ratio: '9:16',
        selectedMusicTrackId: 'royalty-free-b2b-ambient-01',
      }),
    ).toThrow(AppError)

    expect(() =>
      suite.buildSlideshowVideoTimeline({
        slideAssetIds: baseAssets,
        captions: baseCaptions,
        durationSec: 35,
        ratio: '9:16',
        selectedMusicTrackId: 'royalty-free-b2b-ambient-01',
      }),
    ).toThrow(AppError)

    // F4-05 版权红线：未在平台正版免版税曲库内的曲目 ID 必须抛 AppError 拒绝
    expect(() =>
      suite.buildSlideshowVideoTimeline({
        slideAssetIds: baseAssets,
        captions: baseCaptions,
        durationSec: 24,
        ratio: '9:16',
        selectedMusicTrackId: 'unlicensed-commercial-top40-pop-hit',
      }),
    ).toThrow(AppError)

    const timeline = suite.buildSlideshowVideoTimeline({
      slideAssetIds: baseAssets,
      captions: baseCaptions,
      durationSec: 24,
      ratio: '9:16',
      selectedMusicTrackId: 'royalty-free-b2b-ambient-01',
    })

    expect(timeline.durationSec).toBe(24)
    expect(timeline.ratio).toBe('9:16')
    expect(timeline.trackLicenseVerified).toBe(true)
    expect(timeline.trackId).toBe('royalty-free-b2b-ambient-01')
    expect(timeline.scenes).toHaveLength(3)
    expect(timeline.scenes[0]?.startSec).toBe(0)
    expect(timeline.scenes[timeline.scenes.length - 1]?.endSec).toBe(24)

    for (let i = 0; i < timeline.scenes.length; i += 1) {
      const scene = timeline.scenes[i]
      expect(scene?.index).toBe(i)
      expect(scene?.assetId).toBe(baseAssets[i])
      expect(scene?.caption).toBe(baseCaptions[i])
      expect(scene?.endSec).toBeGreaterThan(scene?.startSec ?? 0)
      if (i > 0) {
        expect(scene?.startSec).toBeCloseTo(timeline.scenes[i - 1]?.endSec ?? 0, 5)
      }
    }
  })

  it('setVideoGenerationProvider + generateShortClipViaAdapter 支持视频模型供应商热插拔替换（F4-10）', async () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const runwayAdapter: VideoGenerationProviderAdapter = {
      providerCode: 'runway-gen3-alpha',
      async renderVideoJob(input) {
        return {
          externalJobId: `rw-${input.durationSec}s`,
          outputUrl: 'https://cdn.example.com/renders/rw-clip.mp4',
        }
      },
    }

    const veoAdapter: VideoGenerationProviderAdapter = {
      providerCode: 'google-veo-2',
      async renderVideoJob(input) {
        return {
          externalJobId: `veo-${input.durationSec}s`,
          outputUrl: 'https://cdn.example.com/renders/veo-clip.mp4',
        }
      },
    }

    suite.setVideoGenerationProvider(runwayAdapter)
    const firstClip = await suite.generateShortClipViaAdapter({
      prompt: 'Slow pan across brushed stainless espresso machine on marble counter',
      durationSec: 6,
    })
    expect(firstClip).toEqual({
      providerCode: 'runway-gen3-alpha',
      externalJobId: 'rw-6s',
      outputUrl: 'https://cdn.example.com/renders/rw-clip.mp4',
    })

    suite.setVideoGenerationProvider(veoAdapter)
    const secondClip = await suite.generateShortClipViaAdapter({
      prompt: 'Close-up steam wand microfoam demonstration',
      durationSec: 8,
    })
    expect(secondClip).toEqual({
      providerCode: 'google-veo-2',
      externalJobId: 'veo-8s',
      outputUrl: 'https://cdn.example.com/renders/veo-clip.mp4',
    })
  })
})

describe('G2-05 / G3-03..05 / G4-04..05 漏斗流失诊断、内容支柱回写、跨平台缺口说明与多语周报', () => {
  it('diagnoseFunnelDropoff 精准检出高跳出率落地页与高表单放弃率节点并附带中文优化建议', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const findings = suite.diagnoseFunnelDropoff({
      pageBounceRatesBps: {
        '/products/solar-street-light': 8600,
        '/products/led-panel-6060': 2900,
      },
      formStarts: 80,
      formSubmits: 12,
    })

    const bounceFinding = findings.find((f) => f.kind === 'HIGH_BOUNCE_PAGE' && f.target === '/products/solar-street-light')
    const healthyPageFinding = findings.find((f) => f.target === '/products/led-panel-6060')
    const formFinding = findings.find((f) => f.kind === 'FORM_ABANDONMENT_SPIKE')

    expect(bounceFinding).toBeDefined()
    expect(bounceFinding?.suggestionZh.trim().length).toBeGreaterThan(0)
    expect(healthyPageFinding).toBeUndefined()
    expect(formFinding).toBeDefined()
    expect(formFinding?.suggestionZh.trim().length).toBeGreaterThan(0)
  })

  it('rebalanceNextWeekPillarsFromPerformance 按询盘贡献上调高转化支柱权重且总权重严格闭合为 10000 bps', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const baseWeightsBps = {
      PRODUCT_SHOWCASE: 2500,
      FACTORY_CRAFT: 2500,
      APPLICATION_CASE: 2500,
      FAQ_KNOWLEDGE: 2500,
    }

    const rebalanced = suite.rebalanceNextWeekPillarsFromPerformance({
      baseWeightsBps,
      inquiriesByPillar: {
        PRODUCT_SHOWCASE: 18,
        FACTORY_CRAFT: 2,
        APPLICATION_CASE: 10,
        FAQ_KNOWLEDGE: 0,
      },
    })

    const totalBps = Object.values(rebalanced).reduce((sum, w) => sum + w, 0)
    expect(totalBps).toBe(10_000)
    expect(rebalanced.PRODUCT_SHOWCASE).toBeGreaterThan(baseWeightsBps.PRODUCT_SHOWCASE)
    expect(rebalanced.PRODUCT_SHOWCASE).toBeGreaterThan(rebalanced.FACTORY_CRAFT ?? 0)
    expect(rebalanced.APPLICATION_CASE).toBeGreaterThan(rebalanced.FAQ_KNOWLEDGE ?? 0)
    for (const weight of Object.values(rebalanced)) {
      expect(weight).toBeGreaterThan(0)
    }
  })

  it('buildCrossPlatformSocialReport 输出跨平台投入产出对比并为外链归因受限平台标注诚实 apiMetricGapNote', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const report = suite.buildCrossPlatformSocialReport({
      stats: [
        { platform: 'linkedin', posts: 8, clicks: 240, inquiries: 9 },
        { platform: 'tiktok', posts: 6, clicks: 35, inquiries: 1 },
        { platform: 'x', posts: 10, clicks: 0, inquiries: 0 },
      ],
    })

    expect(report.rows).toHaveLength(3)
    const linkedinRow = report.rows.find((r) => r.platform === 'linkedin')
    const tiktokRow = report.rows.find((r) => r.platform === 'tiktok')
    const xRow = report.rows.find((r) => r.platform === 'x')

    expect(linkedinRow).toMatchObject({ platform: 'linkedin', posts: 8, clicks: 240, inquiries: 9 })
    expect(tiktokRow).toMatchObject({ platform: 'tiktok', posts: 6, clicks: 35, inquiries: 1 })
    expect(tiktokRow?.apiMetricGapNote && tiktokRow.apiMetricGapNote.trim().length > 0).toBe(true)
    expect(xRow).toMatchObject({ platform: 'x', posts: 10, clicks: 0, inquiries: 0 })
    expect(xRow?.apiMetricGapNote && xRow.apiMetricGapNote.trim().length > 0).toBe(true)
  })

  it('formatScheduledWeeklyDigestDelivery 按成员 preferredLocale（zh-CN / en）生成对应语言的周报标题与正文', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const zhMail = suite.formatScheduledWeeklyDigestDelivery({
      tenantId: 'tenant-digest-1',
      memberEmail: 'owner@lumina.example.com',
      preferredLocale: 'zh-CN',
      visits: 1420,
      inquiries: 23,
    })

    const enMail = suite.formatScheduledWeeklyDigestDelivery({
      tenantId: 'tenant-digest-1',
      memberEmail: 'sales-director@lumina.example.com',
      preferredLocale: 'en',
      visits: 1420,
      inquiries: 23,
    })

    expect(zhMail.to).toBe('owner@lumina.example.com')
    expect(zhMail.locale).toBe('zh-CN')
    expect(zhMail.subject).toMatch(/[\u4e00-\u9fff]/)
    expect(zhMail.bodyText).toContain('1420')
    expect(zhMail.bodyText).toContain('23')

    expect(enMail.to).toBe('sales-director@lumina.example.com')
    expect(enMail.locale).toBe('en')
    expect(enMail.subject).toMatch(/[A-Za-z]/)
    expect(enMail.subject).not.toBe(zhMail.subject)
    expect(enMail.bodyText).toContain('1420')
    expect(enMail.bodyText).toContain('23')
    expect(enMail.bodyText).not.toBe(zhMail.bodyText)
  })
})

describe('I1-01/02/04/05/07 运营台 360 全景、五队列吉隆坡时间、Feature Flag、模型开关与定向公告', () => {
  it('upsertTenantPanoramaSnapshot + searchTenantPanorama 强制固定吉隆坡时区并支持按租户 ID 与状态检索', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const activeView = suite.upsertTenantPanoramaSnapshot({
      tenantId: 'tenant-kl-alpha',
      status: 'ACTIVE',
      trustLevel: 'T2',
      walletAvailableMicros: 125_000_000,
      restrictedModelEligible: true,
      failedWorkflowCount: 0,
    })

    const suspendedView = suite.upsertTenantPanoramaSnapshot({
      tenantId: 'tenant-kl-beta',
      status: 'SUSPENDED',
      trustLevel: 'T0',
      walletAvailableMicros: 2_500_000,
      restrictedModelEligible: false,
      failedWorkflowCount: 4,
    })

    expect(activeView.displayTimeZone).toBe('Asia/Kuala_Lumpur')
    expect(suspendedView.displayTimeZone).toBe('Asia/Kuala_Lumpur')

    const byId = suite.searchTenantPanorama('kl-alpha')
    expect(byId).toHaveLength(1)
    expect(byId[0]?.tenantId).toBe('tenant-kl-alpha')

    const byStatus = suite.searchTenantPanorama('SUSPENDED')
    expect(byStatus).toHaveLength(1)
    expect(byStatus[0]?.tenantId).toBe('tenant-kl-beta')
  })

  it('enqueueOpsWorkItem + listOpsQueueInKlTime 覆盖全部 5 大队列并将 UTC 时间转换为吉隆坡（UTC+8）本地时间', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const allQueues: readonly OpsQueueName[] = ['KYB_REVIEW', 'PAYMENT_RISK', 'ABUSE_REPORTS', 'BILLING_DISPUTES', 'COMPLIANCE_DSR']

    for (const queue of allQueues) {
      suite.enqueueOpsWorkItem({
        queue,
        itemId: `item-${queue}`,
        tenantId: `tenant-${queue.toLowerCase()}`,
        summaryZh: `${queue} 待办复核事项`,
        createdAtIso: '2026-11-28T18:30:00.000Z', // UTC 18:30 -> 吉隆坡次日 2026-11-29 02:30 (UTC+8)
      })
    }

    for (const queue of allQueues) {
      const items = suite.listOpsQueueInKlTime(queue)
      expect(items).toHaveLength(1)
      expect(items[0]?.itemId).toBe(`item-${queue}`)
      expect(items[0]?.klLocalTime).toContain('2026-11-29')
      expect(items[0]?.klLocalTime).toContain('02:30')
    }
  })

  it('upsertFeatureFlag + isFeatureEnabled 支持全局开关、租户白名单、行业定向与确定性百分比灰度分流', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    suite.upsertFeatureFlag({ flagKey: 'flag-global-on', enabledGlobally: true })
    expect(suite.isFeatureEnabled({ flagKey: 'flag-global-on', tenantId: 'any-tenant' })).toBe(true)
    expect(suite.isFeatureEnabled({ flagKey: 'flag-unregistered', tenantId: 'any-tenant' })).toBe(false)

    suite.upsertFeatureFlag({
      flagKey: 'flag-targeted',
      allowedTenants: ['tenant-vip-1'],
      allowedIndustries: ['lighting'],
      rolloutPercentage: 0,
    })
    expect(suite.isFeatureEnabled({ flagKey: 'flag-targeted', tenantId: 'tenant-vip-1', industryCode: 'small_appliances' })).toBe(true)
    expect(suite.isFeatureEnabled({ flagKey: 'flag-targeted', tenantId: 'tenant-normal', industryCode: 'lighting' })).toBe(true)
    expect(suite.isFeatureEnabled({ flagKey: 'flag-targeted', tenantId: 'tenant-normal', industryCode: 'small_appliances' })).toBe(false)

    suite.upsertFeatureFlag({ flagKey: 'flag-rollout-50', rolloutPercentage: 50 })
    let enabledCount = 0
    for (let i = 1; i <= 60; i += 1) {
      const tenantId = `tenant-gray-${i}`
      const firstEval = suite.isFeatureEnabled({ flagKey: 'flag-rollout-50', tenantId })
      const secondEval = suite.isFeatureEnabled({ flagKey: 'flag-rollout-50', tenantId })
      expect(secondEval).toBe(firstEval)
      if (firstEval) enabledCount += 1
    }
    expect(enabledCount).toBeGreaterThan(10)
    expect(enabledCount).toBeLessThan(50)
  })

  it('setOpsModelEndpointControl 与 setOpsTenantRestrictedEligibility 动态控制模型端点预算开关与受限供应商资格', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    expect(suite.getOpsModelEndpointControl('anthropic/claude-sonnet-4-5')).toBeNull()
    expect(suite.isOpsTenantEligibleForProvider('tenant-my-01', 'anthropic')).toBe(false)

    suite.setOpsModelEndpointControl({
      endpointKey: 'anthropic/claude-sonnet-4-5',
      enabled: true,
      dailyCapMicrosUsd: 500_000_000,
    })
    expect(suite.getOpsModelEndpointControl('anthropic/claude-sonnet-4-5')).toEqual({
      enabled: true,
      dailyCapMicrosUsd: 500_000_000,
    })

    suite.setOpsModelEndpointControl({
      endpointKey: 'anthropic/claude-sonnet-4-5',
      enabled: false,
      dailyCapMicrosUsd: 100_000_000,
    })
    expect(suite.getOpsModelEndpointControl('anthropic/claude-sonnet-4-5')?.enabled).toBe(false)

    suite.setOpsTenantRestrictedEligibility({
      tenantId: 'tenant-my-01',
      provider: 'anthropic',
      eligible: true,
    })
    expect(suite.isOpsTenantEligibleForProvider('tenant-my-01', 'anthropic')).toBe(true)
    expect(suite.isOpsTenantEligibleForProvider('tenant-my-01', 'openai')).toBe(false)
  })

  it('publishMerchantAnnouncement + listAnnouncementsForTenant 同时支持全员广播与按行业定向公告', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    suite.publishMerchantAnnouncement({
      id: 'ann-all-1',
      titleZh: '系统将于周日凌晨进行例行维护升级',
    })
    suite.publishMerchantAnnouncement({
      id: 'ann-lighting-only',
      titleZh: '欧盟能效标签新规灯饰行业包已更新',
      targetIndustries: ['lighting'],
    })

    const lightingList = suite.listAnnouncementsForTenant('lighting')
    expect(lightingList.map((a) => a.id)).toEqual(['ann-all-1', 'ann-lighting-only'])

    const applianceList = suite.listAnnouncementsForTenant('small_appliances')
    expect(applianceList.map((a) => a.id)).toEqual(['ann-all-1'])
  })
})

describe('I2-04 / I2-08 侵权投诉单页下线、商户反通知（Counter-Notice）闭环与官方执法协查登记', () => {
  it('侵权投诉下线 -> 商户提交反通知 -> 裁决恢复或永久移除全状态机闭环', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const copyrightCase = suite.fileIpInfringementTakedown({
      tenantId: 'tenant-ip-1',
      targetPageRoute: '/products/designer-pendant-lamp',
      claimKind: 'COPYRIGHT',
      claimantName: 'Nordic Studio ApS',
    })
    expect(copyrightCase.status).toBe('PAGE_TAKEN_DOWN')
    expect(copyrightCase.claimKind).toBe('COPYRIGHT')

    const countered = suite.submitMerchantCounterNotice({
      caseId: copyrightCase.caseId,
      statement: 'We hold original industrial design patent ZL202530019283.X and self-shot studio RAW files.',
    })
    expect(countered.status).toBe('COUNTER_NOTICE_FILED')

    const restored = suite.resolveIpTakedownCase({
      caseId: copyrightCase.caseId,
      decision: 'RESTORE_PAGE',
    })
    expect(restored.status).toBe('RESTORED')

    const trademarkCase = suite.fileIpInfringementTakedown({
      tenantId: 'tenant-ip-2',
      targetPageRoute: '/products/fake-branded-blender',
      claimKind: 'TRADEMARK',
      claimantName: 'Global Brand Counsel LLP',
    })
    expect(trademarkCase.status).toBe('PAGE_TAKEN_DOWN')

    const removed = suite.resolveIpTakedownCase({
      caseId: trademarkCase.caseId,
      decision: 'PERMANENT_REMOVE',
    })
    expect(removed.status).toBe('PERMANENTLY_REMOVED')
  })

  it('registerLawEnforcementRequest 登记执法/监管机构正式协查函并返回留档记录编号与时间戳', () => {
    const audit = createImmutableAuditLedger({
      now: () => new Date('2026-11-28T09:15:00.000Z'),
    })
    const suite = createMediaStudioAndOpsPanoramaSuite({
      audit,
      now: () => new Date('2026-11-28T09:15:00.000Z'),
    })

    const record = suite.registerLawEnforcementRequest({
      authorityName: 'Royal Malaysia Police Commercial Crime Investigation Department',
      legalDocumentRef: 'PDRM-CCID-2026-08812',
      targetTenantId: 'tenant-suspect-09',
    })

    expect(record.recordId.trim().length).toBeGreaterThan(0)
    expect(Number.isNaN(Date.parse(record.loggedAtIso))).toBe(false)
  })
})

describe('I5-02 / I5-03 / I5-05 / I6-10 / J5-13 数据地图、子处理方 30 天预告、三国泄露倒计时、security.txt 与开源复查', () => {
  it('upsertDataMapEntry 维护结构化数据地图；proposeSubprocessorAddition 生效日距公告日不足 30 天抛 AppError 拦截', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    suite.upsertDataMapEntry({
      dataCategory: 'BUYER_INQUIRY_CONTACT',
      purpose: 'B2B RFQ routing and merchant quotation',
      legalBasis: 'LEGITIMATE_INTEREST_AND_CONTRACT',
      storageRegion: 'ap-southeast-1',
      retentionMonths: 36,
    })
    suite.upsertDataMapEntry({
      dataCategory: 'MERCHANT_KYB_DOCS',
      purpose: 'Corporate verification and anti-fraud compliance',
      legalBasis: 'LEGAL_OBLIGATION',
      storageRegion: 'ap-southeast-1',
      retentionMonths: 84,
    })

    const mapEntries = suite.listDataMapEntries()
    expect(mapEntries).toHaveLength(2)
    expect(mapEntries).toContainEqual({
      dataCategory: 'BUYER_INQUIRY_CONTACT',
      purpose: 'B2B RFQ routing and merchant quotation',
      storageRegion: 'ap-southeast-1',
      retentionMonths: 36,
    })

    // 仅提前 20 天（不足 30 天）必须抛 AppError 拦截
    expect(() =>
      suite.proposeSubprocessorAddition({
        vendorName: 'FastMail Relay Inc.',
        serviceRole: 'Transactional Email Delivery',
        dataRegion: 'Singapore',
        announcedAtIso: '2026-11-01T00:00:00.000Z',
        effectiveAtIso: '2026-11-21T00:00:00.000Z',
      }),
    ).toThrow(AppError)
    expect(suite.listSubprocessors()).toHaveLength(0)

    // 提前满 30 天允许登记
    suite.proposeSubprocessorAddition({
      vendorName: 'Postmark EU/SG Relay',
      serviceRole: 'Transactional Email Delivery',
      dataRegion: 'Singapore',
      announcedAtIso: '2026-11-01T00:00:00.000Z',
      effectiveAtIso: '2026-12-01T00:00:00.000Z',
    })
    expect(suite.listSubprocessors()).toEqual([
      {
        vendorName: 'Postmark EU/SG Relay',
        serviceRole: 'Transactional Email Delivery',
        dataRegion: 'Singapore',
      },
    ])
  })

  it('openDataBreachCountdown 精确按 MY(72h) / SG(3自然日=72h) / VN(72h) 计算法定截止时刻并标记超期法域', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const discoveredAtIso = '2026-11-20T06:00:00.000Z'
    const expectedDeadlineIso = '2026-11-23T06:00:00.000Z'

    const withinWindow = suite.openDataBreachCountdown({
      discoveredAtIso,
      currentNowIso: '2026-11-22T18:00:00.000Z', // 60 小时，尚未超期
      affectedJurisdictions: ['MY', 'SG', 'VN'],
    })

    expect(withinWindow.incidentId.trim().length).toBeGreaterThan(0)
    expect(withinWindow.deadlinesByJurisdiction.MY).toEqual({
      authorityDeadlineIso: expectedDeadlineIso,
      hoursAllowed: 72,
    })
    expect(withinWindow.deadlinesByJurisdiction.SG).toEqual({
      authorityDeadlineIso: expectedDeadlineIso,
      hoursAllowed: 72,
    })
    expect(withinWindow.deadlinesByJurisdiction.VN).toEqual({
      authorityDeadlineIso: expectedDeadlineIso,
      hoursAllowed: 72,
    })
    expect(withinWindow.overdueJurisdictions).toEqual([])

    const overdueTimer = suite.openDataBreachCountdown({
      discoveredAtIso,
      currentNowIso: '2026-11-23T07:00:00.000Z', // 73 小时，已超过 72h 法定时限
      affectedJurisdictions: ['MY', 'SG', 'VN'],
    })
    expect(overdueTimer.overdueJurisdictions).toEqual(['MY', 'SG', 'VN'])
  })

  it('renderWellKnownSecurityTxt 输出 RFC 9116 标准文本；recordQuarterlyOssReview 拦截许可证恶化与未修高危 CVE', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()

    const securityTxt = suite.renderWellKnownSecurityTxt({
      securityEmail: 'security@trade-platform.example.com',
      canonicalUrl: 'https://trade-platform.example.com/.well-known/security.txt',
      expiresIso: '2027-11-28T00:00:00.000Z',
    })

    expect(securityTxt).toContain('Contact: mailto:security@trade-platform.example.com')
    expect(securityTxt).toContain('Expires: 2027-11-28T00:00:00.000Z')
    expect(securityTxt).toContain('Canonical: https://trade-platform.example.com/.well-known/security.txt')

    const cleanOss = suite.recordQuarterlyOssReview({
      componentName: 'umami',
      quarter: '2026-Q4',
      currentLicense: 'MIT',
      licenseChangedToRestricted: false,
      unpatchedCriticalCveCount: 0,
    })
    expect(cleanOss).toEqual({
      approvedToKeep: true,
      actionRequired: null,
    })

    const licenseChanged = suite.recordQuarterlyOssReview({
      componentName: 'legacy-scheduler',
      quarter: '2026-Q4',
      currentLicense: 'SSPL-1.0',
      licenseChangedToRestricted: true,
      unpatchedCriticalCveCount: 0,
    })
    expect(licenseChanged.approvedToKeep).toBe(false)
    expect(licenseChanged.actionRequired && licenseChanged.actionRequired.trim().length > 0).toBe(true)

    const criticalCve = suite.recordQuarterlyOssReview({
      componentName: 'image-codec-lib',
      quarter: '2026-Q4',
      currentLicense: 'Apache-2.0',
      licenseChangedToRestricted: false,
      unpatchedCriticalCveCount: 2,
    })
    expect(criticalCve.approvedToKeep).toBe(false)
    expect(criticalCve.actionRequired && criticalCve.actionRequired.trim().length > 0).toBe(true)
  })
})
