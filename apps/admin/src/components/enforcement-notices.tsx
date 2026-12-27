import Link from 'next/link'
import en from '@/app/settings/enforcement/messages.en.json'
import zhCN from '@/app/settings/enforcement/messages.zh-CN.json'
import type { MerchantEnforcementView } from '@/server/merchant-enforcement'

/** Home page entry to /settings/enforcement. `actions` is null when the records could not be read. */
export function EnforcementNotices({ locale, actions }: { locale: string; actions: MerchantEnforcementView['actions'] | null }) {
  const c = locale === 'en' ? en : zhCN
  if (!actions) {
    return (
      <p role="alert" className="mt-4 text-sm text-danger">
        {c.loadFailed}
      </p>
    )
  }
  return actions
    .filter((a) => a.status === 'ACTIVE')
    .map((a) => (
      <div key={a.id} className="mt-4 space-y-1 rounded-[var(--radius-card)] border border-danger bg-surface p-4 text-sm text-ink [overflow-wrap:anywhere]">
        <p className="font-semibold text-danger">{c.kinds[a.kind as keyof typeof c.kinds] ?? a.kind}</p>
        <p className="text-ink-muted">
          {c.since} <time dateTime={a.decidedAt}>{a.decidedAt.slice(0, 10)}</time> (UTC)
        </p>
        <p className="whitespace-pre-wrap">{a.merchantNotice}</p>
        <Link href="/settings/enforcement" className="ui-interactive inline-flex min-h-11 items-center font-medium text-brand underline">
          {a.appealText ? c.viewAppeal : c.view}
        </Link>
      </div>
    ))
}
