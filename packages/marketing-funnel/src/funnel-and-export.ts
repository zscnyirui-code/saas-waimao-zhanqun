// I7-04 注册获客漏斗状态机（联动 G1 无 Cookie 统计）+ A2 / I5 租户可移植数据包导出守卫。

import { createHash } from 'node:crypto'
import { AppError, assertCan, can, type TenantContext } from '@platform/core'
import type {
  AcquisitionTouchInput,
  PlatformMarketingFunnelDeps,
  PortableTenantExportBundle,
  RegistrationFunnelReport,
  RegistrationFunnelStageCounts,
} from './types.ts'

const OFFICIAL_FUNNEL_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'

interface MutableSourceCounters {
  visits: number
  signups: number
  onboardingCompleted: number
  firstTopups: number
}

interface TenantFunnelProgress {
  readonly sourceKey: string
  signedUp: boolean
  onboardingDone: boolean
  firstTopupDone: boolean
}

function computeRateBps(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0
  return Math.round((numerator * 10_000) / denominator)
}

function toStageCounts(counters: MutableSourceCounters): RegistrationFunnelStageCounts {
  return {
    visits: counters.visits,
    signups: counters.signups,
    onboardingCompleted: counters.onboardingCompleted,
    firstTopups: counters.firstTopups,
    visitToSignupRateBps: computeRateBps(counters.signups, counters.visits),
    signupToOnboardingRateBps: computeRateBps(counters.onboardingCompleted, counters.signups),
    onboardingToTopupRateBps: computeRateBps(counters.firstTopups, counters.onboardingCompleted),
  }
}

