import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadF8CampaignsWorkspace } from '@/server/r3-marketing-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function MarketingCampaignsPage() {
  const session = await requireSession()
  const [locale, campaigns] = await Promise.all([getLocale(), loadF8CampaignsWorkspace(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/marketing" title={isEn ? 'Campaigns & Ad Landing Pages' : '营销活动与投放落地页'}>
      <div className="space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-brand">{isEn ? 'Campaign Attribution & Dedicated Landing Pages' : '投放专属落地页与 UTM 全链路转化归因'}</p>
            <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Marketing Campaigns & Landing Pages' : '营销活动、投放落地页与 ROI 归因'}</h1>
            <p className="mt-1 text-sm text-ink-muted">
              {isEn
                ? 'Set the campaign type, objective and schedule, publish its landing page, then track visits, inquiries and won deals from that page.'
                : '设定活动类型、目标与起止日期，发布专属落地页后投放，并按落地页统计访问、询盘与成交。'}
            </p>
          </div>
          <Link
            href="/marketing/content-hub"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {isEn ? 'Content Hub →' : 'B2B 内容中心 →'}
          </Link>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Campaigns & Attribution Funnel' : '投放活动与转化漏斗台账'}</h2>
            {campaigns.length > 0 ? (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead className="border-b border-line text-xs text-ink-muted">
                    <tr>
                      <th className="pb-2 font-medium">{isEn ? 'Campaign / Landing Slug' : '活动与落地页路径'}</th>
                      <th className="pb-2 font-medium">{isEn ? 'Type & Objective' : '类型与目标'}</th>
                      <th className="pb-2 font-medium">{isEn ? 'Budget' : '预算'}</th>
                      <th className="pb-2 font-medium">{isEn ? 'Schedule' : '投放周期'}</th>
                      <th className="pb-2 font-medium">{isEn ? 'Visits → Inquiries → Won' : '访问 → 询盘 → 成交'}</th>
                      <th className="pb-2 pl-3 font-medium">{isEn ? 'Next Step' : '下一步'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {campaigns.map((c) => (
                      <tr key={c.id}>
                        <td className="py-3 pr-3">
                          <p className="font-medium text-ink">{c.campaignName}</p>
                          <p className="text-xs text-ink-muted">
                            /lp/{c.landingSlug} · {c.status}
                          </p>
                        </td>
                        <td className="py-3 pr-3 text-xs text-ink-muted">
                          {c.channel} ({c.campaignType ?? (isEn ? 'type not set' : '类型未填')}) · {c.objective ?? (isEn ? 'objective not set' : '目标未填')}
                        </td>
                        <td className="py-3 pr-3 text-xs font-medium text-ink">
                          {c.currency} {(c.budgetMinor / 100).toFixed(0)}
                        </td>
                        <td className="py-3 pr-3 text-xs text-ink-muted">{c.startDate && c.endDate ? `${c.startDate} → ${c.endDate}` : '—'}</td>
                        <td className="py-3 text-xs text-ink">
                          {c.visitsCount ?? (isEn ? 'Not measured' : '未统计')} → {c.inquiriesCount} → {c.wonDealsCount}
                        </td>
                        <td className="py-3 pl-3 text-xs">
                          {!c.landingPageId || c.status === 'ACTIVE' || c.landingInLiveRelease ? (
                            <form method="POST" action="/api/r3/marketing">
                              <input type="hidden" name="action" value={c.landingPageId ? 'update_campaign_status' : 'create_campaign_landing'} />
                              <input type="hidden" name="campaignId" value={c.id} />
                              {c.landingPageId ? <input type="hidden" name="status" value={c.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE'} /> : null}
                              <input type="hidden" name="returnTo" value="/marketing/campaigns" />
                              <button
                                type="submit"
                                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover whitespace-nowrap"
                              >
                                {!c.landingPageId
                                  ? isEn
                                    ? 'Create Landing Page'
                                    : '生成落地页'
                                  : c.status === 'ACTIVE'
                                    ? isEn
                                      ? 'Pause'
                                      : '暂停'
                                    : isEn
                                      ? 'Activate'
                                      : '开始投放'}
                              </button>
                            </form>
                          ) : (
                            <Link
                              href={`/editor?pageId=${c.landingPageId}${c.landingLocale ? `&locale=${c.landingLocale}` : ''}`}
                              className="font-medium text-brand underline"
                            >
                              {isEn ? 'Publish landing page' : '去发布落地页'}
                            </Link>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No campaigns launched yet. Create your first UTM-tracked campaign landing page on the right.'
                  : '当前暂无营销投放活动。可在右侧创建首个带标准 UTM 归因参数的专属投放落地页。'}
              </p>
            )}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Create Campaign & Dedicated Landing Page' : '新建营销活动与专属落地页'}</h2>
            <form method="POST" action="/api/r3/marketing" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_campaign" />
              <input type="hidden" name="returnTo" value="/marketing/campaigns" />
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Campaign Name' : '活动名称'}
                <input
                  name="campaignName"
                  required
                  placeholder="DACH Commercial LED Project Q1"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Acquisition Channel' : '投放渠道'}
                  <select
                    name="channel"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="GOOGLE_ADS">Google Search Ads</option>
                    <option value="LINKEDIN_ADS">LinkedIn B2B Sponsored</option>
                    <option value="META_ADS">Meta Ads</option>
                    <option value="TRADE_MEDIA">Industry Directory / Trade Media</option>
                  </select>
                </label>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Campaign Type' : '活动类型'}
                  <select
                    name="campaignType"
                    required
                    defaultValue=""
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="" disabled>
                      {isEn ? 'Select' : '请选择'}
                    </option>
                    <option value="PAID_SEARCH">{isEn ? 'Paid Search' : '搜索竞价投放'}</option>
                    <option value="PAID_SOCIAL">{isEn ? 'Paid Social' : '社媒定向推广'}</option>
                    <option value="TRADE_DIRECTORY">{isEn ? 'Trade Directory' : '行业名录投放'}</option>
                    <option value="EVENT_PROMO">{isEn ? 'Trade Show Promo' : '展会预热推广'}</option>
                  </select>
                </label>
              </div>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Conversion Objective' : '转化目标'}
                <select
                  name="objective"
                  required
                  defaultValue=""
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                >
                  <option value="" disabled>
                    {isEn ? 'Select' : '请选择'}
                  </option>
                  <option value="RFQ_LEAD_GEN">{isEn ? 'RFQ Engineering Quote' : '工程询价（RFQ）'}</option>
                  <option value="SAMPLE_REQUEST">{isEn ? 'Sample Request' : '样品申请'}</option>
                  <option value="WHITEPAPER_DOWNLOAD">{isEn ? 'Spec / Whitepaper Lead' : '技术手册留资'}</option>
                  <option value="CATALOG_INQUIRY">{isEn ? 'Full Catalog Inquiry' : '全系目录索取'}</option>
                </select>
              </label>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Landing Page Hero Headline' : '落地页首屏主标题'}
                <input
                  name="headline"
                  required
                  maxLength={90}
                  placeholder="Architectural Downlights Direct from Manufacturer"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-ink">
                  utm_source
                  <input
                    name="utmSource"
                    defaultValue="google"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
                <label className="block text-xs font-medium text-ink">
                  utm_campaign
                  <input
                    name="utmCampaign"
                    defaultValue="dach-led-q1"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
              </div>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Planned Budget (USD)' : '计划投放预算（USD）'}
                <input
                  name="budgetUsd"
                  type="number"
                  min="0"
                  defaultValue="1500"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Start Date (Required)' : '开始日期（必填）'}
                  <input
                    name="startDate"
                    type="date"
                    required
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'End Date (Required)' : '结束日期（必填）'}
                  <input
                    name="endDate"
                    type="date"
                    required
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
              </div>
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Save Campaign Draft & Landing Page' : '保存活动草稿与专属落地页'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
