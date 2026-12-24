import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { DSAR_WRITE_ROLES, readOpsDsarFromDb } from '@/server/ops-dsar'
import { loadOpsLiveDsarWorkflowSnapshot } from '@/server/ops-workbench-loader'
import type { OpsStaffSession } from '@/server/staff-session'
import { DsarLive } from './dsar-live'
import { parseExplicitDsarViewState } from './dsar-workflow-model'
import { DsarWorkflowWorkbench } from './dsar-workflow-workbench'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireDsarWorkflowOpsSession } from './ops-route-session'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

async function loadLive(session: OpsStaffSession) {
  // 受限测试会话不看跨租户的请求队列
  if (session.qaTenantIds) return { view: null, canWrite: false }
  try {
    const { staffRole, view } = await readOpsDsarFromDb(await getOpsDb(), { staffId: session.staffId, email: session.email })
    return { view, canWrite: DSAR_WRITE_ROLES.includes(staffRole) }
  } catch {
    return { view: null, canWrite: false }
  }
}

/** 平台运营台 /dsar-workflow 专页：承载数据控制者/处理者角色辨析、身份核验硬门禁、四类处置与跨子系统部分失败容错工作台 */
export default async function OpsDsarWorkflowPage({ searchParams }: { readonly searchParams?: Promise<{ state?: string | string[] }> }) {
  const session = await requireDsarWorkflowOpsSession('/dsar-workflow')
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitDsarViewState(params.state)
  const staffStatusLabel = `${session.email} · ${session.role}`

  // 连着数据库就只显示真实请求；下面的工作台只用于没有数据库的本地预览
  const live = hasConfiguredOpsDatabase() ? await loadLive(session) : null

  const liveSnapshot =
    explicitState || live
      ? { mode: 'unconfigured' as const }
      : await loadOpsLiveDsarWorkflowSnapshot({
          staffId: session.staffId,
          email: session.email,
          role: session.role,
        })

  const resolvedViewState = explicitState ?? (liveSnapshot.mode === 'error' ? 'error' : null)
  const initialSnapshot = liveSnapshot.mode === 'ready' ? liveSnapshot.snapshot : undefined

  return (
    <OpsShell
      current="/compliance"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {live ? (
        <DsarLive locale={locale} {...live} />
      ) : (
        <DsarWorkflowWorkbench
          locale={locale}
          viewState={resolvedViewState}
          initialSnapshot={initialSnapshot}
          currentStaffId={session.staffId}
          currentStaffRole={session.role}
        />
      )}
    </OpsShell>
  )
}
