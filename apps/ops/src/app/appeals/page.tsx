import { getLocale } from 'next-intl/server'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import { OpsStatementPage } from '@/components/ops-not-configured'
import { loadOpsAppeals } from '@/server/ops-appeals'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { AppealDecision } from './appeal-decision'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function AppealsPage() {
  await requireOpsSession('/appeals')
  const [locale, appeals] = await Promise.all([getLocale(), loadOpsAppeals()])
  const c = locale === 'en' ? en : zhCN
  return (
    <OpsStatementPage slug="appeals" statement={{ en: en.statement, zh: zhCN.statement }}>
      {appeals === null ? (
        <p role="alert" className="text-sm text-danger">
          {c.loadFailed}
        </p>
      ) : appeals.length === 0 ? (
        <p className="text-sm text-ink-muted">{c.empty}</p>
      ) : (
        <ul className="divide-y divide-line">
          {appeals.map((a) => (
            <li key={a.id} data-appeal-row="" className="space-y-2 py-3 text-sm text-ink [overflow-wrap:anywhere]">
              <p className="font-medium">
                {a.tenant} · {c.kinds[a.kind as keyof typeof c.kinds] ?? a.kind} · {formatOpsMalaysiaDateTime(a.submittedAtIso)} ·{' '}
                {a.outcome === 'UPHELD' ? c.upheld : a.outcome ? c.overturned : c.awaiting}
              </p>
              <p className="text-ink-muted">
                {c.action}: {a.merchantNotice}
              </p>
              <p className="whitespace-pre-line">
                {c.appeal}: {a.appealText}
              </p>
              {a.decisionNote ? (
                <p>
                  {c.decision}: {a.decisionNote}
                </p>
              ) : null}
              {a.canDecide ? (
                <AppealDecision locale={locale} actionId={a.id} />
              ) : a.outcome === null ? (
                <p className="text-xs text-ink-muted">{c.otherStaff}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </OpsStatementPage>
  )
}
