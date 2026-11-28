// @platform/marketing-funnel 统一导出入口：I7 平台官网自举 + I7-04 注册获客漏斗 + A2/I5 可移植数据包导出。

import { createStaticSiteRenderer } from '@platform/renderer'
import { createFunnelAndExportHandlers } from './funnel-and-export.ts'
import { buildOfficialPlatformSiteSpecImpl, compileAndVerifyOfficialSiteImpl } from './official-site.ts'
import type { PlatformMarketingFunnelDeps, PlatformMarketingFunnelService } from './types.ts'

export * from './types.ts'

export function createPlatformMarketingFunnelService(deps: PlatformMarketingFunnelDeps): PlatformMarketingFunnelService {
  const renderer = createStaticSiteRenderer()
  const defaultThemeId = renderer.builtinThemes[0]?.id ?? 'lighting-studio'
  const funnelAndExport = createFunnelAndExportHandlers(deps)

  const getTodayDate = (): string => {
    const current = deps.now ? deps.now() : new Date()
    return current.toISOString().slice(0, 10)
  }

  return {
    buildOfficialPlatformSiteSpec() {
      return buildOfficialPlatformSiteSpecImpl(defaultThemeId)
    },

    compileAndVerifyOfficialSite() {
      const site = buildOfficialPlatformSiteSpecImpl(defaultThemeId)
      return compileAndVerifyOfficialSiteImpl({
        tenantId: deps.platformSelfTenantId ?? 'platform-self',
        today: getTodayDate(),
        site,
      })
    },

    recordLandingVisit: funnelAndExport.recordLandingVisit,
    recordMerchantSignup: funnelAndExport.recordMerchantSignup,
    recordOnboardingFinished: funnelAndExport.recordOnboardingFinished,
    recordFirstWalletTopup: funnelAndExport.recordFirstWalletTopup,
    getRegistrationFunnelReport: funnelAndExport.getRegistrationFunnelReport,
    exportPortableTenantBundle: funnelAndExport.exportPortableTenantBundle,
  }
}
