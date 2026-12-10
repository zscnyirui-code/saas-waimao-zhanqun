// @platform/growth-ops 统一入口：F1/F2/F4 社媒运营 + G1..G4 隐私统计与归因周报 + I1/I2/I3/I5/I6 哈希链审计、风控冻结、合规与 SLO。

import { createImmutableAuditLedger } from './audit-ledger.ts'
import { createOpsAndSloState } from './ops-and-slo.ts'
import { createSocialAndAnalyticsState } from './social-and-analytics.ts'
import type { GrowthOpsService } from './types.ts'

export { createImmutableAuditLedger } from './audit-ledger.ts'
export * from './calendar-analytics-pro.ts'
export * from './i6-security-observability.ts'
export * from './media-studio-and-ops-panorama.ts'
export * from './types.ts'

/** 创建增长运营与治理服务实例（内置独立 I3 哈希链审计账本） */
export function createGrowthOpsService(opts?: { now?: () => Date }): GrowthOpsService {
  const auditLedger = createImmutableAuditLedger(opts)
  const socialAndAnalytics = createSocialAndAnalyticsState(opts?.now)
  const opsAndSlo = createOpsAndSloState({ auditLedger, socialAndAnalytics })

  return {
    auditLedger,

    // F1 / F2 / F4
    connectSocialAccount: socialAndAnalytics.connectSocialAccount,
    disconnectSocialAccount: socialAndAnalytics.disconnectSocialAccount,
    generateWeeklyContentPlan: socialAndAnalytics.generateWeeklyContentPlan,
    validateMediaComposition: socialAndAnalytics.validateMediaComposition,

    // G1..G4
    recordStorefrontVisit: socialAndAnalytics.recordStorefrontVisit,
    recordAttributedInquiry: socialAndAnalytics.recordAttributedInquiry,
    buildWeeklyDigest: socialAndAnalytics.buildWeeklyDigest,

    // I1 / I2 / I5 / I6
    executeStaffCrossTenantAction: opsAndSlo.executeStaffCrossTenantAction,
    emergencyFreezeTenant: opsAndSlo.emergencyFreezeTenant,
    isTenantEmergencyFrozen: opsAndSlo.isTenantEmergencyFrozen,
    openComplianceTicket: opsAndSlo.openComplianceTicket,
    completeComplianceTicket: opsAndSlo.completeComplianceTicket,
    recordSyntheticProbe: opsAndSlo.recordSyntheticProbe,
    evaluateTenantSlo: opsAndSlo.evaluateTenantSlo,
  }
}
