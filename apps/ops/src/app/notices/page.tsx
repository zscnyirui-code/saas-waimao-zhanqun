import { getLocale } from 'next-intl/server'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import { OpsStatementPage } from '@/components/ops-not-configured'
import { getOpsDb } from '@/server/db'
import { readOpsAnnouncements } from '@/server/ops-announcements'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { NoticeForm } from './notice-form'

export const dynamic = 'force-dynamic'

export default async function NoticesPage() {
  const session = await requireOpsSession('/notices')
  const locale = await getLocale()
  const c = locale === 'en' ? en : zhCN
  // 受限测试会话不看跨租户的记录
  const view = session.qaTenantIds
    ? null
    : await getOpsDb()
        .then((db) => readOpsAnnouncements(db, { staffId: session.staffId, email: session.email }))
        .catch(() => null)
  const pick = (text: { 'zh-CN'?: string; en?: string }) => (locale === 'en' ? (text.en ?? text['zh-CN']) : (text['zh-CN'] ?? text.en))

  return (
    <OpsStatementPage slug="notices" statement={{ en: en.statement, zh: zhCN.statement }}>
      {view === null ? (
        <p role="alert" className="text-sm text-danger">
          {c.loadFailed}
        </p>
      ) : (
        <>
          {view.canPublish ? <NoticeForm locale={locale} tenants={view.tenants} /> : <p className="text-sm text-ink-muted">{c.readOnly}</p>}
          <h2 className="text-base font-semibold text-ink">{c.history}</h2>
          {view.items.length === 0 ? (
            <p className="text-sm text-ink-muted">{c.empty}</p>
          ) : (
            <ul className="divide-y divide-line">
              {view.items.map((a) => (
                <li key={a.id} data-notice-row="" className="space-y-1 py-2 text-sm text-ink [overflow-wrap:anywhere]">
                  <p className="font-medium">{pick(a.title)}</p>
                  <p className="whitespace-pre-line text-ink-muted">{pick(a.body)}</p>
                  <p className="text-xs text-ink-muted">
                    {a.tenantNames ?? c.all} · {formatOpsMalaysiaDateTime(a.publishedAt)} · {a.publishedByName} ·{' '}
                    {c.delivered.replace('{recipients}', String(a.recipients)).replace('{read}', String(a.read))}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </OpsStatementPage>
  )
}
