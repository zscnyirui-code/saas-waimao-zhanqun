import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import extEn from '@/components/messages/ops-extended.en.json'
import extZh from '@/components/messages/ops-extended.zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { type OpsAnnouncementsSnapshot, readOpsAnnouncementsSnapshot, toShortNoticeStaffRef } from '@/server/ops-notices'
import { verifyOpsPlatformStaffInDb } from '../../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { NoticesPublishWorkbench } from './notices-publish-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? extEn : extZh
  return { title: copy.extended.notices.title }
}

export default async function NoticesPage() {
  const session = await requireOpsSession('/notices')
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const copy = locale === 'en' ? extEn : extZh
  const staffStatusLabel = `${toShortNoticeStaffRef(session.staffId)} · ${session.role}`

  let snapshot: OpsAnnouncementsSnapshot | null = null
  if (hasConfiguredOpsDatabase()) {
    try {
      const reason = '运营台读取平台站内公告台账'
      const db = await getOpsDb()
      const staff = await verifyOpsPlatformStaffInDb(db, {
        staffId: session.staffId,
        email: session.email,
        reason,
      })
      if (!session.qaTenantIds || staff.staffRole === 'REVIEWER' || staff.staffRole === 'SUPPORT') {
        snapshot = await readOpsAnnouncementsSnapshot(db, {
          staff,
          qaTenantIds: session.qaTenantIds,
        })
      }
    } catch {
      snapshot = null
    }
  }

  return (
    <OpsShell
      current="/notices"
      locale={locale}
      title={copy.extended.notices.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <NoticesPublishWorkbench locale={locale} snapshot={snapshot} />
    </OpsShell>
  )
}
