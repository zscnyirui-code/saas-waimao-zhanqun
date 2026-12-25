import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import extEn from '@/components/messages/ops-extended.en.json'
import extZh from '@/components/messages/ops-extended.zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { loadOpsAnnouncementsSnapshot } from '@/server/ops-notices'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { NoticesPublishWorkbench } from './notices-publish-form'

export const dynamic = 'force-dynamic'

export default async function NoticesPage() {
  const session = await requireOpsSession('/notices')
  const [rawLocale, t, snapshot] = await Promise.all([getLocale(), getTranslations(), loadOpsAnnouncementsSnapshot()])
  const locale: 'en' | 'zh-CN' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const en = locale === 'en'
  const copy = en ? extEn : extZh
  const staffStatusLabel = `${session.email} · ${session.role}`

  const formattedTimestamps: Record<string, string> = {}
  if (snapshot.announcements) {
    for (const item of snapshot.announcements) {
      formattedTimestamps[item.noticeRef] = formatOpsMalaysiaDateTime(item.publishedAtIso ?? item.createdAtIso)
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
      <section
        data-ops-extended-section="notices"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-ink">{en ? 'Platform Merchant Announcements' : '平台商户站内公告台账'}</h2>
          <p className="text-sm text-ink-muted">
            {en
              ? 'Stored platform announcements in PostgreSQL (UTC+8). Authorized operations leads can publish bilingual announcements with full audit logging.'
              : '直连数据库展示已发布与历史平台公告（吉隆坡时区 UTC+8）；授权运营人员可撰写并发布双语站内公告。'}
          </p>
        </div>

        {snapshot.announcements === null ? (
          <p role="alert" className="text-sm text-danger">
            {en ? 'Platform announcements could not be read from PostgreSQL.' : '无法从数据库读取平台公告记录。'}
          </p>
        ) : (
          <NoticesPublishWorkbench
            locale={locale}
            initialAnnouncements={snapshot.announcements}
            canPublish={snapshot.canPublish}
            formattedTimestamps={formattedTimestamps}
          />
        )}

        <div>
          <Link
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.backToOverview}
          </Link>
        </div>
      </section>
    </OpsShell>
  )
}
