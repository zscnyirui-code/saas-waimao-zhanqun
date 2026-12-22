// 全平台八大定时巡检任务执行器（B2-10 证书到期、C8 孤儿CNAME清扫、E2 冷静期激活、E3 小时级对账、I6 合成探针、D2 超时与留存清理、A3 流失提醒、A5/I3 日终对账与摘要）。

import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { AppError } from '@platform/core'
import type { PlatformSchedulerDeps, ScheduledJobKey } from './types.ts'

const PLATFORM_SITE_ROOT_DOMAIN = 'sites.neutral-host.test'

export interface JobRunOptions {
  readonly hoursInactiveForOnboarding?: number
}

export async function executeScheduledJob(
  jobKey: ScheduledJobKey,
  deps: PlatformSchedulerDeps,
  now: () => Date,
  opts?: JobRunOptions,
): Promise<Readonly<Record<string, unknown>>> {
  const tenantIds = deps.getKnownTenantIds()
  const { runtime } = deps

  switch (jobKey) {
    case 'CERT_EXPIRY_SWEEP': {
      const today = now().toISOString().slice(0, 10)
      let expiredFactCount = 0
      let reminder30DaysCount = 0
      let reminder7DaysCount = 0
      let affectedPageCount = 0
      let cancelledSocialPostCount = 0
      let republishedTenantCount = 0

      for (const tenantId of tenantIds) {
        const res = await runtime.catalogFacts.runCertificateExpirySweep(tenantId, today)
        expiredFactCount += res.expiredFactIds.length
        reminder30DaysCount += res.reminder30DaysCertIds.length
        reminder7DaysCount += res.reminder7DaysCertIds.length
        affectedPageCount += res.affectedPageIdsToRepublish.length
        cancelledSocialPostCount += res.cancelledSocialPostIds.length
        if (res.expiredFactIds.length > 0 && res.affectedPageIdsToRepublish.length > 0 && deps.republishTenantSiteAfterCertExpiry) {
          const republished = await deps.republishTenantSiteAfterCertExpiry({
            tenantId,
            expiredFactIds: res.expiredFactIds,
            affectedPageIds: res.affectedPageIdsToRepublish,
          })
          if (republished) {
            republishedTenantCount += 1
          }
        }
      }

      return {
        checkedTenants: tenantIds.length,
        expiredFactCount,
        reminder30DaysCount,
        reminder7DaysCount,
        affectedPageCount,
        cancelledSocialPostCount,
        republishedTenantCount,
      }
    }

    case 'DANGLING_DOMAIN_SWEEP': {
      const activeTenantIds = new Set<string>()
      const published = new Set(deps.getLocalPublishedTenantIds?.())
      for (const tenantId of tenantIds) {
        // 仅无发布回执的旧联调名单允许没有租户记录；交叠时以下方实时状态为准。
        if (published.has(tenantId)) continue
        const tenant = runtime.tenancy.getTenant(tenantId)
        if (!tenant || tenant.status === 'ACTIVE') {
          activeTenantIds.add(tenantId)
        }
      }
      // 清退先于探针运行。发布回执仅是候选，不得靠旧回执保留已消失或停用的租户。
      for (const tenantId of published) {
        if (runtime.tenancy.getTenant(tenantId)?.status === 'ACTIVE') activeTenantIds.add(tenantId)
      }

      const externalHostnames = deps.getExternalPointedHostnames ? deps.getExternalPointedHostnames() : []
      const res = await runtime.siteEngine.sweepDanglingDomains(activeTenantIds, externalHostnames)

      return {
        activeTenantCount: activeTenantIds.size,
        unboundCount: res.unboundHostnames.length,
        unboundHostnames: res.unboundHostnames,
      }
    }

    case 'PAYOUT_COOLDOWN_ACTIVATION': {
      let activatedCount = 0
      for (const tenantId of tenantIds) {
        const activated = runtime.tradePayments.activateMaturedPayoutAccounts(tenantId)
        activatedCount += activated.length
      }

      return {
        checkedTenants: tenantIds.length,
        activatedCount,
      }
    }

    case 'PAYMENT_HOURLY_RECONCILE': {
      let repairedCount = 0
      for (const tenantId of tenantIds) {
        const res = await runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenantId)
        repairedCount += res.repairedCount
      }

      return {
        checkedTenants: tenantIds.length,
        repairedCount,
      }
    }

    case 'SYNTHETIC_STOREFRONT_PROBE': {
      let probedTenants = 0
      let unhealthyTenants = 0
      let hostLookupFailed = false
      const nowMs = now().getTime()
      const probeTenantIds = deps.getLocalPublishedTenantIds ? [...new Set([...tenantIds, ...deps.getLocalPublishedTenantIds()])] : tenantIds

      for (const tenantId of probeTenantIds) {
        const tenant = runtime.tenancy.getTenant(tenantId)
        if (tenant?.status !== 'ACTIVE') {
          continue
        }

        let candidateHost: string
        let pointer: Awaited<ReturnType<typeof runtime.adapters.edgeKv.resolveHost>>
        try {
          candidateHost = deps.getPublishedStorefrontHost?.(tenantId) ?? `${tenant.slug}.${PLATFORM_SITE_ROOT_DOMAIN}`
          pointer = await runtime.adapters.edgeKv.resolveHost(candidateHost)
        } catch {
          // 归属不明时不采样，巡检完其余租户再统一告警，避免写入适配器原始错误。
          hostLookupFailed = true
          continue
        }
        if (!pointer || pointer.tenantId !== tenantId) {
          continue
        }

        const pageStart = performance.now()
        let pageStatusCode: number
        try {
          const pageRes = await runtime.siteEngine.handleStorefrontRequest(
            {
              method: 'GET',
              hostname: candidateHost,
              pathname: '/',
            },
            nowMs,
          )
          pageStatusCode = pageRes.status
        } catch {
          // 没有 HTTP 响应时仍记录失败样本；采样器自身的异常交由任务级隔离。
          pageStatusCode = 0
        }
        const pageLatencyMs = Math.max(0, Math.round(performance.now() - pageStart))
        runtime.growthOps.recordSyntheticProbe({
          tenantId,
          target: 'HOMEPAGE',
          statusCode: pageStatusCode,
          latencyMs: pageLatencyMs,
        })

        const inquiryStart = performance.now()
        let inquiryStatusCode = 200
        try {
          const inqRes = await runtime.crmInquiries.submitInquiry({
            tenantId,
            idempotencyKey: `sched-probe-${tenantId}-${nowMs}-${randomUUID()}`,
            entryKind: 'CONTACT_FORM',
            buyerName: 'Platform Synthetic Probe',
            buyerEmail: 'probe@diagnostics.example.com',
            companyName: 'Synthetic Monitor',
            message: 'Scheduled synthetic probe verifying storefront inquiry intake pipeline.',
            turnstileVerified: true,
            hasValidMxRecord: true,
            sourceIpForRateLimit: '198.51.100.10',
            resolvedCountryCode: 'SG',
            syntheticProbe: true,
          })
          // 只采信本租户有编号的自测回执；采样始终使用巡检租户，不记录回执内容。
          const { id, tenantId: receiptTenantId, syntheticProbe, quarantinedAsSpam } = inqRes.inquiry
          if (receiptTenantId !== tenantId || typeof id !== 'string' || !id.trim() || syntheticProbe !== true || quarantinedAsSpam !== false) {
            inquiryStatusCode = 500
          }
        } catch {
          inquiryStatusCode = 500
        }
        const inquiryLatencyMs = Math.max(0, Math.round(performance.now() - inquiryStart))
        runtime.growthOps.recordSyntheticProbe({
          tenantId,
          target: 'INQUIRY_API',
          statusCode: inquiryStatusCode,
          latencyMs: inquiryLatencyMs,
        })

        probedTenants += 1
        const slo = runtime.growthOps.evaluateTenantSlo(tenantId)
        if (!slo.healthy) {
          unhealthyTenants += 1
        }
      }

      if (hostLookupFailed) {
        throw new AppError('internal', 'synthetic storefront probe host lookup failed')
      }

      return {
        checkedTenants: probeTenantIds.length,
        probedTenants,
        unhealthyTenants,
      }
    }

    case 'INQUIRY_SLA_AND_RETENTION': {
      let overdueCount = 0
      let deletedSpam = 0
      let deletedExpiredNormal = 0
      let externalRetentionPurgeRuns = 0

      for (const tenantId of tenantIds) {
        const purged = runtime.crmInquiries.purgeExpiredInquiries(tenantId)
        deletedSpam += purged.deletedSpam
        deletedExpiredNormal += purged.deletedExpiredNormal

        const overdue = runtime.crmInquiries.findOverdueUnrespondedInquiries(tenantId)
        overdueCount += overdue.length

        if (deps.purgeExternalTenantSystems) {
          await deps.purgeExternalTenantSystems(tenantId, randomUUID())
          externalRetentionPurgeRuns += 1
        }
      }

      return {
        checkedTenants: tenantIds.length,
        overdueCount,
        deletedSpam,
        deletedExpiredNormal,
        totalPurged: deletedSpam + deletedExpiredNormal,
        externalRetentionPurgeRuns,
      }
    }

    case 'ONBOARDING_CHURN_REMINDER': {
      const hoursInactive = opts?.hoursInactiveForOnboarding ?? 0
      let remindersSent = 0

      for (const tenantId of tenantIds) {
        const res = runtime.orchestration.evaluateOnboardingChurnReminders(tenantId, hoursInactive)
        if (res.shouldSendReminder) {
          remindersSent += 1
        }
      }

      return {
        checkedTenants: tenantIds.length,
        remindersSent,
      }
    }

    case 'DAILY_LEDGER_AND_AUDIT_DIGEST': {
      const walletReport = runtime.wallet.reconcileDaily()
      if (!walletReport.ok) {
        throw new AppError('internal', 'daily wallet reconciliation detected ledger mismatch')
      }

      const integrity = runtime.growthOps.auditLedger.verifyChainIntegrity()
      if (!integrity.intact) {
        throw new AppError('internal', `audit hash chain integrity broken at seq ${String(integrity.brokenAtSeq)}`)
      }

      const today = now().toISOString().slice(0, 10)
      const digest = runtime.growthOps.auditLedger.exportDailyDigest(today)

      return {
        date: digest.date,
        auditCount: digest.count,
        tipHash: digest.tipHash,
        chainIntact: integrity.intact,
        totalAuditRecords: integrity.totalRecords,
        walletOk: walletReport.ok,
        walletCheckedTenants: walletReport.checkedTenants,
      }
    }
  }
}
