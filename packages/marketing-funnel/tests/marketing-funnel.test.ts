import { createHash } from 'node:crypto'
import type { AuditEntry, AuditSink, Permission, Role, TenantContext } from '@platform/core'
import { AppError } from '@platform/core'
import { createGrowthOpsService } from '@platform/growth-ops'
import { createStaticSiteRenderer } from '@platform/renderer'
import { type PageDocument, REQUIRED_PAGE_TYPES, validateSite } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { createPlatformMarketingFunnelService, OFFICIAL_PLATFORM_ROUTES, type PlatformMarketingFunnelDeps } from '../src/index.ts'

function createTestAuditSink(): AuditSink & { readonly entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
}

function makeTenantContext(overrides?: Partial<TenantContext>): TenantContext {
  return {
    tenantId: 'tenant-export-001',
    userId: 'user-owner-001',
    membershipId: 'mem-owner-001',
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'zh-CN',
    timeZone: 'Asia/Shanghai',
    requestId: 'req-001',
    ip: '203.0.113.20',
    country: 'SG',
    ...overrides,
  }
}

function createHarness(opts?: { withGrowthOps?: boolean; selfTenantId?: string; fixedNowIso?: string }) {
  const audit = createTestAuditSink()
  const growthOps = opts?.withGrowthOps === false ? undefined : createGrowthOpsService()
  const nowDate = new Date(opts?.fixedNowIso ?? '2026-11-28T06:00:00.000Z')
  const deps: PlatformMarketingFunnelDeps = {
    audit,
    ...(growthOps ? { growthOps } : {}),
    ...(opts?.selfTenantId ? { platformSelfTenantId: opts.selfTenantId } : {}),
    now: () => nowDate,
  }
  const service = createPlatformMarketingFunnelService(deps)
  return { service, audit, growthOps, nowDate }
}

function expectedHtmlPath(route: string, locale: 'zh-CN' | 'en', defaultLocale: string): string {
  const clean = route.replace(/^\/+|\/+$/g, '')
  const base = clean.length === 0 ? 'index.html' : `${clean}/index.html`
  return locale === defaultLocale ? base : `${locale}/${base}`
}

function expectedNotFoundPath(locale: 'zh-CN' | 'en', defaultLocale: string): string {
  return locale === defaultLocale ? '404.html' : `${locale}/404.html`
}

function expectAppErrorCode(fn: () => unknown, allowedCodes: readonly AppError['code'][]): AppError {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(allowedCodes).toContain(appErr.code)
    return appErr
  }
  throw new Error(`expected AppError (${allowedCodes.join(' | ')}), but succeeded`)
}

describe('I7-01 平台官网完整页面矩阵与站点规范校验', () => {
  it('buildOfficialPlatformSiteSpec 完整包含 OFFICIAL_PLATFORM_ROUTES 全部获客路由与合规必需页面类型', () => {
    const { service } = createHarness()
    const spec = service.buildOfficialPlatformSiteSpec()

    const routes = new Set(spec.pages.map((p) => p.route))
    for (const requiredRoute of OFFICIAL_PLATFORM_ROUTES) {
      expect(routes.has(requiredRoute)).toBe(true)
    }

    const pageTypes = new Set(spec.pages.map((p) => p.type))
    for (const requiredType of REQUIRED_PAGE_TYPES) {
      expect(pageTypes.has(requiredType)).toBe(true)
    }
  })

  it('官网 SiteSpec 通过 @platform/sitespec 的 validateSite 校验且法律链接与转化入口有效', () => {
    const { service } = createHarness()
    const spec = service.buildOfficialPlatformSiteSpec()
    const renderer = createStaticSiteRenderer()

    const validation = validateSite({ settings: spec.settings, pages: spec.pages }, renderer.fullBlockRegistry, {
      themeIds: new Set(renderer.builtinThemes.map((t) => t.id)),
    })

    const errors = validation.issues.filter((i) => i.level === 'error')
    expect(errors).toEqual([])
    expect(validation.ok).toBe(true)
    expect(validation.inquiryEntries).toBeGreaterThanOrEqual(1)

    const pagesById = new Map(spec.pages.map((p) => [p.id, p]))
    const privacyPage = pagesById.get(spec.settings.footer.legal.privacyPageId)
    const termsPage = pagesById.get(spec.settings.footer.legal.termsPageId)
    expect(privacyPage?.type).toBe('PRIVACY')
    expect(termsPage?.type).toBe('TERMS')
  })

  it('官网页头导航与页脚链接覆盖核心获客页面且全部站内引用真实存在', () => {
    const { service } = createHarness()
    const spec = service.buildOfficialPlatformSiteSpec()
    const pageIds = new Set(spec.pages.map((p) => p.id))

    expect(spec.settings.header.nav.length).toBeGreaterThanOrEqual(4)
    expect(spec.settings.header.languageSwitcher).toBe(true)
    expect(spec.settings.footer.columns.length).toBeGreaterThanOrEqual(2)

    for (const item of spec.settings.header.nav) {
      if (item.link?.kind === 'page') {
        expect(pageIds.has(item.link.pageId)).toBe(true)
      }
      for (const child of item.children ?? []) {
        if (child.link.kind === 'page') {
          expect(pageIds.has(child.link.pageId)).toBe(true)
        }
      }
    }

    for (const col of spec.settings.footer.columns) {
      for (const linkEntry of col.links) {
        if (linkEntry.link.kind === 'page') {
          expect(pageIds.has(linkEntry.link.pageId)).toBe(true)
        }
      }
    }
  })
})

