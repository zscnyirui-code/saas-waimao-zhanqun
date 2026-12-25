import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import extEn from '@/components/messages/ops-extended.en.json'
import extZh from '@/components/messages/ops-extended.zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { loadOpsAppealsSnapshot } from '@/server/ops-appeals'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { AppealsDecisionWorkbench } from './appeals-decision-form'

export const dynamic = 'force-dynamic'

export default async function AppealsPage() {
  const session = await requireOpsSession('/appeals')
  const [rawLocale, t, snapshot] = await Promise.all([getLocale(), getTranslations(), loadOpsAppealsSnapshot()])
  const locale: 'en' | 'zh-CN' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const en = locale === 'en'
  const copy = en ? extEn : extZh
  const staffStatusLabel = `${session.email} · ${session.role}`

  const formattedSubmittedMap: Record<string, string> = {}
  const formattedDecidedMap: Record<string, string> = {}
  if (snapshot.appeals) {
    for (const item of snapshot.appeals) {
      formattedSubmittedMap[item.appealRef] = formatOpsMalaysiaDateTime(item.submittedAtIso)
      if (item.decidedAtIso) {
        formattedDecidedMap[item.appealRef] = formatOpsMalaysiaDateTime(item.decidedAtIso)
      }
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
      <section
        data-ops-extended-section="appeals"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-ink">{en ? 'Merchant Enforcement Appeals & Independent Review' : '商户处置申诉与独立复核队列'}</h2>
          <p className="text-sm text-ink-muted">
            {en
              ? 'Submitted merchant appeals on enforcement actions. Independent reviewers (distinct from the original decision maker) adjudicate pending cases with audited rationale.'
              : '展示已提交的商户处置申诉记录；由不同于原处置发起人的授权员工执行独立复核并留存审计轨迹。'}
          </p>
        </div>

        {snapshot.appeals === null ? (
          <p role="alert" className="text-sm text-danger">
            {en ? 'The appeal records could not be read from PostgreSQL.' : '无法从数据库读取申诉记录。'}
          </p>
        ) : (
          <AppealsDecisionWorkbench
            locale={locale}
            initialAppeals={snapshot.appeals}
            canAdjudicate={snapshot.canAdjudicate}
            formattedSubmittedMap={formattedSubmittedMap}
            formattedDecidedMap={formattedDecidedMap}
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
