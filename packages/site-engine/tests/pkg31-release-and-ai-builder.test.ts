// PKG-31 独立验收测试（J2-03）：C6-07/09/11 发布预热、冒烟失败自愈回滚、最近10版保留与草稿差异摘要 + C2-01..10 AI 建站全链路规划器。

import { createAdapterSuite } from '@platform/adapters'
import { AppError, type AuditEntry, type FactRecord, factRef } from '@platform/core'
import { CORE_BLOCKS, createRegistry, isValidRoute, type PageData, type SitePageInput } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { createReleaseLifecycleAndAiBuilder, createSiteEngine, type IndustryPresetInput, type SiteEngineDeps } from '../src/index.ts'

const TEST_SIGNING_SECRET = 'pkg31-site-engine-signing-secret'
const PLATFORM_ROOT_DOMAIN = 'sites.neutral-host.test'
const ADMIN_CONTROL_DOMAIN = 'admin.control-plane.test'
const REGISTRY = createRegistry(CORE_BLOCKS)
const TODAY = '2026-11-28'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const TENANT_IDS = {
  alpha: uuid(0x01),
  beta: uuid(0x02),
  gamma: uuid(0x03),
} as const

const FACT_IDS = {
  confirmedFlux: uuid(0x201),
  confirmedIpRating: uuid(0x202),
  confirmedMoq: uuid(0x203),
  confirmedIso: uuid(0x204),
  draftSecretPrice: uuid(0x205),
  expiredCeCert: uuid(0x206),
  missingFact: uuid(0x299),
} as const

const ASSET_IDS = {
  merchantFactoryWide: uuid(0x301),
  merchantUnpublishable: uuid(0x302),
  aiGeneratedHero: uuid(0x303),
  stockBanner: uuid(0x304),
} as const

function createPkg31Harness() {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
  const auditEntries: AuditEntry[] = []
  let clockMs = Date.parse('2026-11-28T08:00:00.000Z')

  const engineDeps: SiteEngineDeps = {
    edgeKv: suite.edgeKv,
    storage: suite.storage,
    customDomain: suite.customDomain,
    blockRegistry: REGISTRY,
    platformSiteRootDomain: PLATFORM_ROOT_DOMAIN,
    adminControlPlaneDomain: ADMIN_CONTROL_DOMAIN,
    signingSecret: TEST_SIGNING_SECRET,
  }
  const siteEngine = createSiteEngine(engineDeps)

  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: suite.edgeKv,
    storage: suite.storage,
    blockRegistry: REGISTRY,
    audit: {
      async record(entry) {
        auditEntries.push(entry)
      },
    },
    now: () => {
      clockMs += 1_000
      return new Date(clockMs)
    },
  })

  return { siteEngine, suite, manager, auditEntries }
}

