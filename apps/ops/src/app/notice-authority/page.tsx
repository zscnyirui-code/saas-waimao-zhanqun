import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { loadNoticeIntake } from '@/server/ops-notice-intake'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { parseExplicitNoticeViewState } from './notice-authority-model'
import { NoticeAuthorityWorkbench } from './notice-authority-workbench'
import { NoticeIntake } from './notice-intake'
import { requireNoticeAuthorityOpsSession } from './ops-route-session'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

/** 平台运营台 /notice-authority 专页：承载侵权通知四步闭环、反通知强制关联原单、官方来函来源范围核验及高危保密披露商户审计屏蔽工作台 */
export default async function OpsNoticeAuthorityPage({ searchParams }: { readonly searchParams?: Promise<{ state?: string | string[] }> }) {
  const session = await requireNoticeAuthorityOpsSession('/notice-authority')
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = session.qaTenantIds ? 'forbidden' : parseExplicitNoticeViewState(params.state)
  const effectiveRole = session.staffRole ?? session.role
  const staffStatusLabel = `${session.email} · ${session.role}`

  const intake = await loadNoticeIntake(session)

  return (
    <OpsShell
      current="/compliance"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <NoticeAuthorityWorkbench liveData locale={locale} viewState={explicitState} currentStaffId={session.staffId} currentStaffRole={effectiveRole} />
      {intake ? <NoticeIntake locale={locale} tenants={intake.tenants} /> : null}
    </OpsShell>
  )
}
