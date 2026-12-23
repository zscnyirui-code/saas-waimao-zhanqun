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
          <p className="text-xs font-medium text-brand">
            {isEn ? 'Offline Exhibitions & Provenance-Verified Intake' : '展会签到二维码、名片入库与国家/外联许可独立溯源'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Trade Shows & Booth Lead Attribution' : '展会与线下获客工作台'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Register exhibition booths, record business cards into RFQ Inbox (venue never implies buyer country or outreach consent; outbound auto-send is disabled).'
              : '创建参展活动并将现场名片同步至询盘收件箱（展会举办地不推定为买家国别或外联许可；外部邮件自动外发未开启，不虚标已跟进）。'}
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
                placeholder={isEn ? 'Exhibition name' : '展会名称'}
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  name="cityCountry"
                  required
                  placeholder={isEn ? 'Venue city / country' : '举办城市与国家'}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <input
                  name="boothNo"
                  required
                  placeholder={isEn ? 'Booth number' : '展位号'}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </div>
              <input
                name="costUsd"
                type="number"
                min="0"
                required
                placeholder={isEn ? 'Booth budget (USD)' : '展位预算（USD）'}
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
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Scan Business Card / Booth Check-In' : '展位名片录入（国家与外联授权需显式核实）'}</h2>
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
                  placeholder={isEn ? 'Buyer full name' : '买家姓名'}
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
                <div className="grid grid-cols-2 gap-3">
                  <select
                    name="sourceMethod"
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="CARD_OCR">{isEn ? 'Business Card OCR' : '纸质名片拍照 OCR'}</option>
                    <option value="BOOTH_QR">{isEn ? 'Booth QR Check-In' : '展位二维码买家自助签到'}</option>
                    <option value="MANUAL_IMPORT">{isEn ? 'Manual Intake' : '人工补录'}</option>
                  </select>
                  <input
                    name="buyerCountry"
                    maxLength={2}
                    placeholder={isEn ? 'Buyer ISO-2 (optional)' : '买家国别 ISO-2（未核实留空）'}
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm uppercase text-ink"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-ink">
                  <input type="checkbox" name="countryVerified" value="true" className="h-4 w-4" />
                  <span>
                    {isEn ? 'Buyer country explicitly verified from card/company record' : '已根据名片或工商信息核实买家所属国别（未勾选记为 Unknown）'}
                  </span>
                </label>
                <label className="flex items-center gap-2 text-xs text-ink">
                  <input type="checkbox" name="outreachConsent" value="true" className="h-4 w-4" />
                  <span>{isEn ? 'Explicit buyer opt-in recorded for follow-up sequence' : '买家已明确同意接收展后邮件跟进（未勾选不可进入主动开发序列）'}</span>
                </label>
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
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="font-medium text-ink">
                        {l.buyerName} · {l.buyerCompany}
                      </p>
                      <p className="text-xs text-ink-muted">
                        {l.buyerEmail} · {l.sourceMethod} · Country: {l.buyerCountry} · {l.outreachConsent ? 'Opt-In' : 'No Outreach Consent'}
                      </p>
                    </div>
                    <span className="rounded-full bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
                      {l.followupSent ? (isEn ? 'Follow-up Delivered' : '已投递跟进') : isEn ? 'Inbox Synced · Follow-up Not Sent' : '已入收件箱 · 未自动外发'}
                    </span>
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
