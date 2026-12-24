import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppealReviewWorkbench } from '@/components/appeals/appeal-review-workbench'
import { DsarRequestWorkbench } from '@/components/compliance/dsar-workbench'
import { PlatformNoticesWorkbench } from '@/components/compliance/notices-workbench'
import { TenantOffboardingWorkbench } from '@/components/compliance/offboarding-workbench'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import extEn from '@/components/messages/ops-extended.en.json'
import extZh from '@/components/messages/ops-extended.zh-CN.json'
import zhCN from '@/components/messages/zh-CN.json'
import { PlatformModelsPanel } from '@/components/model-gateway/platform-models-panel'
import { OpsAccessDeniedPanel } from '@/components/ops-access-denied'
import { parseOpsUnauthorizedState } from '@/components/ops-access-state'
import { findOpsExtendedSection, findOpsSection } from '@/components/ops-nav'
import { OpsShell } from '@/components/ops-shell'
import { OpsRoutePanel } from '@/components/ops-tristate'
import { parseExplicitOpsViewState } from '@/components/ops-view-state'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'
import { hasConfiguredOpsDatabase } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { loadOpsExtendedSectionLiveData, scopeOpsLiveSectionDataForSession } from '@/server/ops-extended-sections-live'
import { loadOpsLiveSectionData } from '@/server/ops-workbench-loader'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ section: string }> }): Promise<Metadata> {
  const [{ section }, locale] = await Promise.all([params, getLocale()])
  const coreItem = findOpsSection(section)
  if (coreItem && coreItem.slug !== 'overview') {
    const copy = locale === 'en' ? en : zhCN
    return { title: copy.sections[coreItem.slug].title }
  }
  const extendedItem = findOpsExtendedSection(section)
  if (extendedItem) {
    const extCopy = locale === 'en' ? extEn : extZh
    return { title: extCopy.extended[extendedItem.slug].title }
  }
  return {}
}

