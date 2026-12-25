import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { loadMerchantEnforcement } from '@/server/merchant-enforcement'
import { requireSession } from '@/server/session'
import { AppealForm } from './appeal-form'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function EnforcementAppealsPage() {
  const session = await requireSession()
  const locale = await getLocale()
  const c = locale === 'en' ? en : zhCN
  const view = await loadMerchantEnforcement(await getDb(), session)
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })

  return (
    <AppShell current="/settings" title={c.title}>
      <div className="mx-auto w-full max-w-2xl space-y-3">
        <h1 className="text-xl font-bold text-ink">{c.title}</h1>
        <p className="text-sm text-ink-muted">{c.intro}</p>
        {view.actions.length === 0 ? (
          <p className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink-muted">{c.empty}</p>
        ) : (
          <ul className="space-y-3">
            {view.actions.map((a) => (
              <li
                key={a.id}
                data-enforcement-row=""
                className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink [overflow-wrap:anywhere]"
              >
                <p className="font-medium">
                  {c.kinds[a.kind as keyof typeof c.kinds] ?? a.kind} · {c.status[a.status as keyof typeof c.status] ?? a.status} ·{' '}
                  {date.format(new Date(a.decidedAt))}
                </p>
                <p>{a.merchantNotice}</p>
                {a.appealText ? (
                  <>
                    <p className="whitespace-pre-line text-ink-muted">
                      {c.yourAppeal}: {a.appealText}
                    </p>
                    <p data-appeal-state="">
                      {a.outcome === 'UPHELD' ? c.upheld : a.outcome ? c.overturned : c.pending} {a.decisionNote}
                    </p>
                  </>
                ) : a.status !== 'ACTIVE' ? null : view.canAppeal ? (
                  <AppealForm locale={locale} actionId={a.id} />
                ) : (
                  <p className="text-ink-muted">{c.ownerOnly}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </AppShell>
  )
}