function makeReleaseFiles(marker: string, opts?: { omitHome?: boolean }): Record<string, { readonly content: string; readonly contentType: string }> {
  const files: Record<string, { readonly content: string; readonly contentType: string }> = {
    'contact/index.html': {
      content: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Contact ${marker}</title></head><body><h1>Contact ${marker}</h1></body></html>`,
      contentType: 'text/html; charset=utf-8',
    },
    'privacy/index.html': {
      content: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Privacy ${marker}</title></head><body><p>Privacy ${marker}</p></body></html>`,
      contentType: 'text/html; charset=utf-8',
    },
    '404.html': {
      content: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404</title></head><body><h1>Not Found</h1></body></html>',
      contentType: 'text/html; charset=utf-8',
    },
    'robots.txt': {
      content: 'User-agent: *\nAllow: /',
      contentType: 'text/plain; charset=utf-8',
    },
  }
  if (!opts?.omitHome) {
    files['index.html'] = {
      content: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${marker}</title></head><body><main>${marker}</main></body></html>`,
      contentType: 'text/html; charset=utf-8',
    }
  }
  return files
}

function makeSampleFacts(): Map<string, FactRecord> {
  return new Map<string, FactRecord>([
    [
      FACT_IDS.confirmedFlux,
      {
        id: FACT_IDS.confirmedFlux,
        subjectType: 'PRODUCT',
        subjectId: uuid(0x401),
        attributeKey: 'luminous_flux',
        value: { t: 'number', n: 22000, unit: 'lm' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: '2028-12-31',
      },
    ],
    [
      FACT_IDS.confirmedIpRating,
      {
        id: FACT_IDS.confirmedIpRating,
        subjectType: 'PRODUCT',
        subjectId: uuid(0x401),
        attributeKey: 'ip_rating',
        value: { t: 'text', text: 'IP66' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      },
    ],
    [
      FACT_IDS.confirmedMoq,
      {
        id: FACT_IDS.confirmedMoq,
        subjectType: 'FACTORY',
        subjectId: null,
        attributeKey: 'moq_pieces',
        value: { t: 'number', n: 50, unit: 'pcs' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      },
    ],
    [
      FACT_IDS.confirmedIso,
      {
        id: FACT_IDS.confirmedIso,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'iso_9001',
        value: { t: 'text', text: 'ISO 9001:2015' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2028-06-30',
      },
    ],
    [
      FACT_IDS.draftSecretPrice,
      {
        id: FACT_IDS.draftSecretPrice,
        subjectType: 'PRODUCT',
        subjectId: uuid(0x401),
        attributeKey: 'internal_floor_price',
        value: { t: 'text', text: 'UNCONFIRMED-FLOOR-USD-19' },
        status: 'DRAFT',
        riskLevel: 'HIGH',
        validUntil: null,
      },
    ],
    [
      FACT_IDS.expiredCeCert,
      {
        id: FACT_IDS.expiredCeCert,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'ce_lvd_cert',
        value: { t: 'text', text: 'CE-EXPIRED-2025' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: TODAY, // B2-10：到期日当天即视为不可用
      },
    ],
  ])
}

function makeCorpusPages(paragraphs: readonly string[]): SitePageInput[] {
  return paragraphs.map((text, idx) => ({
    id: uuid(0x600 + idx),
    type: idx === 0 ? 'HOME' : 'CUSTOM',
    route: idx === 0 ? '/' : `/section-${idx}`,
    document: {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: `Page ${idx + 1}` } },
          content: [
            {
              type: 'RichText',
              props: {
                id: `rt-${idx}`,
                _v: 1,
                content: { blocks: [{ type: 'p', children: [{ text }] }] },
                width: 'normal',
              },
            },
          ],
        },
      },
    },
  }))
}

describe('PKG-31 SiteEngine: C6-07/09/11 Release Lifecycle & C2-01..10 AI Site Builder', () => {
  it('C6-07 / C6-09: publishes V1 and V2 with edge prewarm and passing smoke probes, serving V2 live', async () => {
    const { siteEngine, manager } = createPkg31Harness()
    const hostname = siteEngine.allocatePlatformSubdomain(TENANT_IDS.alpha, 'lumina-alpha')

    const v1 = await manager.publishWithPrewarmAndAutoRollback({
      tenantId: TENANT_IDS.alpha,
      releaseId: 'rel-v1',
      specVersion: 1,
      hostname,
      trustLevel: 'T2',
      files: makeReleaseFiles('Release-V1-Live'),
    })
    expect(v1.outcome).toBe('PUBLISHED_LIVE')
    expect(v1.activeReleaseId).toBe('rel-v1')
    expect(v1.prewarmedPaths.length).toBeGreaterThan(0)
    expect(v1.prewarmedPaths).toContain('/')
    expect(v1.smokeResult.passed).toBe(true)
    expect(v1.alertEmitted).toBe(false)

    const v2 = await manager.publishWithPrewarmAndAutoRollback({
      tenantId: TENANT_IDS.alpha,
      releaseId: 'rel-v2',
      specVersion: 2,
      hostname,
      trustLevel: 'T2',
      files: makeReleaseFiles('Release-V2-Live'),
    })
    expect(v2.outcome).toBe('PUBLISHED_LIVE')
    expect(v2.activeReleaseId).toBe('rel-v2')
    expect(v2.smokeResult.passed).toBe(true)

    const edgeRes = await siteEngine.handleStorefrontRequest({
      method: 'GET',
      hostname,
      pathname: '/',
    })
    expect(edgeRes.status).toBe(200)
    expect(edgeRes.body).toContain('Release-V2-Live')
  })

  it('C6-09: automatically rolls back to V2 and emits alert when V3 is missing index.html during built-in smoke check', async () => {
    const { siteEngine, manager } = createPkg31Harness()
    const hostname = siteEngine.allocatePlatformSubdomain(TENANT_IDS.alpha, 'lumina-rollback-missing')

    await manager.publishWithPrewarmAndAutoRollback({
      tenantId: TENANT_IDS.alpha,
      releaseId: 'rel-v1',
      specVersion: 1,
      hostname,
      trustLevel: 'T2',
      files: makeReleaseFiles('Stable-V1'),
    })
    await manager.publishWithPrewarmAndAutoRollback({
      tenantId: TENANT_IDS.alpha,
      releaseId: 'rel-v2',
      specVersion: 2,
      hostname,
      trustLevel: 'T2',
      files: makeReleaseFiles('Stable-V2-Protected'),
    })

    const brokenMissingHome = await manager.publishWithPrewarmAndAutoRollback({
      tenantId: TENANT_IDS.alpha,
      releaseId: 'rel-v3-missing-home',
      specVersion: 3,
      hostname,
      trustLevel: 'T2',
      files: makeReleaseFiles('Broken-V3', { omitHome: true }),
    })
    expect(brokenMissingHome.outcome).toBe('AUTO_ROLLED_BACK')
    expect(brokenMissingHome.activeReleaseId).toBe('rel-v2')
    expect(brokenMissingHome.smokeResult.passed).toBe(false)
    expect(brokenMissingHome.alertEmitted).toBe(true)

    const liveRes = await siteEngine.handleStorefrontRequest({
      method: 'GET',
      hostname,
      pathname: '/',
    })
    expect(liveRes.status).toBe(200)
    expect(liveRes.body).toContain('Stable-V2-Protected')
  })

  it('C6-09: automatically rolls back to V2 and records audit alert when customSmokeInspector fails on V3', async () => {
    const { siteEngine, manager, auditEntries } = createPkg31Harness()
    const hostname = siteEngine.allocatePlatformSubdomain(TENANT_IDS.alpha, 'lumina-rollback-custom')

    await manager.publishWithPrewarmAndAutoRollback({
      tenantId: TENANT_IDS.alpha,
      releaseId: 'rel-v2',
      specVersion: 2,
      hostname,
      trustLevel: 'T2',
      files: makeReleaseFiles('Stable-V2-Protected'),
    })

    const brokenCustomProbe = await manager.publishWithPrewarmAndAutoRollback({
      tenantId: TENANT_IDS.alpha,
      releaseId: 'rel-v3-custom-fail',
      specVersion: 3,
      hostname,
      trustLevel: 'T2',
      files: makeReleaseFiles('Broken-V3-Custom'),
      customSmokeInspector: async () => ({
        passed: false,
        checkedPaths: ['/'],
        failedReason: '500 broken',
      }),
    })
    expect(brokenCustomProbe.outcome).toBe('AUTO_ROLLED_BACK')
    expect(brokenCustomProbe.activeReleaseId).toBe('rel-v2')
    expect(brokenCustomProbe.smokeResult.failedReason).toBe('500 broken')
    expect(brokenCustomProbe.alertEmitted).toBe(true)
    expect(auditEntries.length).toBeGreaterThan(0)

    const liveRes = await siteEngine.handleStorefrontRequest({
      method: 'GET',
      hostname,
      pathname: '/',
    })
    expect(liveRes.status).toBe(200)
    expect(liveRes.body).toContain('Stable-V2-Protected')
    expect(liveRes.body).not.toContain('Broken-V3-Custom')
  })

  it('C6-09: retains strictly at most the 10 most recent successful releases after 13 publishes and supports one-click historical rollback', async () => {
    const { siteEngine, manager } = createPkg31Harness()
    const hostname = siteEngine.allocatePlatformSubdomain(TENANT_IDS.alpha, 'lumina-retention')

    for (let v = 1; v <= 13; v++) {
      const relId = `rel-${String(v).padStart(2, '0')}`
      const res = await manager.publishWithPrewarmAndAutoRollback({
        tenantId: TENANT_IDS.alpha,
        releaseId: relId,
        specVersion: v,
        hostname,
        trustLevel: 'T2',
        files: makeReleaseFiles(`Version-Content-${relId}`),
      })
      expect(res.outcome).toBe('PUBLISHED_LIVE')
      expect(res.retainedReleaseIds.length).toBeLessThanOrEqual(10)
    }

    const retained = manager.listRetainedReleases(TENANT_IDS.alpha)
    expect(retained).toHaveLength(10)
    const retainedIds = retained.map((r) => r.releaseId)
    expect(retainedIds).not.toContain('rel-01')
    expect(retainedIds).not.toContain('rel-02')
    expect(retainedIds).not.toContain('rel-03')
    expect(retainedIds).toContain('rel-04')
    expect(retainedIds).toContain('rel-13')

    // 一键切回保留期内的任一历史版本（例如 rel-06）
    const rolled = await manager.rollbackToHistoricalRelease({
      tenantId: TENANT_IDS.alpha,
      targetReleaseId: 'rel-06',
      trustLevel: 'T2',
    })
    expect(rolled.activeReleaseId).toBe('rel-06')

    const liveAfterRollback = await siteEngine.handleStorefrontRequest({
      method: 'GET',
      hostname,
      pathname: '/',
    })
    expect(liveAfterRollback.status).toBe(200)
    expect(liveAfterRollback.body).toContain('Version-Content-rel-06')

    // 已被淘汰的早期版本（rel-01）不可回滚
    await expect(
      manager.rollbackToHistoricalRelease({
        tenantId: TENANT_IDS.alpha,
        targetReleaseId: 'rel-01',
        trustLevel: 'T2',
      }),
    ).rejects.toBeInstanceOf(AppError)
  })

  it('C6-11: computes accurate draft vs live diff summary with added, modified, and removed routes', async () => {
    const { siteEngine, manager } = createPkg31Harness()
    const hostname = siteEngine.allocatePlatformSubdomain(TENANT_IDS.alpha, 'lumina-diff')

    await manager.publishWithPrewarmAndAutoRollback({
      tenantId: TENANT_IDS.alpha,
      releaseId: 'rel-live-10',
      specVersion: 10,
      hostname,
      trustLevel: 'T2',
      files: makeReleaseFiles('Live-V10'),
    })

    const diffWithChanges = manager.computeDraftVsLiveDiff({
      tenantId: TENANT_IDS.alpha,
      draftSpecVersion: 11,
      livePages: [
        { route: '/', contentFingerprint: 'fp-home-v1' },
        { route: '/contact', contentFingerprint: 'fp-contact-v1' },
        { route: '/legacy-brochure', contentFingerprint: 'fp-legacy-v1' },
      ],
      draftPages: [
        { route: '/', contentFingerprint: 'fp-home-v1' },
        { route: '/contact', contentFingerprint: 'fp-contact-v2-edited' },
        { route: '/oem', contentFingerprint: 'fp-oem-new' },
      ],
    })

    expect(diffWithChanges.hasUnpublishedChanges).toBe(true)
    expect(diffWithChanges.liveReleaseId).toBe('rel-live-10')
    expect(diffWithChanges.liveSpecVersion).toBe(10)
    expect(diffWithChanges.draftSpecVersion).toBe(11)
    expect(diffWithChanges.addedRoutes).toEqual(['/oem'])
    expect(diffWithChanges.modifiedRoutes).toEqual(['/contact'])
    expect(diffWithChanges.removedRoutes).toEqual(['/legacy-brochure'])

    const cleanDiff = manager.computeDraftVsLiveDiff({
      tenantId: TENANT_IDS.alpha,
      draftSpecVersion: 10,
      livePages: [
        { route: '/', contentFingerprint: 'fp-home-v1' },
        { route: '/contact', contentFingerprint: 'fp-contact-v1' },
      ],
      draftPages: [
        { route: '/', contentFingerprint: 'fp-home-v1' },
        { route: '/contact', contentFingerprint: 'fp-contact-v1' },
      ],
    })
    expect(cleanDiff.hasUnpublishedChanges).toBe(false)
    expect(cleanDiff.addedRoutes).toEqual([])
    expect(cleanDiff.modifiedRoutes).toEqual([])
    expect(cleanDiff.removedRoutes).toEqual([])
  })

  it('C2-01 / C2-02 / C2-04: plans full manufacturer navigation tree with valid SiteSpec routes', () => {
    const { manager } = createPkg31Harness()

    const mfgNav = manager.planSiteNavigationTree({
      companyType: 'MANUFACTURER',
      productCount: 36,
      hasOemCapability: true,
      hasEngineeringDownloads: true,
    })

    const mfgTypes = mfgNav.map((n) => n.pageType)
    for (const expectedType of ['HOME', 'CATEGORY', 'PRODUCT', 'FACTORY', 'OEM', 'DOWNLOADS', 'FAQ', 'CONTACT', 'PRIVACY', 'TERMS', 'NOT_FOUND'] as const) {
      expect(mfgTypes).toContain(expectedType)
    }
    for (const node of mfgNav) {
      if (node.pageType !== 'NOT_FOUND') {
        expect(isValidRoute(node.route, node.pageType)).toBe(true)
      }
      expect(node.labelEn.length).toBeGreaterThan(0)
      expect(node.labelZh.length).toBeGreaterThan(0)
    }
  })

  it('C2-01 / C2-04: adjusts navigation tree for pure trading company without own factory, OEM, or downloads', () => {
    const { manager } = createPkg31Harness()

    const traderNav = manager.planSiteNavigationTree({
      companyType: 'TRADING_COMPANY',
      productCount: 6,
      hasOemCapability: false,
      hasEngineeringDownloads: false,
    })
    const traderTypes = traderNav.map((n) => n.pageType)
    expect(traderTypes).not.toContain('FACTORY')
    expect(traderTypes).not.toContain('OEM')
    expect(traderTypes).not.toContain('DOWNLOADS')
    for (const requiredType of ['HOME', 'CONTACT', 'PRIVACY', 'TERMS', 'NOT_FOUND'] as const) {
      expect(traderTypes).toContain(requiredType)
    }
  })

  it('C2-03 / C2-05: selects valid registered blocks for industry page presets', () => {
    const { manager } = createPkg31Harness()
    const facts = Array.from(makeSampleFacts().values()).filter((f) => f.status === 'CONFIRMED')
    const lightingPack: IndustryPresetInput = {
      code: 'lighting',
      pagePresets: {
        HOME: ['Hero', 'FeatureStrip', 'ProductGrid', 'FactoryStats', 'CertificateWall', 'InquiryForm'],
      },
    }

    const homeBlocks = manager.selectIndustryPageBlocks({
      pack: lightingPack,
      pageType: 'HOME',
      confirmedFacts: facts,
    })

    expect(homeBlocks.length).toBeGreaterThanOrEqual(4)
    const ids = new Set<string>()
    for (const block of homeBlocks) {
      expect(REGISTRY.get(block.type)).toBeDefined()
      expect(block.props.id.length).toBeGreaterThan(0)
      ids.add(block.props.id)
    }
    expect(ids.size).toBe(homeBlocks.length)
  })

  it('C2-06: prunes blocks referencing missing, DRAFT, or expired $fact entries while preserving blocks with valid CONFIRMED facts', () => {
    const { manager } = createPkg31Harness()
    const facts = makeSampleFacts()

    const pageData: PageData = {
      root: { props: { title: 'Industrial High Bay Product Detail' } },
      content: [
        {
          type: 'Hero',
          props: {
            id: 'blk-hero-keep',
            _v: 1,
            headline: '200W UFO High Bay Luminaire',
            media: { kind: 'none' },
            align: 'start',
          },
        },
        {
          type: 'FactoryStats',
          props: {
            id: 'blk-confirmed-keep',
            _v: 1,
            title: 'Confirmed Output & MOQ',
            items: [
              { label: 'Luminous Flux', value: factRef(FACT_IDS.confirmedFlux), icon: 'lightbulb' },
              { label: 'Minimum Order', value: factRef(FACT_IDS.confirmedMoq), icon: 'package' },
            ],
          },
        },
        {
          type: 'SpecTable',
          props: {
            id: 'blk-draft-hide',
            _v: 1,
            title: 'Unconfirmed Internal Pricing',
            source: {
              kind: 'rows',
              rows: [{ label: 'Floor Price', value: factRef(FACT_IDS.draftSecretPrice) }],
            },
            striped: true,
          },
        },
        {
          type: 'CertificateWall',
          props: {
            id: 'blk-expired-hide',
            _v: 1,
            title: 'Expired Certificate',
            source: {
              kind: 'selected',
              certificates: [factRef(FACT_IDS.expiredCeCert)],
            },
            showNumber: true,
          },
        },
        {
          type: 'RichText',
          props: {
            id: 'blk-missing-hide',
            _v: 1,
            content: {
              blocks: [{ type: 'p', children: [{ text: 'Lead time: ' }, factRef(FACT_IDS.missingFact)] }],
            },
            width: 'normal',
          },
        },
      ],
    }

    const { prunedPageData, hiddenBlockIds } = manager.pruneBlocksMissingConfirmedFacts({
      pageData,
      confirmedFacts: facts,
      today: TODAY,
    })

    expect(hiddenBlockIds).toEqual(['blk-draft-hide', 'blk-expired-hide', 'blk-missing-hide'])
    expect(prunedPageData.content.map((b) => b.props.id)).toEqual(['blk-hero-keep', 'blk-confirmed-keep'])
    expect(JSON.stringify(prunedPageData)).not.toContain(FACT_IDS.draftSecretPrice)
    expect(JSON.stringify(prunedPageData)).not.toContain(FACT_IDS.expiredCeCert)
    expect(JSON.stringify(prunedPageData)).not.toContain(FACT_IDS.missingFact)
  })

  it('C2-07: never assigns AI-origin or unpublishable assets to slots requiring real merchant photos and sets placeholderNeeded', () => {
    const { manager } = createPkg31Harness()

    // 场景 1：没有可发布的实拍图（仅 AI 图、图库图和未过审实拍图）
    const withoutRealPhoto = manager.assignMerchantAssetsToSlots({
      slots: [
        { slotId: 'factory-workshop', requiresRealMerchantPhoto: true, preferredAspectRatio: 16 / 9 },
        { slotId: 'hero-decorative', requiresRealMerchantPhoto: false, preferredAspectRatio: 16 / 9 },
      ],
      availableAssets: [
        { assetId: ASSET_IDS.aiGeneratedHero, origin: 'AI', width: 1600, height: 900, publishable: true },
        { assetId: ASSET_IDS.merchantUnpublishable, origin: 'MERCHANT', width: 1600, height: 900, publishable: false },
      ],
    })

    expect(withoutRealPhoto['factory-workshop']).toEqual({
      assetId: null,
      placeholderNeeded: true,
    })
    expect(withoutRealPhoto['hero-decorative']).toEqual({
      assetId: ASSET_IDS.aiGeneratedHero,
      placeholderNeeded: false,
    })

    // 场景 2：提供已过审真实工厂实拍图时，优先精准分配给实拍槽位
    const withRealPhoto = manager.assignMerchantAssetsToSlots({
      slots: [{ slotId: 'factory-workshop', requiresRealMerchantPhoto: true, preferredAspectRatio: 16 / 9 }],
      availableAssets: [
        { assetId: ASSET_IDS.aiGeneratedHero, origin: 'AI', width: 1600, height: 900, publishable: true },
        { assetId: ASSET_IDS.merchantFactoryWide, origin: 'MERCHANT', width: 1920, height: 1080, publishable: true },
      ],
    })

    expect(withRealPhoto['factory-workshop']).toEqual({
      assetId: ASSET_IDS.merchantFactoryWide,
      placeholderNeeded: false,
    })
  })

  it('C2-08: drafts FAQ items and technical selection guide citing strictly CONFIRMED facts', () => {
    const { manager } = createPkg31Harness()
    const allFacts = Array.from(makeSampleFacts().values())
    const confirmedIds = new Set(allFacts.filter((f) => f.status === 'CONFIRMED').map((f) => f.id))

    const pack: IndustryPresetInput = {
      code: 'lighting',
      faqSeeds: [
        {
          questionEn: 'What ingress protection rating do your luminaires support?',
          questionZh: '灯具支持什么防护等级？',
          answerGuideEn: 'State confirmed IP rating from laboratory reports.',
        },
        {
          questionEn: 'What is your minimum order quantity for trial orders?',
          questionZh: '试单最小起订量是多少？',
        },
      ],
    }

    const drafted = manager.draftFaqAndSelectionGuide({
      pack,
      locale: 'en',
      confirmedFacts: allFacts,
      historicalBuyerQuestions: ['Do you hold ISO 9001 quality certification?'],
    })

    expect(drafted.faqItems.length).toBeGreaterThanOrEqual(2)
    for (const item of drafted.faqItems) {
      expect(item.question.length).toBeGreaterThan(0)
      expect(item.answer.length).toBeGreaterThan(0)
      expect(item.answer).not.toContain('UNCONFIRMED-FLOOR-USD-19')
      for (const citedId of item.sourceFactIds) {
        expect(confirmedIds.has(citedId)).toBe(true)
      }
    }

    expect(drafted.technicalArticleTitle.length).toBeGreaterThan(0)
    expect(drafted.technicalArticleSections.length).toBeGreaterThan(0)
    expect(JSON.stringify(drafted.technicalArticleSections)).not.toContain('UNCONFIRMED-FLOOR-USD-19')
  })

  it('C2-09: regenerates ONLY the specified targetBlockId while preserving sibling merchant-edited blocks and order 100% intact', () => {
    const { manager } = createPkg31Harness()
    const confirmedFacts = Array.from(makeSampleFacts().values()).filter((f) => f.status === 'CONFIRMED')

    const customHeroBlock: PageData['content'][number] = {
      type: 'Hero',
      props: {
        id: 'merchant-handcrafted-hero',
        _v: 1,
        eyebrow: 'BESPOKE MERCHANT COPY',
        headline: 'Hand-Tuned Headline That Must Never Be Overwritten',
        subheadline: 'Custom optical tolerances manually written by founder.',
        media: { kind: 'none' },
        align: 'center',
      },
    }
    const targetMiddleBlock: PageData['content'][number] = {
      type: 'RichText',
      props: {
        id: 'ai-target-block',
        _v: 1,
        content: { blocks: [{ type: 'p', children: [{ text: 'Old generic placeholder paragraph.' }] }] },
        width: 'normal',
      },
    }
    const customInquiryBlock: PageData['content'][number] = {
      type: 'InquiryForm',
      props: {
        id: 'merchant-custom-inquiry',
        _v: 1,
        title: 'Custom VIP Engineering Desk',
        extraFields: ['company', 'phone', 'quantity'],
        submitLabel: 'Request IES Photometry',
        successMessage: 'VIP ticket created.',
        consentText: 'Custom GDPR notice maintained by legal counsel.',
      },
    }

    const originalPage: PageData = {
      root: { props: { title: 'Custom OEM Lighting Page', description: 'Merchant curated description.' } },
      content: [structuredClone(customHeroBlock), structuredClone(targetMiddleBlock), structuredClone(customInquiryBlock)],
    }

    const updatedPage = manager.regenerateSingleBlockOnly({
      pageData: originalPage,
      targetBlockId: 'ai-target-block',
      confirmedFacts,
      instruction: 'Emphasize IP66 waterproof testing and 22000 lm industrial luminous flux.',
    })

    expect(updatedPage.content.map((b) => b.props.id)).toEqual(['merchant-handcrafted-hero', 'ai-target-block', 'merchant-custom-inquiry'])
    expect(updatedPage.root).toEqual(originalPage.root)
    expect(updatedPage.content[0]).toEqual(customHeroBlock)
    expect(updatedPage.content[2]).toEqual(customInquiryBlock)
    expect(updatedPage.content[1]).not.toEqual(targetMiddleBlock)
    // 确保输入原对象未被原地篡改
    expect(originalPage.content[1]).toEqual(targetMiddleBlock)
  })

  it('C2-10: detects high cross-tenant corpus cosine similarity for cloned sites and passes differentiated export sites', () => {
    const { manager } = createPkg31Harness()

    const tenantALightingCorpus = makeCorpusPages([
      'Shenzhen precision die-cast aluminum high bay LED luminaire manufacturer with automated SMT lines and integrating spheres.',
      'IP66 waterproof industrial warehouse lighting fixtures engineered for cold storage logistics hubs and heavy manufacturing plants.',
    ])
    const reportA = manager.registerTenantSiteCorpusAndCheckSimilarity({
      tenantId: TENANT_IDS.alpha,
      pages: tenantALightingCorpus,
      threshold: 0.75,
    })
    expect(reportA.passesUniquenessGate).toBe(true)

    // 租户 B 使用高度雷同的整站克隆文案 -> 拦截
    const tenantBClonedCorpus = makeCorpusPages([
      'Shenzhen precision die-cast aluminum high bay LED luminaire manufacturer with automated SMT lines and integrating spheres!',
      'IP66 waterproof industrial warehouse lighting fixtures engineered for cold storage logistics hubs and manufacturing plants.',
    ])
    const reportB = manager.registerTenantSiteCorpusAndCheckSimilarity({
      tenantId: TENANT_IDS.beta,
      pages: tenantBClonedCorpus,
      threshold: 0.75,
    })
    expect(reportB.maxCosineSimilarity).toBeGreaterThanOrEqual(0.75)
    expect(reportB.mostSimilarTenantId).toBe(TENANT_IDS.alpha)
    expect(reportB.passesUniquenessGate).toBe(false)

    // 租户 C 使用差异化商业厨房小家电真实外贸文案 -> 顺利通过
    const tenantCApplianceCorpus = makeCorpusPages([
      'Commercial stainless steel espresso machine and rotary pump coffee brewer exporter with NSF food-contact brass boilers.',
      'Countertop induction wok ranges and programmable convection ovens built for hotel catering kitchens and bakery chains.',
    ])
    const reportC = manager.registerTenantSiteCorpusAndCheckSimilarity({
      tenantId: TENANT_IDS.gamma,
      pages: tenantCApplianceCorpus,
      threshold: 0.75,
    })
    expect(reportC.maxCosineSimilarity).toBeLessThan(0.75)
    expect(reportC.passesUniquenessGate).toBe(true)
  })
})
