import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadF8CampaignsWorkspace } from '@/server/r3-marketing-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const CAMPAIGN_TYPE_LABELS: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = {
  NEW_PRODUCT: { zh: '新品发布', en: 'New Product' },
  TRADE_SHOW: { zh: '展会获客', en: 'Trade Show' },
  PROMOTION: { zh: '限时促销', en: 'Promotion' },
  PAID_SEARCH: { zh: '搜索竞价投放', en: 'Paid Search' },
  PAID_SOCIAL: { zh: '社媒定向推广', en: 'Paid Social' },
  TRADE_DIRECTORY: { zh: '行业名录投放', en: 'Trade Directory' },
  EMAIL_NURTURE: { zh: '邮件客户培育', en: 'Email Nurture' },
  EVENT_PROMO: { zh: '展会预热推广', en: 'Event Promo' },
}

const TEMPLATE_LABELS: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = {
  PRODUCT_LAUNCH: { zh: '新品首发落地页模板', en: 'Product Launch Template' },
  TRADE_SHOW_BOOTH: { zh: '展会展位预约模板', en: 'Trade Show Booth Template' },
  SEASONAL_PROMO: { zh: '限时促销配额模板', en: 'Seasonal Promo Template' },
}

export default async function MarketingCampaignsPage() {
  const session = await requireSession()
  const [locale, campaigns] = await Promise.all([getLocale(), loadF8CampaignsWorkspace(session)])
  const isEn = locale === 'en'

  const totalVisits = campaigns.reduce((sum, c) => sum + (c.visitsCount ?? 0), 0)
  const totalInquiries = campaigns.reduce((sum, c) => sum + c.inquiriesCount, 0)
  const totalTargetInquiries = campaigns.reduce((sum, c) => sum + c.targetInquiries, 0)
  const totalWonDeals = campaigns.reduce((sum, c) => sum + c.wonDealsCount, 0)

  return (
    <AppShell current="/marketing" title={isEn ? 'Campaigns, Asset Packs & Landing Pages' : '营销活动、素材包与投放落地页'}>
      <div className="space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-brand">
              {isEn ? 'Campaign Schedules, Asset Packs & Full-Funnel Attribution' : '新品/展会/促销活动、协同素材包与全链路 ROI 归因'}
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-ink">
              {isEn ? 'Marketing Campaigns & Landing Page Asset Packs' : '营销活动、投放素材包与效果汇总'}
            </h1>
            <p className="mt-1 text-sm text-ink-muted">
              {isEn
                ? 'Launch New Product, Trade Show, or Promotion campaigns with schedules & inquiry goals, generate a coordinated asset pack (landing page template + social posts + unified UTM parameters), and track visits, inquiries, and won deals.'
                : '创建新品、展会、促销活动，设定起止时间与询盘目标，自动生成素材包（专属落地页模板、社媒帖子组、统一 UTM 追踪参数），并按活动维度汇总访问、询盘与成交。'}
            </p>
          </div>
          <Link
            href="/marketing/content-hub"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {isEn ? 'Content Hub →' : 'B2B 内容中心 →'}
          </Link>
        </header>

        <section aria-label={isEn ? 'Campaign Performance Rollup' : '活动维度效果汇总'} className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="text-xs font-medium text-ink-muted">{isEn ? 'Campaign Landing Visits' : '活动落地页总访问'}</p>
            <p className="mt-1 text-2xl font-semibold text-ink">{totalVisits}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="text-xs font-medium text-ink-muted">{isEn ? 'Attributed Inquiries / Target' : '归因询盘数 / 目标询盘'}</p>
            <p className="mt-1 text-2xl font-semibold text-ink">
              {totalInquiries} <span className="text-sm font-normal text-ink-muted">/ {totalTargetInquiries}</span>
            </p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="text-xs font-medium text-ink-muted">{isEn ? 'Attributed Won Deals' : '活动归因成交单数'}</p>
            <p className="mt-1 text-2xl font-semibold text-ink">{totalWonDeals}</p>
          </div>
        </section>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section
            aria-labelledby="f8-campaigns-table-heading"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <h2 id="f8-campaigns-table-heading" className="text-base font-semibold text-ink">
              {isEn ? 'Campaigns, Asset Packs & Attribution Funnel' : '营销活动、协同素材包与转化漏斗台账'}
            </h2>
            {campaigns.length > 0 ? (
              <div className="mt-4 space-y-4">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[740px] text-left text-sm">
                    <thead className="border-b border-line text-xs text-ink-muted">
                      <tr>
                        <th className="pb-2 font-medium">{isEn ? 'Campaign & Template' : '活动与落地页模板'}</th>
                        <th className="pb-2 font-medium">{isEn ? 'Type & Goal' : '类型与目标'}</th>
                        <th className="pb-2 font-medium">{isEn ? 'Schedule' : '起止时间'}</th>
                        <th className="pb-2 font-medium">{isEn ? 'Visits → Inquiries → Won' : '访问 → 询盘 → 成交'}</th>
                        <th className="pb-2 pl-3 font-medium">{isEn ? 'Actions' : '操作'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {campaigns.map((c) => {
                        const typeLabel = c.campaignType
                          ? isEn
                            ? (CAMPAIGN_TYPE_LABELS[c.campaignType]?.en ?? c.campaignType)
                            : (CAMPAIGN_TYPE_LABELS[c.campaignType]?.zh ?? c.campaignType)
                          : isEn
                            ? 'Type not set'
                            : '类型未填'
                        const tplLabel = isEn ? (TEMPLATE_LABELS[c.templateKey]?.en ?? c.templateKey) : (TEMPLATE_LABELS[c.templateKey]?.zh ?? c.templateKey)
                        return (
                          <tr key={c.id}>
                            <td className="py-3 pr-3">
                              <p className="font-medium text-ink">{c.campaignName}</p>
                              <p className="text-xs text-ink-muted">
                                /lp/{c.landingSlug} · <span className="font-medium text-brand-strong">{c.status}</span>
                              </p>
                              <span className="mt-1 inline-block rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand-strong">
                                {tplLabel}
                              </span>
                            </td>
                            <td className="py-3 pr-3 text-xs text-ink-muted">
                              <p className="font-medium text-ink">
                                {typeLabel} · {c.channel}
                              </p>
                              <p>
                                {c.objective ?? (isEn ? 'Objective not set' : '目标未填')} ·{' '}
                                {isEn ? `Goal: ${c.targetInquiries} inquiries` : `目标 ${c.targetInquiries} 条询盘`}
                              </p>
                              <p>
                                {c.currency} {(c.budgetMinor / 100).toFixed(0)}
                              </p>
                            </td>
                            <td className="py-3 pr-3 text-xs text-ink-muted">
                              {c.startDate && c.endDate ? `${c.startDate} → ${c.endDate}` : isEn ? 'Schedule pending' : '待设定起止日期'}
                            </td>
                            <td className="py-3 text-xs font-medium text-ink">
                              {c.visitsCount ?? 0} → {c.inquiriesCount} → {c.wonDealsCount}
                            </td>
                            <td className="py-3 pl-3 text-xs">
                              <div className="flex flex-col items-start gap-1.5">
                                {c.status !== 'ACTIVE' ? (
                                  <form method="POST" action="/api/r3/marketing">
                                    <input type="hidden" name="action" value="publish_and_activate_campaign" />
                                    <input type="hidden" name="campaignId" value={c.id} />
                                    <input type="hidden" name="returnTo" value="/marketing/campaigns" />
                                    <button
                                      type="submit"
                                      className="ui-interactive inline-flex min-h-11 items-center whitespace-nowrap rounded-[var(--radius-control)] bg-brand px-3 text-xs font-medium text-on-brand hover:bg-brand-strong"
                                    >
                                      {isEn ? 'Publish Landing Page & Activate' : '一键发布落地页并开始投放'}
                                    </button>
                                  </form>
                                ) : (
                                  <form method="POST" action="/api/r3/marketing">
                                    <input type="hidden" name="action" value="update_campaign_status" />
                                    <input type="hidden" name="campaignId" value={c.id} />
                                    <input type="hidden" name="status" value="PAUSED" />
                                    <input type="hidden" name="returnTo" value="/marketing/campaigns" />
                                    <button
                                      type="submit"
                                      className="ui-interactive inline-flex min-h-11 items-center whitespace-nowrap rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                                    >
                                      {isEn ? 'Pause Campaign' : '暂停投放'}
                                    </button>
                                  </form>
                                )}
                                {c.landingPageId ? (
                                  <Link
                                    href={`/editor?pageId=${c.landingPageId}${c.landingLocale ? `&locale=${c.landingLocale}` : ''}`}
                                    className="font-medium text-brand underline"
                                  >
                                    {isEn ? 'Edit Landing Page' : '编辑落地页'}
                                  </Link>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="space-y-3 border-t border-line pt-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    {isEn ? 'Campaign Asset Packs (Landing Template + Unified UTM + Social Posts)' : '活动素材包明细（落地页模板 + 统一追踪链接 + 社媒帖子组）'}
                  </h3>
                  {campaigns.map((c) => (
                    <details key={`pack-${c.id}`} open className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs">
                      <summary className="cursor-pointer font-medium text-ink">
                        {c.campaignName} ·{' '}
                        <span className="text-brand-strong">
                          {isEn ? 'Unified UTM Link: ' : '统一追踪参数链接：'}
                          <code>{c.trackingUrl}</code>
                        </span>
                      </summary>
                      {c.socialBundle.length > 0 ? (
                        <div className="mt-3 grid gap-2 sm:grid-cols-3">
                          {c.socialBundle.map((post) => (
                            <div key={`${c.id}-${post.platform}`} className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                              <p className="font-semibold text-brand-strong">{post.platform}</p>
                              <p className="mt-1 whitespace-pre-line break-words text-ink-muted">{post.copy}</p>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </details>
                  ))}
                </div>
              </div>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No campaigns launched yet. Create a New Product, Trade Show, or Promotion campaign on the right.'
                  : '当前暂无营销活动。可在右侧新建新品、展会或促销活动，自动生成落地页模板、社媒帖子组与统一追踪参数。'}
              </p>
            )}
          </section>

          <section
            aria-labelledby="f8-create-campaign-heading"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <h2 id="f8-create-campaign-heading" className="text-base font-semibold text-ink">
              {isEn ? 'Create Campaign & Asset Pack' : '新建营销活动与配套素材包'}
            </h2>
            <form method="POST" action="/api/r3/marketing" aria-labelledby="f8-create-campaign-heading" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_campaign" />
              <input type="hidden" name="autoCreateLanding" value="true" />
              <input type="hidden" name="returnTo" value="/marketing/campaigns" />

              <div>
                <label htmlFor="f8-campaign-name" className="block text-xs font-medium text-ink">
                  {isEn ? 'Campaign Name' : '活动名称'}
                </label>
                <input
                  id="f8-campaign-name"
                  name="campaignName"
                  required
                  placeholder="Frankfurt Light+Building Booth & New Downlight Launch"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="f8-campaign-type" className="block text-xs font-medium text-ink">
                    {isEn ? 'Campaign Type (F8-01)' : '活动类型（新品/展会/促销）'}
                  </label>
                  <select
                    id="f8-campaign-type"
                    name="campaignType"
                    required
                    defaultValue="NEW_PRODUCT"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="NEW_PRODUCT">{isEn ? 'New Product (新品)' : '新品（新品发布）'}</option>
                    <option value="TRADE_SHOW">{isEn ? 'Trade Show (展会)' : '展会（展会邀约）'}</option>
                    <option value="PROMOTION">{isEn ? 'Promotion (促销)' : '促销（限时促销）'}</option>
                    <optgroup label={isEn ? 'Channel Ad Types' : '其他投放细分类型'}>
                      <option value="PAID_SEARCH">{isEn ? 'Paid Search' : '搜索竞价投放'}</option>
                      <option value="PAID_SOCIAL">{isEn ? 'Paid Social' : '社媒定向推广'}</option>
                      <option value="TRADE_DIRECTORY">{isEn ? 'Trade Directory' : '行业名录投放'}</option>
                      <option value="EMAIL_NURTURE">{isEn ? 'Email Nurture' : '邮件客户培育'}</option>
                      <option value="EVENT_PROMO">{isEn ? 'Event Promo' : '展会预热推广'}</option>
                    </optgroup>
                  </select>
                </div>

                <div>
                  <label htmlFor="f8-template-key" className="block text-xs font-medium text-ink">
                    {isEn ? 'Landing Template (F8-02)' : '落地页模板（F8-02）'}
                  </label>
                  <select
                    id="f8-template-key"
                    name="templateKey"
                    defaultValue="PRODUCT_LAUNCH"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="PRODUCT_LAUNCH">{isEn ? 'Product Launch Template' : '新品首发落地页模板'}</option>
                    <option value="TRADE_SHOW_BOOTH">{isEn ? 'Trade Show Booth Template' : '展会展位预约模板'}</option>
                    <option value="SEASONAL_PROMO">{isEn ? 'Seasonal Promo Template' : '限时促销配额模板'}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="f8-objective" className="block text-xs font-medium text-ink">
                    {isEn ? 'Conversion Goal' : '转化目标'}
                  </label>
                  <select
                    id="f8-objective"
                    name="objective"
                    required
                    defaultValue="RFQ_LEAD_GEN"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="RFQ_LEAD_GEN">{isEn ? 'RFQ Engineering Quote' : '工程询价（RFQ）'}</option>
                    <option value="SAMPLE_REQUEST">{isEn ? 'Sample Request' : '样品申请'}</option>
                    <option value="WHITEPAPER_DOWNLOAD">{isEn ? 'Spec / Whitepaper Lead' : '技术手册留资'}</option>
                    <option value="CATALOG_INQUIRY">{isEn ? 'Full Catalog Inquiry' : '全系目录索取'}</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="f8-target-inquiries" className="block text-xs font-medium text-ink">
                    {isEn ? 'Target Inquiries Goal' : '目标询盘数量'}
                  </label>
                  <input
                    id="f8-target-inquiries"
                    name="targetInquiries"
                    type="number"
                    min={1}
                    max={100000}
                    required
                    defaultValue={15}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="f8-start-date" className="block text-xs font-medium text-ink">
                    {isEn ? 'Start Date (Required)' : '开始日期（必填）'}
                  </label>
                  <input
                    id="f8-start-date"
                    name="startDate"
                    type="date"
                    required
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="f8-end-date" className="block text-xs font-medium text-ink">
                    {isEn ? 'End Date (Required)' : '结束日期（必填）'}
                  </label>
                  <input
                    id="f8-end-date"
                    name="endDate"
                    type="date"
                    required
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="f8-headline" className="block text-xs font-medium text-ink">
                  {isEn ? 'Landing Page Hero Headline' : '落地页首屏主标题'}
                </label>
                <input
                  id="f8-headline"
                  name="headline"
                  required
                  maxLength={90}
                  placeholder="Architectural Downlights Direct from Manufacturer"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="f8-channel" className="block text-xs font-medium text-ink">
                    {isEn ? 'Primary Channel' : '主投放渠道'}
                  </label>
                  <select
                    id="f8-channel"
                    name="channel"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="LINKEDIN_ADS">LinkedIn B2B Sponsored</option>
                    <option value="GOOGLE_ADS">Google Search Ads</option>
                    <option value="META_ADS">Meta Ads</option>
                    <option value="EMAIL_CAMPAIGN">Email Outreach</option>
                    <option value="TRADE_MEDIA">Industry Directory / Trade Media</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="f8-budget" className="block text-xs font-medium text-ink">
                    {isEn ? 'Planned Budget (USD)' : '计划预算（USD）'}
                  </label>
                  <input
                    id="f8-budget"
                    name="budgetUsd"
                    type="number"
                    min={0}
                    defaultValue={1500}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="f8-utm-source" className="block text-xs font-medium text-ink">
                    utm_source
                  </label>
                  <input
                    id="f8-utm-source"
                    name="utmSource"
                    defaultValue="linkedin"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="f8-utm-medium" className="block text-xs font-medium text-ink">
                    utm_medium
                  </label>
                  <input
                    id="f8-utm-medium"
                    name="utmMedium"
                    defaultValue="cpc"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="f8-utm-campaign" className="block text-xs font-medium text-ink">
                    utm_campaign
                  </label>
                  <input
                    id="f8-utm-campaign"
                    name="utmCampaign"
                    defaultValue="q1-product-launch"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-sm text-ink"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Generate Campaign & Asset Pack' : '创建活动并生成配套素材包'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
