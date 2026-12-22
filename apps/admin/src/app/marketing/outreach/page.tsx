import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadF7OutreachWorkspace } from '@/server/r3r4-growth-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function CompliantOutreachPage() {
  const session = await requireSession()
  const [locale, sequences] = await Promise.all([getLocale(), loadF7OutreachWorkspace(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/marketing" title={isEn ? 'Compliant Outbound Sequences' : '合规主动开发与老客激活'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn ? 'Opt-In Follow-Up Sequences Only · Anti-Spam Enforced' : '严格限许可联系人 · 强制退订头与主域名保护'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Compliant Outbound & Reactivation Sequences' : '合规的主动开发与老客激活序列'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Strictly prohibits scraped cold lists. Enrolls only opt-in trade show contacts, gated whitepaper leads, and dormant historical buyers with mandatory 1-click unsubscribe.'
              : '严禁导入购买或抓取的陌生名单；仅面向历史成交老客、展会留资名片与白皮书订阅联系人执行多步跟进，强制附带一键退订与日发送限额。'}
          </p>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Active Follow-Up Sequences' : '运行中的合规触达序列'}</h2>
            {sequences.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {sequences.map((seq) => (
                  <li key={seq.id} className="flex flex-wrap items-center justify-between gap-2 py-3.5 text-sm">
                    <div>
                      <p className="font-medium text-ink">{seq.sequenceName}</p>
                      <p className="text-xs text-ink-muted">
                        {seq.audienceSource} · {seq.stepsCount} {isEn ? 'steps' : '步触达'} · {isEn ? 'Daily cap' : '日上限'} {seq.dailySendCap}
                      </p>
                    </div>
                    <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{seq.status}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn ? 'No outreach sequences configured yet.' : '当前尚未创建跟进序列，可在右侧基于展会名片或历史老客创建首个合规激活序列。'}
              </p>
            )}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'New Opt-In Sequence' : '新建合规跟进序列'}</h2>
            <form method="POST" action="/api/r3r4/growth" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_sequence" />
              <input type="hidden" name="returnTo" value="/marketing/outreach" />
              <input
                name="sequenceName"
                required
                placeholder="Frankfurt Fair 3-Step Spec & Sample Follow-Up"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <select
                name="audienceSource"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              >
                <option value="TRADE_SHOW_OPTIN">{isEn ? 'Trade Show Booth Opt-In Leads' : '展会现场扫码/名片留资客户'}</option>
                <option value="EXISTING_BUYERS">{isEn ? 'Historical Quoted / Past Buyers' : '历史询盘与成交沉睡老客'}</option>
                <option value="GATED_WHITEPAPER_LEADS">{isEn ? 'Whitepaper Opt-In Subscribers' : '白皮书主动留资下载客户'}</option>
              </select>
              <input
                name="dailySendCap"
                type="number"
                min="5"
                max="200"
                defaultValue="40"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Activate Compliant Sequence' : '启用合规跟进序列（自带退订保护）'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