describe('I7-02 语言严格限定中英双语（决策 25）', () => {
  it('settings.locales 严格仅含 zh-CN 与 en，不得提前开启 vi 或其他 R2 语言', () => {
    const { service } = createHarness()
    const spec = service.buildOfficialPlatformSiteSpec()

    expect(spec.settings.locales).toHaveLength(2)
    expect(new Set(spec.settings.locales)).toEqual(new Set(['zh-CN', 'en']))
    expect(spec.settings.locales).not.toContain('vi')
    expect(['zh-CN', 'en']).toContain(spec.settings.defaultLocale)
  })

  it('所有页面的 zh-CN 与 en 版本均完整非空且包含独立双语标题与区块内容', () => {
    const { service } = createHarness()
    const spec = service.buildOfficialPlatformSiteSpec()

    for (const page of spec.pages) {
      const doc = page.document as PageDocument
      const zhData = doc.locales['zh-CN']
      const enData = doc.locales.en
      expect(zhData).toBeDefined()
      expect(enData).toBeDefined()
      if (!zhData || !enData) continue

      expect(zhData.root.props.title.trim().length).toBeGreaterThan(0)
      expect(enData.root.props.title.trim().length).toBeGreaterThan(0)
      expect(zhData.root.props.title.trim()).not.toBe(enData.root.props.title.trim())
      expect(zhData.content.length).toBeGreaterThan(0)
      expect(enData.content.length).toBeGreaterThan(0)
    }
  })

  it('站点级导航、页脚版权与 SEO 文案均完整提供 zh-CN 与 en 双语文本', () => {
    const { service } = createHarness()
    const spec = service.buildOfficialPlatformSiteSpec()
    const { header, footer, seo } = spec.settings

    for (const navItem of header.nav) {
      expect((navItem.label['zh-CN'] ?? '').trim().length).toBeGreaterThan(0)
      expect((navItem.label.en ?? '').trim().length).toBeGreaterThan(0)
    }

    if (header.inquiryButton.enabled) {
      expect((header.inquiryButton.label['zh-CN'] ?? '').trim().length).toBeGreaterThan(0)
      expect((header.inquiryButton.label.en ?? '').trim().length).toBeGreaterThan(0)
    }

    expect((footer.copyright['zh-CN'] ?? '').trim().length).toBeGreaterThan(0)
    expect((footer.copyright.en ?? '').trim().length).toBeGreaterThan(0)
    expect((seo.titleTemplate['zh-CN'] ?? '').trim().length).toBeGreaterThan(0)
    expect((seo.titleTemplate.en ?? '').trim().length).toBeGreaterThan(0)
    expect((seo.defaultDescription['zh-CN'] ?? '').trim().length).toBeGreaterThan(0)
    expect((seo.defaultDescription.en ?? '').trim().length).toBeGreaterThan(0)
  })
})

