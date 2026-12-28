import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { listCertificateChecksInDb, type OpsCertificateCheck } from '@/server/ops-certificate-checks'
import { OPS_WRITER_ROLES } from '@/server/ops-write'
import { verifyOpsPlatformStaffInDb } from '../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { CertificateCheckQueue } from './queue'

export const dynamic = 'force-dynamic'

const TITLE = { en: 'Certificate checks', 'zh-CN': '证书核对' }
const REFUSED = {
  en: 'The queue cannot be shown: your role cannot check certificates, or the database could not be read.',
  'zh-CN': '无法显示队列：你的角色不能核对证书，或数据库读取失败。',
}

export async function generateMetadata(): Promise<Metadata> {
  return { title: TITLE[(await getLocale()) === 'en' ? 'en' : 'zh-CN'] }
}

export default async function CertificateChecksPage() {
  const session = await requireOpsSession('/kyb/certificates')
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const lang = locale === 'en' ? 'en' : 'zh-CN'

  let items: readonly OpsCertificateCheck[] | null = null
  if (hasConfiguredOpsDatabase() && !session.qaTenantIds) {
    try {
      const db = await getOpsDb()
      const staff = await verifyOpsPlatformStaffInDb(db, { staffId: session.staffId, email: session.email, reason: '运营台读取待核对的证书' })
      if (OPS_WRITER_ROLES.has(staff.staffRole)) items = await listCertificateChecksInDb(db, { staffId: staff.staffId })
    } catch {
      items = null
    }
  }

  return (
    <OpsShell
      current="/kyb"
      locale={locale}
      title={TITLE[lang]}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={session.role}
    >
      {items ? <CertificateCheckQueue locale={locale} items={items} /> : <p className="text-sm text-ink-muted">{REFUSED[lang]}</p>}
    </OpsShell>
  )
}
