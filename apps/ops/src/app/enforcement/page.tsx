import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { ENFORCEMENT_REVIEW_ROLES, ENFORCEMENT_WRITE_ROLES, readOpsEnforcementFromDb } from '@/server/ops-enforcement'
import { getLocalDevExpectedTotp, type OpsStaffSession } from '@/server/staff-session'
import { EnforcementLive } from './enforcement-live'
import { parseExplicitEnforcementViewState } from './enforcement-model'
import { EnforcementWorkbench } from './enforcement-workbench'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireEnforcementOpsSession } from './ops-route-session'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

async function loadLive(session: OpsStaffSession) {
  // 受限测试会话不看跨租户的处置台账
  if (session.qaTenantIds) return { view: null, canWrite: false, canReview: false, staffId: session.staffId }
  try {
    const { staffRole, view } = await readOpsEnforcementFromDb(await getOpsDb(), { staffId: session.staffId, email: session.email })
    return {
      view,
      staffId: session.staffId.toLowerCase(),
      canWrite: ENFORCEMENT_WRITE_ROLES.includes(staffRole),
      canReview: ENFORCEMENT_REVIEW_ROLES.includes(staffRole),
    }
  } catch {
    return { view: null, canWrite: false, canReview: false, staffId: session.staffId }
  }
}

/** 平台运营台 /enforcement 专页：承载入站举报分拣绑定、四级合规处置、高危双人动态口令复核闸门与强制双关联结案 */
export default async function OpsEnforcementPage({ searchParams }: { readonly searchParams?: Promise<{ state?: string | string[] }> }) {
  const session = await requireEnforcementOpsSession('/enforcement')
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitEnforcementViewState(params.state)
  const expectedTotpCode = getLocalDevExpectedTotp() ?? undefined
  const staffStatusLabel = `${session.email} · ${session.role}`
  // 连着数据库就只显示真实台账；下面的工作台只用于没有数据库的本地预览
  const live = hasConfiguredOpsDatabase() ? await loadLive(session) : null

  return (
    <OpsShell
      current="/trust-safety"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {live ? (
        <EnforcementLive locale={locale} {...live} />
      ) : (
        <EnforcementWorkbench
          locale={locale}
          viewState={explicitState}
          currentStaffId={session.staffId}
          currentStaffRole={session.role}
          expectedTotpCode={expectedTotpCode}
        />
      )}
    </OpsShell>
  )
}
