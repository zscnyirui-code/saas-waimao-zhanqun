import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadD6TradeShowsWorkspace } from '@/server/r3r4-growth-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function TradeShowsPage() {
  const session = await requireSession()
  const [locale, data] = await Promise.all([getLocale(), loadD6TradeShowsWorkspace(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/customers" title={isEn ? 'Trade Shows & Booth Lead Capture' : '展会线下获客与名片归因'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">{isEn ? 'Offline Exhibitions & Business Card Intake' : '展会签到二维码、名片批量入库与展位成本复盘'}</p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Trade Shows & Booth Lead Attribution' : '展会与线下获客工作台'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Generate booth QR check-in landing pages, scan buyer business cards directly into CRM + RFQ Inbox, and measure show ROI.'
              : '为每场海外展会生成专属扫码签到页，现场录入或批量扫描买家名片直通询盘收件箱，并核算展位投入与商机产出。'}
          </p>
        </header>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Register Exhibition Booth' : '新建参展活动与扫码签到页'}</h2>
            <form method="POST" action="/api/r3r4/growth" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_show" />
              <input type="hidden" name="returnTo" value="/customers/trade-shows" />
              <input
                name="showName"
                required
                placeholder="Light + Building Frankfurt 2027"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  name="cityCountry"
                  defaultValue="Frankfurt, DE"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <input
                  name="boothNo"
                  defaultValue="Hall 6.1 · B28"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </div>
              <input
                name="costUsd"
                type="number"
                min="0"
                defaultValue="12000"
                placeholder="Booth budget (USD)"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Create Show & Booth QR Page' : '创建展会并生成展位签到路径'}
              </button>
            </form>

            {data.shows.length > 0 ? (
              <ul className="mt-5 divide-y divide-line">
                {data.shows.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                    <div>
                      <p className="font-medium text-ink">
                        {s.showName} ({s.boothNo})
                      </p>
                      <p className="text-xs text-ink-muted">
                        {s.cityCountry} · /checkin/{s.checkinSlug}
                      </p>
                    </div>
                    <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                      {s.leadsCount} {isEn ? 'leads' : '条名片线索'} · {s.currency} {(s.boothCostMinor / 100).toFixed(0)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Scan Business Card / Booth Check-In' : '展位名片扫描入库与自动跟进'}</h2>
            {data.shows.length > 0 ? (
              <form method="POST" action="/api/r3r4/growth" className="mt-4 space-y-3">
                <input type="hidden" name="action" value="create_show_lead" />
                <input type="hidden" name="returnTo" value="/customers/trade-shows" />
                <select
                  name="showId"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  {data.shows.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.showName} ({s.boothNo})
                    </option>
                  ))}
                </select>
                <input
                  name="buyerName"
                  required
                  placeholder={isEn ? 'Buyer full name' : '买家姓名（如 Lukas Meyer）'}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <input
                  name="buyerCompany"
                  required
                  placeholder={isEn ? 'Company name' : '买家公司名称'}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <input
                  name="buyerEmail"
                  type="email"
                  required
                  placeholder="buyer@company.example"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <select
                  name="sourceMethod"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="CARD_OCR">{isEn ? 'Business Card OCR' : '纸质名片拍照 OCR'}</option>
                  <option value="BOOTH_QR">{isEn ? 'Booth QR Check-In' : '展位二维码买家自助签到'}</option>
                </select>
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {isEn ? 'Save Card & Sync to RFQ Inbox' : '入库名片并同步至询盘收件箱'}
                </button>
              </form>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn ? 'Create a trade show on the left first to start scanning booth leads.' : '请先在左侧创建一场参展活动，即可录入展位名片与扫码线索。'}
              </p>
            )}

            {data.leads.length > 0 ? (
              <ul className="mt-5 divide-y divide-line text-sm">
                {data.leads.map((l) => (
                  <li key={l.id} className="flex items-center justify-between py-2.5">
                    <div>
                      <p className="font-medium text-ink">
                        {l.buyerName} · {l.buyerCompany}
                      </p>
                      <p className="text-xs text-ink-muted">
                        {l.buyerEmail} · {l.sourceMethod}
                      </p>
                    </div>
                    <span className="rounded-full bg-ok-soft px-2.5 py-0.5 text-xs text-ok">{isEn ? 'Synced to Inbox' : '已入收件箱'}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </div>
      </div>
    </AppShell>
  )
}
