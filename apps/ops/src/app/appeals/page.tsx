import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import extEn from '@/components/messages/ops-extended.en.json'
import extZh from '@/components/messages/ops-extended.zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { type OpsAppealsSnapshot, readOpsAppealsSnapshot, toShortAppealStaffRef } from '@/server/ops-appeals'
import { verifyOpsPlatformStaffInDb } from '../../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { AppealsDecisionWorkbench } from './appeals-decision-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? extEn : extZh
  return { title: copy.extended.appeals.title }
}

export default async function AppealsPage() {
  const session = await requireOpsSession('/appeals')
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const copy = locale === 'en' ? extEn : extZh
  const staffStatusLabel = `${toShortAppealStaffRef(session.staffId)} · ${session.role}`

  let snapshot: OpsAppealsSnapshot | null = null
  if (hasConfiguredOpsDatabase()) {
    try {
      const reason = '运营台读取商户申诉与裁决台账'
      const db = await getOpsDb()
      const staff = await verifyOpsPlatformStaffInDb(db, {
        staffId: session.staffId,
        email: session.email,
        reason,
      })
      if (!session.qaTenantIds || staff.staffRole === 'REVIEWER' || staff.staffRole === 'SUPPORT') {
        snapshot = await readOpsAppealsSnapshot(db, {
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
      current="/appeals"
      locale={locale}
      title={copy.extended.appeals.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <AppealsDecisionWorkbench locale={locale} snapshot={snapshot} />
    </OpsShell>
  )
}
