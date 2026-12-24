import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { readPendingOpsKybReview } from '@/server/ops-kyb-processing-api'
import { containsRawUuid, parseExplicitKybViewState, parseKybQueueStatusFilter, scrubRawUuids, toShortKybRef } from '../kyb-review-model'
import { KybReviewWorkbench } from '../kyb-review-workbench'
import enCopy from '../messages.en.json'
import zhCopy from '../messages.zh-CN.json'
import { requireKybReviewOpsSession } from '../ops-route-session'
import { KybPendingReview } from './pending-review'

export const dynamic = 'force-dynamic'

function toRedactedCaseTitleLabel(rawCaseId: string): string {
  const decoded = decodeURIComponent(rawCaseId).trim()
  if (!decoded) return 'KYB-000000'
  return containsRawUuid(decoded) ? toShortKybRef(decoded, 'KYB') : scrubRawUuids(decoded, 'KYB')
}

export async function generateMetadata({ params }: { readonly params: Promise<{ caseId: string }> }): Promise<Metadata> {
  const [{ caseId }, locale] = await Promise.all([params, getLocale()])
  const copy = locale === 'en' ? enCopy : zhCopy
  const safeLabel = toRedactedCaseTitleLabel(caseId)
  return { title: `${copy.page.title} · ${safeLabel}` }
}

/** 平台运营台 /kyb/[caseId] 专页：承载企业验证例外队列筛选保持、案件脱敏摘要、乐观并发版本 409 冲突对比与高风险未筛查拦截 */
export default async function OpsKybCaseReviewPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ caseId: string }>
  readonly searchParams?: Promise<{
    state?: string | string[]
    queueStatus?: string | string[]
    keyword?: string | string[]
    screening?: string | string[]
  }>
}) {
  const { caseId } = await params
  const decodedCaseId = decodeURIComponent(caseId)
  const session = await requireKybReviewOpsSession(`/kyb/${decodedCaseId}`)

  const [locale, t, query] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ??
      Promise.resolve<{
        state?: string | string[]
        queueStatus?: string | string[]
        keyword?: string | string[]
        screening?: string | string[]
      }>({}),
  ])

  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitKybViewState(query.state)
  const queueStatus = parseKybQueueStatusFilter(query.queueStatus)
  const keywordRaw = Array.isArray(query.keyword) ? query.keyword[0] : query.keyword
  const screeningRaw = Array.isArray(query.screening) ? query.screening[0] : query.screening
  const screeningProviderConnected = screeningRaw !== 'disconnected'
  const safeCaseLabel = toRedactedCaseTitleLabel(caseId)
  const staffStatusLabel = `${session.email} · ${session.role}`
  const serverMode = hasConfiguredOpsDatabase() || process.env.APP_PROFILE !== 'local'

  // 读不到时页面其余部分照常显示；受限测试会话不看
  const pending =
    hasConfiguredOpsDatabase() && !session.qaTenantIds && decodedCaseId.trim().length > 0
      ? await getOpsDb()
          .then((db) => readPendingOpsKybReview(db, { staffId: session.staffId, caseId: decodedCaseId }))
          .catch(() => null)
      : null

  return (
    <OpsShell
      current="/kyb"
      locale={locale}
      title={`${copy.page.title} · ${safeCaseLabel}`}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {pending ? <KybPendingReview locale={locale} {...pending} /> : null}
      <KybReviewWorkbench
        locale={locale}
        activeCaseParam={decodedCaseId}
        currentStaffId={session.staffId}
        currentStaffRole={session.role}
        viewState={explicitState}
        autoFetchOnMount={serverMode && !explicitState}
        serverMode={serverMode}
        screeningProviderConnected={screeningProviderConnected}
        initialFilters={{
          queueStatus,
          keyword: keywordRaw?.trim() ?? '',
        }}
      />
    </OpsShell>
  )
}