describe('I7-03 官网自用本平台渲染器与发布质检自举验证', () => {
  it('compileAndVerifyOfficialSite 产出中英双语全部路由 HTML、404、sitemap.xml、robots.txt 与双语搜索索引', () => {
    const { service } = createHarness()
    const spec = service.buildOfficialPlatformSiteSpec()
    const result = service.compileAndVerifyOfficialSite()
    const { files } = result.artifact

    for (const route of OFFICIAL_PLATFORM_ROUTES) {
      const enPath = expectedHtmlPath(route, 'en', spec.settings.defaultLocale)
      const zhPath = expectedHtmlPath(route, 'zh-CN', spec.settings.defaultLocale)
      expect(files[enPath]).toBeDefined()
      expect(files[zhPath]).toBeDefined()
      expect(files[enPath]?.contentType).toContain('text/html')
      expect(files[zhPath]?.contentType).toContain('text/html')
    }

    expect(files[expectedNotFoundPath('en', spec.settings.defaultLocale)]).toBeDefined()
    expect(files[expectedNotFoundPath('zh-CN', spec.settings.defaultLocale)]).toBeDefined()
    expect(files['sitemap.xml']?.contentType).toContain('application/xml')
    expect(files['robots.txt']?.contentType).toContain('text/plain')
    expect(files['search-index.en.json']).toBeDefined()
    expect(files['search-index.zh-CN.json']).toBeDefined()
    expect(files[result.artifact.hashedCssPath]).toBeDefined()
    expect(result.artifact.searchDocumentsCount).toBeGreaterThanOrEqual(OFFICIAL_PLATFORM_ROUTES.length * 2)
  })

  it('官网英文与中文版本均通过 CWV 性能预算审计且 qaPassed 为 true', () => {
    const { service } = createHarness()
    const result = service.compileAndVerifyOfficialSite()

    expect(result.performanceAuditEn.withinBudget).toBe(true)
    expect(result.performanceAuditEn.thirdPartyScriptCount).toBe(0)
    expect(result.performanceAuditEn.allImagesHaveDimensions).toBe(true)
    expect(result.performanceAuditEn.allOffscreenImagesLazy).toBe(true)
    expect(result.performanceAuditEn.compressedScriptBytes).toBeLessThanOrEqual(result.performanceAuditEn.maxAllowedScriptBytes)
    expect(result.performanceAuditEn.violations).toEqual([])

    expect(result.performanceAuditZh.withinBudget).toBe(true)
    expect(result.performanceAuditZh.thirdPartyScriptCount).toBe(0)
    expect(result.performanceAuditZh.allImagesHaveDimensions).toBe(true)
    expect(result.performanceAuditZh.allOffscreenImagesLazy).toBe(true)
    expect(result.performanceAuditZh.compressedScriptBytes).toBeLessThanOrEqual(result.performanceAuditZh.maxAllowedScriptBytes)
    expect(result.performanceAuditZh.violations).toEqual([])

    expect(result.qaPassed).toBe(true)
  })

  it('生成的 sitemap.xml、robots.txt 与双语 HTML 语义及无第三方外链脚本要求正确', () => {
    const { service } = createHarness()
    const spec = service.buildOfficialPlatformSiteSpec()
    const result = service.compileAndVerifyOfficialSite()
    const { files } = result.artifact

    const sitemap = files['sitemap.xml']?.content ?? ''
    const robots = files['robots.txt']?.content ?? ''
    expect(sitemap).toContain('<urlset')
    expect(sitemap).toContain('/features')
    expect(sitemap).toContain('/pricing')
    expect(sitemap).toContain('/signup')
    expect(sitemap).not.toContain('404')
    expect(robots).toContain('Allow: /')
    expect(robots).toContain('Sitemap:')

    const enHome = files[expectedHtmlPath('/', 'en', spec.settings.defaultLocale)]?.content ?? ''
    const zhHome = files[expectedHtmlPath('/', 'zh-CN', spec.settings.defaultLocale)]?.content ?? ''
    expect(enHome).toContain('<html lang="en"')
    expect(zhHome).toContain('<html lang="zh-CN"')
    expect(enHome).not.toMatch(/<script[^>]+src=["']https?:\/\//i)
    expect(zhHome).not.toMatch(/<script[^>]+src=["']https?:\/\//i)
  })
})

describe('I7-04 全链路注册获客漏斗与 G1 联动', () => {
  it('recordLandingVisit 按 utmSource -> referrerHost -> direct 优先级归因并产出有效 visitId', () => {
    const { service } = createHarness()

    const byUtm = service.recordLandingVisit({
      visitorSessionKey: 'sess-utm',
      path: '/',
      locale: 'zh-CN',
      utmSource: 'google_ads',
      utmMedium: 'cpc',
      utmCampaign: 'q4_launch',
      referrerHost: 'google.com',
    })
    expect(byUtm.visitId.trim().length).toBeGreaterThan(0)
    expect(byUtm.sourceKey).toBe('google_ads')

    const byRef = service.recordLandingVisit({
      visitorSessionKey: 'sess-ref',
      path: '/features',
      locale: 'en',
      referrerHost: 'linkedin.com',
    })
    expect(byRef.visitId.trim().length).toBeGreaterThan(0)
    expect(byRef.sourceKey).toBe('linkedin.com')

    const byDirect = service.recordLandingVisit({
      visitorSessionKey: 'sess-direct',
      path: '/pricing',
      locale: 'en',
    })
    expect(byDirect.visitId.trim().length).toBeGreaterThan(0)
    expect(byDirect.sourceKey).toBe('direct')
  })

  it('recordLandingVisit 同步联动 growthOps.recordStorefrontVisit 执行无 Cookie 统计', () => {
    const selfTenantId = 'platform-official-site'
    const { service, growthOps } = createHarness({ selfTenantId })
    expect(growthOps).toBeDefined()
    if (!growthOps) return

    service.recordLandingVisit({
      visitorSessionKey: 'sess-g1-a',
      path: '/cases-lighting',
      locale: 'zh-CN',
      utmSource: 'baidu',
      utmCampaign: 'lighting_pack',
      referrerHost: 'baidu.com',
    })
    service.recordLandingVisit({
      visitorSessionKey: 'sess-g1-b',
      path: '/signup',
      locale: 'en',
      referrerHost: 'github.com',
    })

    const digest = growthOps.buildWeeklyDigest(selfTenantId)
    expect(digest.tenantId).toBe(selfTenantId)
    expect(digest.totalVisits).toBe(2)
  })

  it('全链路漏斗精确统计 overall 与 bySource 各阶段人数及万分比转化率', () => {
    const { service } = createHarness()

    // 渠道 google：4 次访问 -> 2 次注册 -> 1 次完成向导 -> 1 次首充
    service.recordLandingVisit({ visitorSessionKey: 'g-1', path: '/', locale: 'en', utmSource: 'google' })
    service.recordLandingVisit({ visitorSessionKey: 'g-2', path: '/features', locale: 'en', utmSource: 'google' })
    service.recordLandingVisit({ visitorSessionKey: 'g-3', path: '/pricing', locale: 'zh-CN', utmSource: 'google' })
    service.recordLandingVisit({ visitorSessionKey: 'g-4', path: '/signup', locale: 'zh-CN', utmSource: 'google' })

    service.recordMerchantSignup({ visitorSessionKey: 'g-1', tenantId: 't-g-1' })
    service.recordMerchantSignup({ visitorSessionKey: 'g-2', tenantId: 't-g-2' })
    service.recordOnboardingFinished({ tenantId: 't-g-1' })
    service.recordFirstWalletTopup({ tenantId: 't-g-1', amountMicros: 50_000_000 })

    // 渠道 direct：2 次访问 -> 1 次注册 -> 1 次完成向导 -> 0 次首充
    service.recordLandingVisit({ visitorSessionKey: 'd-1', path: '/', locale: 'zh-CN' })
    service.recordLandingVisit({ visitorSessionKey: 'd-2', path: '/docs', locale: 'en' })
    service.recordMerchantSignup({ visitorSessionKey: 'd-1', tenantId: 't-d-1' })
    service.recordOnboardingFinished({ tenantId: 't-d-1' })

    const report = service.getRegistrationFunnelReport()

    expect(report.overall).toEqual({
      visits: 6,
      signups: 3,
      onboardingCompleted: 2,
      firstTopups: 1,
      visitToSignupRateBps: 5000,
      signupToOnboardingRateBps: 6667,
      onboardingToTopupRateBps: 5000,
    })

    expect(report.bySource.google).toEqual({
      visits: 4,
      signups: 2,
      onboardingCompleted: 1,
      firstTopups: 1,
      visitToSignupRateBps: 5000,
      signupToOnboardingRateBps: 5000,
      onboardingToTopupRateBps: 10000,
    })

    expect(report.bySource.direct).toEqual({
      visits: 2,
      signups: 1,
      onboardingCompleted: 1,
      firstTopups: 0,
      visitToSignupRateBps: 5000,
      signupToOnboardingRateBps: 10000,
      onboardingToTopupRateBps: 0,
    })
  })

  it('重复注册、重复完成向导与同一租户多次充值均幂等不虚增，空漏斗转化率为 0', () => {
    const { service } = createHarness()

    const emptyReport = service.getRegistrationFunnelReport()
    expect(emptyReport.overall).toEqual({
      visits: 0,
      signups: 0,
      onboardingCompleted: 0,
      firstTopups: 0,
      visitToSignupRateBps: 0,
      signupToOnboardingRateBps: 0,
      onboardingToTopupRateBps: 0,
    })
    expect(emptyReport.bySource).toEqual({})

    service.recordLandingVisit({ visitorSessionKey: 'dup-1', path: '/', locale: 'zh-CN', utmSource: 'partner' })
    service.recordMerchantSignup({ visitorSessionKey: 'dup-1', tenantId: 'tenant-dup' })
    service.recordMerchantSignup({ visitorSessionKey: 'dup-1', tenantId: 'tenant-dup' })
    service.recordOnboardingFinished({ tenantId: 'tenant-dup' })
    service.recordOnboardingFinished({ tenantId: 'tenant-dup' })
    service.recordFirstWalletTopup({ tenantId: 'tenant-dup', amountMicros: 10_000_000 })
    service.recordFirstWalletTopup({ tenantId: 'tenant-dup', amountMicros: 25_000_000 })
    service.recordFirstWalletTopup({ tenantId: 'tenant-dup', amountMicros: 50_000_000 })

    const report = service.getRegistrationFunnelReport()
    expect(report.overall.visits).toBe(1)
    expect(report.overall.signups).toBe(1)
    expect(report.overall.onboardingCompleted).toBe(1)
    expect(report.overall.firstTopups).toBe(1)
    expect(report.bySource.partner?.firstTopups).toBe(1)
  })
})

describe('A2 / I5 租户可移植数据包导出守卫', () => {
  it('无 tenant.delete_export 权限的角色调用 exportPortableTenantBundle 抛 forbidden', () => {
    const { service } = createHarness()
    const deniedRoles: readonly Role[] = ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER']

    for (const role of deniedRoles) {
      const ctx = makeTenantContext({
        role,
        userId: `user-${role.toLowerCase()}`,
        grants: role === 'ADMIN' ? (['tenant.delete_export'] as readonly Permission[]) : [],
      })
      expectAppErrorCode(() => service.exportPortableTenantBundle(ctx, { stepUpVerified: true, records: { products: [] } }), ['forbidden'])
    }
  })

  it('OWNER 未完成步进验证（stepUpVerified: false）时拒绝导出并抛出 AppError', () => {
    const { service, audit } = createHarness()
    const ownerCtx = makeTenantContext({ role: 'OWNER' })

    expectAppErrorCode(
      () => service.exportPortableTenantBundle(ownerCtx, { stepUpVerified: false, records: { sites: ['site-1'] } }),
      ['unauthenticated', 'precondition_failed', 'forbidden'],
    )
    expect(audit.entries).toHaveLength(0)
  })

  it('OWNER 步进验证通过后返回携带真实 SHA-256 摘要的可移植导出包并记录审计日志', async () => {
    const { service, audit } = createHarness({ fixedNowIso: '2026-11-28T08:30:00.000Z' })
    const ownerCtx = makeTenantContext({
      tenantId: 'tenant-portable-99',
      userId: 'owner-user-99',
      role: 'OWNER',
    })
    const records = {
      siteSettings: { defaultLocale: 'en', locales: ['en', 'zh-CN'] },
      products: [{ id: 'prod-1', sku: 'LED-100W' }],
    }

    const bundle = service.exportPortableTenantBundle(ownerCtx, {
      stepUpVerified: true,
      records,
    })

    expect(bundle.tenantId).toBe('tenant-portable-99')
    expect(bundle.exportedByUserId).toBe('owner-user-99')
    expect(bundle.exportedAtIso).toBe('2026-11-28T08:30:00.000Z')
    expect(bundle.redactedForViewer).toBe(false)

    const expectedSha256 = createHash('sha256').update(bundle.payloadJson, 'utf8').digest('hex')
    expect(bundle.sha256Checksum).toBe(expectedSha256)
    expect(bundle.sha256Checksum).toMatch(/^[0-9a-f]{64}$/)

    const parsedPayload = JSON.parse(bundle.payloadJson) as Record<string, unknown>
    expect(JSON.stringify(parsedPayload)).toContain('LED-100W')

    await Promise.resolve()
    expect(audit.entries.length).toBeGreaterThanOrEqual(1)
    const exportAudit = audit.entries[audit.entries.length - 1]
    expect(exportAudit?.tenantId).toBe('tenant-portable-99')
    expect(exportAudit?.actor).toEqual({ type: 'USER', id: 'owner-user-99' })
    expect(exportAudit?.action.length).toBeGreaterThan(0)
  })
})
