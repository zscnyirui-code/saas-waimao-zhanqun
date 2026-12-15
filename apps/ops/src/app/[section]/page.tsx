import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { findOpsSection } from '@/components/ops-nav'
import { OpsShell } from '@/components/ops-shell'
import { OpsRoutePanel } from '@/components/ops-tristate'
import { parseExplicitOpsViewState } from '@/components/ops-view-state'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ section: string }> }): Promise<Metadata> {
  const [{ section }, locale] = await Promise.all([params, getLocale()])
  const item = findOpsSection(section)
  if (!item || item.slug === 'overview') return {}
  const copy = locale === 'en' ? en : zhCN
  return { title: copy.sections[item.slug].title }
}

/** 平台运营台 O02–O44（含 O42 平台知识库）核心路由：默认呈现真实业务切片，显式 ?state= 保留统一三态 */
export default async function OpsSectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>
  searchParams?: Promise<{ state?: string | string[] }>
}) {
  const [{ section }, locale, t, query] = await Promise.all([
    params,
    getLocale(),
    getTranslations(),
    searchParams ?? Promise.resolve<{ state?: string | string[] }>({}),
  ])
  const item = findOpsSection(section)
  if (!item || item.slug === 'overview') notFound()
  const copy = locale === 'en' ? en : zhCN
  const explicitState = parseExplicitOpsViewState(query.state)

  return (
    <OpsShell
      current={item.href}
      locale={locale}
      title={copy.sections[item.slug].title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      {explicitState ? (
        <OpsRoutePanel section={item.slug} locale={locale} initialState={explicitState} />
      ) : (
        <OpsConsoleWorkbench section={item.slug} locale={locale} />
      )}
    </OpsShell>
  )
}
