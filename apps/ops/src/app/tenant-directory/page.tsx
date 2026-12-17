import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireTenantDirectoryOpsSession } from './ops-route-session'
import { parseExplicitDirectoryViewState, toShortEntityRef } from './tenant-directory-model'
import { TenantDirectoryWorkbench } from './tenant-directory-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

function firstParam(raw?: string | string[]): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw
}

/** 平台运营台 /tenant-directory 专页：承载总览可算指标栏、跨租户零隐私目录检索与带巡检理由审计留痕的租户 360 五维只读工作台 */
export default async function OpsTenantDirectoryPage({
  searchParams,
}: {
  readonly searchParams?: Promise<{
    state?: string | string[]
    q?: string | string[]
    status?: string | string[]
    tier?: string | string[]
  }>
}) {
  const session = await requireTenantDirectoryOpsSession('/tenant-directory')
  const [locale, t, params] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ??
      Promise.resolve<{
        state?: string | string[]
        q?: string | string[]
        status?: string | string[]
        tier?: string | string[]
      }>({}),
  ])

  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitDirectoryViewState(params.state)
  const staffStatusLabel = `${toShortEntityRef(session.staffId, 'STF')} · ${session.role}`

  return (
    <OpsShell
      current="/tenants"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <TenantDirectoryWorkbench
        locale={locale}
        viewState={explicitState}
        currentStaffId={session.staffId}
        currentStaffRole={session.role}
        initialFilters={{
          q: firstParam(params.q) ?? '',
          status: firstParam(params.status) ?? 'ALL',
          tier: firstParam(params.tier) ?? 'ALL',
        }}
        autoFetchOnMount={!explicitState}
      />
    </OpsShell>
  )
}