export function createFunnelAndExportHandlers(deps: PlatformMarketingFunnelDeps) {
  let visitSeq = 0
  const sessionSourceByKey = new Map<string, string>()
  const countersBySource = new Map<string, MutableSourceCounters>()
  const progressByTenant = new Map<string, TenantFunnelProgress>()

  const getOrCreateSource = (sourceKey: string): MutableSourceCounters => {
    const existing = countersBySource.get(sourceKey)
    if (existing) return existing
    const created: MutableSourceCounters = {
      visits: 0,
      signups: 0,
      onboardingCompleted: 0,
      firstTopups: 0,
    }
    countersBySource.set(sourceKey, created)
    return created
  }

  return {
    recordLandingVisit(input: AcquisitionTouchInput): { readonly visitId: string; readonly sourceKey: string } {
      const utmSource = input.utmSource?.trim()
      const referrerHost = input.referrerHost?.trim()
      const sourceKey =
        (utmSource && utmSource.length > 0 ? utmSource : undefined) ?? (referrerHost && referrerHost.length > 0 ? referrerHost : undefined) ?? 'direct'

      visitSeq += 1
      const visitId = `visit-${visitSeq}`

      const counters = getOrCreateSource(sourceKey)
      counters.visits += 1

      const sessionKey = input.visitorSessionKey.trim()
      if (sessionKey.length > 0 && !sessionSourceByKey.has(sessionKey)) {
        sessionSourceByKey.set(sessionKey, sourceKey)
      }

      if (deps.growthOps) {
        deps.growthOps.recordStorefrontVisit({
          tenantId: deps.platformSelfTenantId ?? 'platform-self',
          pathname: input.path,
          userAgent: OFFICIAL_FUNNEL_USER_AGENT,
          ...(referrerHost ? { referrerHost } : {}),
          ...(input.utmCampaign ? { utmCampaign: input.utmCampaign } : {}),
        })
      }

      return { visitId, sourceKey }
    },

    recordMerchantSignup(input: { readonly visitorSessionKey: string; readonly tenantId: string }): void {
      const tenantId = input.tenantId.trim()
      if (tenantId.length === 0) return

      const existing = progressByTenant.get(tenantId)
      if (existing?.signedUp) return

      const sessionKey = input.visitorSessionKey.trim()
      const attributedSource = existing?.sourceKey ?? sessionSourceByKey.get(sessionKey) ?? 'direct'
      const counters = getOrCreateSource(attributedSource)
      counters.signups += 1

      progressByTenant.set(tenantId, {
        sourceKey: attributedSource,
        signedUp: true,
        onboardingDone: existing?.onboardingDone ?? false,
        firstTopupDone: existing?.firstTopupDone ?? false,
      })
    },

    recordOnboardingFinished(input: { readonly tenantId: string }): void {
      const tenantId = input.tenantId.trim()
      if (tenantId.length === 0) return

      const existing = progressByTenant.get(tenantId)
      if (existing?.onboardingDone) return

      const sourceKey = existing?.sourceKey ?? 'direct'
      const counters = getOrCreateSource(sourceKey)
      counters.onboardingCompleted += 1

      progressByTenant.set(tenantId, {
        sourceKey,
        signedUp: existing?.signedUp ?? false,
        onboardingDone: true,
        firstTopupDone: existing?.firstTopupDone ?? false,
      })
    },

    recordFirstWalletTopup(input: { readonly tenantId: string; readonly amountMicros: number }): void {
      const tenantId = input.tenantId.trim()
      if (tenantId.length === 0) return
      if (!Number.isFinite(input.amountMicros) || input.amountMicros <= 0) return

      const existing = progressByTenant.get(tenantId)
      if (existing?.firstTopupDone) return

      const sourceKey = existing?.sourceKey ?? 'direct'
      const counters = getOrCreateSource(sourceKey)
      counters.firstTopups += 1

      progressByTenant.set(tenantId, {
        sourceKey,
        signedUp: existing?.signedUp ?? false,
        onboardingDone: existing?.onboardingDone ?? false,
        firstTopupDone: true,
      })
    },

    getRegistrationFunnelReport(): RegistrationFunnelReport {
      const totals: MutableSourceCounters = {
        visits: 0,
        signups: 0,
        onboardingCompleted: 0,
        firstTopups: 0,
      }
      const bySource: Record<string, RegistrationFunnelStageCounts> = {}

      for (const [sourceKey, counters] of countersBySource.entries()) {
        totals.visits += counters.visits
        totals.signups += counters.signups
        totals.onboardingCompleted += counters.onboardingCompleted
        totals.firstTopups += counters.firstTopups
        bySource[sourceKey] = toStageCounts(counters)
      }

      return {
        overall: toStageCounts(totals),
        bySource,
      }
    },

    exportPortableTenantBundle(
      ctx: TenantContext,
      input: {
        readonly stepUpVerified: boolean
        readonly records: Readonly<Record<string, unknown>>
      },
    ): PortableTenantExportBundle {
      assertCan(ctx, 'tenant.delete_export', 'write')
      if (ctx.role !== 'OWNER' || !can(ctx, 'tenant.delete_export', 'write')) {
        throw new AppError('forbidden', 'only workspace OWNER can export full portable tenant bundle')
      }

      if (input.stepUpVerified !== true) {
        throw new AppError('precondition_failed', 'step-up verification required')
      }

      const exportedAtIso = (deps.now ? deps.now() : new Date()).toISOString()
      const payloadJson = JSON.stringify({
        schemaVersion: 1,
        tenantId: ctx.tenantId,
        exportedAtIso,
        exportedByUserId: ctx.userId,
        records: input.records,
      })
      const sha256Checksum = createHash('sha256').update(payloadJson, 'utf8').digest('hex')

      void deps.audit.record({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        action: 'tenant.export_portable_bundle',
        targetType: 'TENANT',
        targetId: ctx.tenantId,
        ip: ctx.ip,
        metadata: {
          exportedAtIso,
          sha256Checksum,
          recordKeys: Object.keys(input.records),
        },
      })

      return {
        tenantId: ctx.tenantId,
        exportedAtIso,
        exportedByUserId: ctx.userId,
        redactedForViewer: false,
        payloadJson,
        sha256Checksum,
      }
    },
  }
}
