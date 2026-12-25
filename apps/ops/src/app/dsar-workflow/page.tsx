import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { DSAR_WRITE_ROLES, readOpsDsarFromDb } from '@/server/ops-dsar'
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
  try {
    const { staffRole, view } = await readOpsDsarFromDb(await getOpsDb(), { staffId: session.staffId, email: session.email })
    return { view, canWrite: DSAR_WRITE_ROLES.includes(staffRole) }
  } catch {
    return { view: null, canWrite: false }
  }
}

/** 平台运营台 /dsar-workflow 专页：直连 PostgreSQL 真实请求队列；未连接数据库时诚实展示未连接态，受限会话展示禁止态，绝不回退样例数据 */
export default async function OpsDsarWorkflowPage({ searchParams }: { readonly searchParams?: Promise<{ state?: string | string[] }> }) {
  const session = await requireDsarWorkflowOpsSession('/dsar-workflow')
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitDsarViewState(params.state)
  const staffStatusLabel = `${session.email} · ${session.role}`

  const qaRestricted = Boolean(session.qaTenantIds)
  const dbConfigured = hasConfiguredOpsDatabase()
  const live = dbConfigured && !qaRestricted && !explicitState ? await loadLive(session) : null
  const fallbackViewState = explicitState ?? (qaRestricted ? 'forbidden' : 'not_connected')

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
        <DsarWorkflowWorkbench locale={locale} viewState={fallbackViewState} currentStaffId={session.staffId} currentStaffRole={session.role} />
      )}
    </OpsShell>
  )
}
