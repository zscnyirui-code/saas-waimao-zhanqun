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
    const liveData = explicitState ? undefined : await loadOpsLiveSectionData(coreItem.slug)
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

  if (unauthorizedState) {
    return (
      <OpsShell
        current={extendedItem.href}
        locale={locale}
        title={sectionCopy.title}
        skipToContentLabel={t('common.skipToContent')}
        languageSwitcher={<LanguageSwitcher />}
      >
        <OpsAccessDeniedPanel variant={unauthorizedState} locale={locale} backHref="/" />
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
      >
        <AppealReviewWorkbench locale={locale} viewState={explicitState} />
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
      >
        <DsarRequestWorkbench locale={locale} viewState={explicitState} />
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
      >
        <TenantOffboardingWorkbench locale={locale} viewState={explicitState} />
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
      >
        <PlatformNoticesWorkbench locale={locale} viewState={explicitState} />
      </OpsShell>
    )
  }

  return (
    <OpsShell
      current={extendedItem.href}
      locale={locale}
      title={sectionCopy.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      <section
        data-ops-extended-section={extendedItem.slug}
        className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center shadow-[var(--shadow-card)]"
      >
        <span className="inline-flex rounded-full bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted">{extCopy.pendingTag}</span>
        <h2 className="mt-3 text-base font-semibold text-ink">{sectionCopy.emptyTitle}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{sectionCopy.emptyBody}</p>
        <div className="mt-5">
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
