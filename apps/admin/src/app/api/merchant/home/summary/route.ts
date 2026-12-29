// ADM-HOME-SUMMARY-API：商户首页经营概览汇总接口 GET /api/merchant/home/summary。
// 严格遵循会话认证（fail-closed 401）、租户隔离（仅使用 session.tenantId/userId）、
// 与未接入字段严格返回 null（禁止伪造 0）；响应结构 100% 对齐 dashboard-summary/home-summary-model.ts。
import { isAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { listOwnDueDealFollowUpsInDb } from '@platform/db-repositories/own-deal-followup-due'
import { listSiteReleasesForRollbackFromDb } from '@platform/db-repositories/site-domain-rollback'
import { readConversionSummary } from '@/app/api/analytics/conversion-summary/conversion-coverage'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listMerchantFactsSnapshot } from '@/server/merchant-catalog-ledger'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'
import { countPendingSocialPosts } from '@/server/pending-social-posts'
import { countRecentSentQuotes } from '@/server/recent-sent-quotes'
import { countRecentVisitors } from '@/server/recent-visitors'

export const dynamic = 'force-dynamic'

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

interface SafeMetricError {
  readonly status: 'error'
  readonly referenceCode: string
}

function isForbiddenError(error: unknown): boolean {
  if (isAppError(error) && error.code === 'forbidden') return true
  if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return true
  const pgCode = (error as { code?: unknown } | null)?.code
  return pgCode === '42501'
}

function isQaFailedRelease(release: { readonly status?: string | null; readonly qaStatus?: string | null }): boolean {
  const status = typeof release.status === 'string' ? release.status.toUpperCase() : ''
  const qaStatus = typeof release.qaStatus === 'string' ? release.qaStatus.toUpperCase() : ''
  return status === 'QA_FAILED' || qaStatus === 'FAIL' || qaStatus === 'FAILED'
}

async function safeRead<T>(fn: () => Promise<T>, refCode: string, errors: Record<string, SafeMetricError>, errorKeys: readonly string[]): Promise<T | null> {
  try {
    return await fn()
  } catch (error) {
    // 成员无某模块权限时按未接入降级为 null，不向外泄漏错误细节
    if (isForbiddenError(error)) return null
    for (const key of errorKeys) {
      errors[key] = { status: 'error', referenceCode: refCode }
    }
    return null
  }
}

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const db: Db = await getDb()
    const now = new Date()
    const utcToday = now.toISOString().slice(0, 10)
    const windowStartMs = now.getTime() - SEVEN_DAYS_MS
    const errors: Record<string, SafeMetricError> = {}

    const [inquiriesResult, factsResult, releasesResult, conversionResult, dueDealsResult, postsToConfirm, quotesSent, visitors] = await Promise.all([
      safeRead(() => listMerchantInboxInquiries(db, session), 'ERR-INQ', errors, ['unrepliedInquiries', 'inquiriesTotal']),
      safeRead(() => listMerchantFactsSnapshot(db, session), 'ERR-FCT', errors, ['factsToConfirm']),
      safeRead(() => listSiteReleasesForRollbackFromDb(db, { tenantId: session.tenantId, userId: session.userId }), 'ERR-QAF', errors, ['qaFailures']),
      // Analytics unavailability is reported as unknown, never a fabricated ratio.
      // B3 (owner-approved 2026-12-28): identical algorithm/default as
      // GET /api/analytics/conversion-summary; coverage disclosed below.
      readConversionSummary(db, session, 7, 'observed').catch(() => null),
      safeRead(() => listOwnDueDealFollowUpsInDb(db, session.tenantId, session.userId, utcToday), 'ERR-EXP', errors, ['expiring']),
      // No access or a failed read is unknown, never 0.
      countPendingSocialPosts(db, session).catch(() => null),
      countRecentSentQuotes(db, session).catch(() => null),
      countRecentVisitors(db, session).catch(() => null),
    ])

    let unrepliedInquiries: number | null = null
    let inquiriesTotal: number | null = null
    if (inquiriesResult !== null) {
      const items = inquiriesResult.items
      // Counted in the database over every inquiry; the listed items are one page of them
      unrepliedInquiries = inquiriesResult.counts?.unreplied ?? inquiriesResult.statusCounts?.NEW ?? items.filter((item) => item.status === 'NEW').length
      inquiriesTotal =
        inquiriesResult.counts?.last7Days ??
        inquiriesResult.recent ??
        items.filter((item) => {
          const ms = Date.parse(item.receivedAtIso)
          return Number.isFinite(ms) && ms >= windowStartMs
        }).length
    }

    const factsToConfirm = factsResult !== null ? factsResult.counts.pending : null
    const qaFailures = releasesResult !== null ? releasesResult.releases.filter(isQaFailedRelease).length : null
    const expiring = dueDealsResult !== null ? dueDealsResult.length : null

    const hasErrors = Object.keys(errors).length > 0
    return jsonOk({
      todos: {
        unrepliedInquiries,
        factsToConfirm,
        postsToConfirm,
        qaFailures,
        expiring,
      },
      stats: {
        inquiriesTotal,
        conversionRate: conversionResult?.rate ?? null,
        quotesSent,
        uniqueVisitors: visitors,
      },
      ...(conversionResult
        ? {
            conversionCoverage: {
              coverage: conversionResult.coverage,
              windowDays: conversionResult.windowDays,
              pairedDaysCount: conversionResult.pairedDaysCount,
              seriesStatus: conversionResult.seriesStatus,
            },
          }
        : {}),
      ...(hasErrors ? { errors } : {}),
      updatedAt: now.toISOString(),
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
