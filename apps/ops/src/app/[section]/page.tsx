import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { findOpsSection } from '@/components/ops-nav'
import { OpsShell } from '@/components/ops-shell'
import { OpsTriStatePanel } from '@/components/ops-tristate'
import { parseOpsViewState } from '@/components/ops-view-state'

export const dynamic = 'force-dynamic'

/** 平台运营台 O02–O42（含 O42 平台知识库）核心路由与统一三态 */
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

  return (
    <OpsShell
      current={item.href}
      locale={locale}
      title={copy.sections[item.slug].title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      <OpsTriStatePanel section={item.slug} locale={locale} initialState={parseOpsViewState(query.state)} />
    </OpsShell>
  )
}