/** 平台运营台核心 12 屏与扩展 5 屏（appeals/chargebacks/dsar/offboarding/notices）路由分发 */
export default async function OpsSectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>
  searchParams?: Promise<{ state?: string | string[]; access?: string | string[] }>
}) {
  const [{ section }, locale, t, query] = await Promise.all([
    params,
    getLocale(),
    getTranslations(),
    searchParams ?? Promise.resolve<{ state?: string | string[]; access?: string | string[] }>({}),
  ])

  const unauthorizedState = parseOpsUnauthorizedState(query.access)

  const coreItem = findOpsSection(section)
  if (coreItem && coreItem.slug !== 'overview') {
    const copy = locale === 'en' ? en : zhCN
    const explicitState = parseExplicitOpsViewState(query.state)
    const [rawLiveData, cookieSession] = explicitState
      ? [undefined, null]
      : await Promise.all([
          loadOpsLiveSectionData(coreItem.slug),
          hasConfiguredOpsDatabase() ? currentOpsCookieSession().catch(() => null) : Promise.resolve(null),
        ])
    const liveData = scopeOpsLiveSectionDataForSession(rawLiveData, cookieSession?.qaTenantIds)
    const staffStatusLabel =
      liveData?.connected && liveData.staff ? `${liveData.staff.email ?? liveData.staff.displayName} · ${liveData.staff.staffRole}` : undefined

    return (
      <OpsShell
        current={coreItem.href}
        locale={locale}
        title={copy.sections[coreItem.slug].title}
        skipToContentLabel={t('common.skipToContent')}
        languageSwitcher={<LanguageSwitcher />}
        staffStatusLabel={staffStatusLabel}
      >
        {unauthorizedState ? (
          <OpsAccessDeniedPanel variant={unauthorizedState} locale={locale} currentRole={liveData?.connected ? liveData.staff?.staffRole : null} backHref="/" />
        ) : explicitState ? (
          <OpsRoutePanel section={coreItem.slug} locale={locale} initialState={explicitState} />
        ) : (
          <>
            {coreItem.slug === 'model-gateway' && liveData?.connected ? <PlatformModelsPanel locale={locale} /> : null}
            <OpsConsoleWorkbench section={coreItem.slug} locale={locale} liveData={liveData} />
          </>
        )}
      </OpsShell>
    )
  }

  const extendedItem = findOpsExtendedSection(section)
  if (!extendedItem) notFound()

  const extCopy = locale === 'en' ? extEn : extZh
  const sectionCopy = extCopy.extended[extendedItem.slug]
  const explicitState = parseExplicitOpsViewState(query.state)
  const extSession = hasConfiguredOpsDatabase() ? await currentOpsCookieSession().catch(() => null) : null
  const extLive = explicitState || unauthorizedState ? { connected: false as const } : await loadOpsExtendedSectionLiveData(extendedItem.slug)
  const extStaffStatusLabel = extLive.connected ? extLive.staffStatusLabel : extSession ? `${extSession.email} · ${extSession.role}` : undefined
  const isLiveExtended = extLive.connected || Boolean(extSession)

  if (unauthorizedState) {
    return (
      <OpsShell
        current={extendedItem.href}
        locale={locale}
        title={sectionCopy.title}
        skipToContentLabel={t('common.skipToContent')}
        languageSwitcher={<LanguageSwitcher />}
        staffStatusLabel={extStaffStatusLabel}
      >
        <OpsAccessDeniedPanel variant={unauthorizedState} locale={locale} currentRole={extSession?.role ?? null} backHref="/" />
      </OpsShell>
    )
  }

  if (extendedItem.slug === 'appeals') {
    return (
      <OpsShell
        current={extendedItem.href}
        locale={locale}
        title={sectionCopy.title}
        skipToContentLabel={t('common.skipToContent')}
        languageSwitcher={<LanguageSwitcher />}
        staffStatusLabel={extStaffStatusLabel}
      >
        <AppealReviewWorkbench
          locale={locale}
          viewState={explicitState}
          isLiveConnected={isLiveExtended}
          currentReviewerStaffId={extLive.staffShortId}
          currentReviewerDisplayName={extLive.staffDisplayName}
          initialCases={extLive.appeals}
          evidenceJitGrants={extLive.appealJitGrants}
        />
      </OpsShell>
    )
  }

  if (extendedItem.slug === 'dsar') {
    return (
      <OpsShell
        current={extendedItem.href}
        locale={locale}
        title={sectionCopy.title}
        skipToContentLabel={t('common.skipToContent')}
        languageSwitcher={<LanguageSwitcher />}
        staffStatusLabel={extStaffStatusLabel}
      >
        <DsarRequestWorkbench
          locale={locale}
          viewState={explicitState}
          isLiveConnected={isLiveExtended}
          currentStaffId={extLive.staffShortId}
          currentStaffDisplayName={extLive.staffDisplayName}
          initialRequests={extLive.dsarRequests}
        />
      </OpsShell>
    )
  }

  if (extendedItem.slug === 'offboarding') {
    return (
      <OpsShell
        current={extendedItem.href}
        locale={locale}
        title={sectionCopy.title}
        skipToContentLabel={t('common.skipToContent')}
        languageSwitcher={<LanguageSwitcher />}
        staffStatusLabel={extStaffStatusLabel}
      >
        <TenantOffboardingWorkbench
          locale={locale}
          viewState={explicitState}
          isLiveConnected={isLiveExtended}
          currentStaffId={extLive.staffShortId}
          currentStaffDisplayName={extLive.staffDisplayName}
          initialJobs={extLive.offboardingJobs}
        />
      </OpsShell>
    )
  }

  if (extendedItem.slug === 'notices') {
    return (
      <OpsShell
        current={extendedItem.href}
        locale={locale}
        title={sectionCopy.title}
        skipToContentLabel={t('common.skipToContent')}
        languageSwitcher={<LanguageSwitcher />}
        staffStatusLabel={extStaffStatusLabel}
      >
        <PlatformNoticesWorkbench locale={locale} viewState={explicitState} isLiveConnected={isLiveExtended} initialNotices={extLive.notices} />
      </OpsShell>
    )
  }

  const cbSummary = extLive.chargebackSummary

  return (
    <OpsShell
      current={extendedItem.href}
      locale={locale}
      title={sectionCopy.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={extStaffStatusLabel}
    >
      <section
        data-ops-extended-section={extendedItem.slug}
        className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center shadow-[var(--shadow-card)]"
      >
        <span className="inline-flex rounded-full bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted">
          {isLiveExtended ? (locale === 'en' ? 'Live DB' : '真库已连接') : extCopy.pendingTag}
        </span>
        <h2 className="mt-3 text-base font-semibold text-ink">{sectionCopy.emptyTitle}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{sectionCopy.emptyBody}</p>
        {cbSummary ? (
          <p data-ops-chargebacks-live-summary="" className="mx-auto mt-3 max-w-md text-xs font-medium text-ink">
            {locale === 'en'
              ? `${cbSummary.openDisputes} open payment disputes (${cbSummary.totalDisputes} total stored in PostgreSQL)`
              : `当前数据库实时统计：${cbSummary.openDisputes} 单未结案拒付争议（共 ${cbSummary.totalDisputes} 单历史记录）`}
          </p>
        ) : null}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          {extendedItem.slug === 'chargebacks' ? (
            <Link
              href="/chargeback-cases"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {locale === 'en' ? 'Open Chargeback Cases' : '进入拒付争议专案'}
            </Link>
          ) : null}
          <Link
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {extCopy.backToOverview}
          </Link>
        </div>
      </section>
    </OpsShell>
  )
}
