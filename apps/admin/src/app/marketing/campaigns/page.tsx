import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { publishReason } from '@/app/marketing/publish-blocked'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { platformName } from '@/lib/platform-names'
import { memberMay } from '@/server/member-may'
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

const CAMPAIGN_ERROR_MESSAGES: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = {
  invalid_campaign_name: {
    zh: '活动名称长度需在 2 到 120 个字符之间。',
    en: 'Campaign name must be between 2 and 120 characters.',
  },
  invalid_date_range: {
    zh: '请填写有效的开始与结束日期，且结束日期不能早于开始日期。',
    en: 'Enter valid start and end dates, with the end date on or after the start date.',
  },
  invalid_campaign_type: {
    zh: '请选择有效的活动类型（新品、展会或促销）。',
    en: 'Select a valid campaign type (New Product, Trade Show, or Promotion).',
  },
  invalid_campaign_objective: {
    zh: '请选择有效的转化目标。',
    en: 'Select a valid conversion objective.',
  },
  legal_reconsent_required: {
    zh: '发布落地页前需先接受最新生效的平台必签协议，请前往站点编辑器完成确认后再发布。',
    en: 'Accept the latest required platform legal agreements in the Site Editor before publishing the landing page live.',
  },
  site_publish_failed: {
    zh: '站点前置发布检查尚未完成，活动与落地页草稿已保存；完成站点设置后点「一键发布落地页并开始投放」即可上线。',
    en: 'Storefront pre-publish setup is not complete yet. Your campaign and landing page draft are saved — complete site setup and click Publish Landing Page.',
  },
  live_site_required: {
    zh: '还没有发布：网站有还没发布的改动，单独发布落地页会把它们一起带上线。请先发布一次网站，再点「一键发布落地页并开始投放」。',
    en: 'Not published: your site has changes that are not live yet, and they would go live with this page. Publish your site first, then click Publish Landing Page & Activate.',
  },
  site_required: {
    zh: '当前工作区尚未初始化站点，请先在站点设置中初始化站点。',
    en: 'Your workspace has not initialized a storefront site yet. Initialize your site first.',
  },
  forbidden: {
    zh: '当前成员角色不能新建活动及其落地页。请让所有者、管理员或编辑来创建。',
    en: 'Your member role cannot create campaigns and their landing pages. Ask an owner, admin or editor to create it.',
  },
  forbidden_campaign_role: {
    zh: '当前成员角色没有站点发布权限（site.publish），无法上线投放落地页。',
    en: 'Your member role does not have site.publish permission to publish and activate campaign landing pages.',
  },
  unsupported_claims: {
    zh: '活动标题或落地页文案包含未经企业事实库确认的认证、数值、折扣或交期承诺。请先在下方修改为真实客观表述，或在企业事实库确认相关依据后再发布上线。',
    en: 'Campaign copy contains certification, numeric, discount, or delivery claims not backed by confirmed merchant facts. Revise the draft copy below or confirm the backing facts before publishing live.',
  },
  certification_not_checked: {
    zh: '下面这些认证还没有经过平台核对，活动文案里不能写：请在“事实”页的证书一栏上传证书文件并送核对。',
    en: 'These certifications have not been checked yet, so campaign copy cannot claim them. Add the certificate on the Facts page and send it for checking.',
  },
  unsafe_link: {
    zh: '活动文案包含不安全的链接协议，仅允许 http、https、mailto 与 tel 链接。',
    en: 'Campaign copy contains a disallowed link scheme. Only http, https, mailto, and tel links are permitted.',
  },
  campaign_active_pause_first: {
    zh: '投放中的活动请先暂停投放，再修改活动标题与落地页草稿文案。',
    en: 'Pause an active campaign first before editing its headline or landing page draft copy.',
  },
}

type SearchParamsInput = Promise<Record<string, string | string[] | undefined>>

export default async function MarketingCampaignsPage(props?: { readonly searchParams?: SearchParamsInput }) {
  const session = await requireSession()
  const blocked = await roleGate(session, 'content', '/marketing')
  if (blocked) return blocked
  const canPublish = await memberMay(session, 'site.publish')
  const [locale, campaigns, resolvedSearch] = await Promise.all([
    getLocale(),
    loadF8CampaignsWorkspace(session),
    props?.searchParams ? props.searchParams : Promise.resolve({} as Record<string, string | string[] | undefined>),
  ])
  const isEn = locale === 'en'

  const rawError = resolvedSearch?.error
  const errorCode = typeof rawError === 'string' ? rawError.trim() : Array.isArray(rawError) ? (rawError[0] ?? '').trim() : ''
  const rawClaims = resolvedSearch?.claim
  const errorClaims = (typeof rawClaims === 'string' ? [rawClaims] : Array.isArray(rawClaims) ? rawClaims : []).map((c) => c.trim()).filter((c) => c.length > 0)
  // not a set-up problem: the publish was stopped because something was withdrawn while it ran
  const withdrawn = resolvedSearch?.withdrawn ? publishReason(resolvedSearch) : ''
  const errorBanner = errorCode
    ? (CAMPAIGN_ERROR_MESSAGES[errorCode] ?? {
        zh: `操作未完成（代码：${errorCode}），请检查输入或站点设置后重试。`,
        en: `Action could not be completed (code: ${errorCode}). Check your inputs or site setup and try again.`,
      })
    : null

  const rawNotice = resolvedSearch?.notice
  const noticeCode = typeof rawNotice === 'string' ? rawNotice.trim() : Array.isArray(rawNotice) ? (rawNotice[0] ?? '').trim() : ''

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
                ? 'Save New Product, Trade Show, or Promotion campaigns as reviewable drafts with schedules & inquiry goals, verify landing page copy against confirmed merchant facts before publishing live, and track visits, inquiries, and won deals.'
                : '创建新品、展会、促销活动草稿并设定起止时间与询盘目标，核对专属落地页与社媒素材文案符合已确认企业事实后再发布上线，并按活动维度汇总访问、询盘与成交。'}
            </p>
          </div>
          <Link
            href="/marketing/content-hub"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {isEn ? 'Content Hub →' : 'B2B 内容中心 →'}
          </Link>
        </header>

        {withdrawn ? (
          <div role="alert" className="rounded-[var(--radius-card)] border border-danger bg-danger-soft px-4 py-3 text-sm text-danger">
            <p className="wrap-anywhere">
              {isEn ? 'Your draft is saved. ' : '草稿已保存。'}
              {withdrawn}
            </p>
          </div>
        ) : errorBanner ? (
          <div role="alert" className="rounded-[var(--radius-card)] border border-danger bg-danger-soft px-4 py-3 text-sm text-danger">
            <p>{isEn ? errorBanner.en : errorBanner.zh}</p>
            {errorClaims.length > 0 ? (
              <p className="mt-1 text-xs font-medium">
                {isEn ? 'Unbacked claims detected: ' : '待核实或移除的表述：'}
                {errorClaims.join(' · ')}
              </p>
            ) : null}
          </div>
        ) : null}

        {noticeCode === 'draft_saved_publish_pending' && !withdrawn ? (
          <div role="status" className="rounded-[var(--radius-card)] border border-warning bg-warning-soft px-4 py-3 text-sm text-warning">
            {isEn
              ? 'Draft — campaign and landing page template saved. Complete storefront pre-publish setup, then click Publish Landing Page & Activate.'
              : '草稿已保存 — 活动与专属落地页模板已生成。请先完成站点发布前置设置（如必签协议或企业基础信息），再点「一键发布落地页并开始投放」上线。'}
          </div>
        ) : null}

        {noticeCode === 'draft_saved_publish_site_first' ? (
          <div role="status" className="rounded-[var(--radius-card)] border border-warning bg-warning-soft px-4 py-3 text-sm text-warning">
            {isEn
              ? 'Campaign and landing page saved as a draft. Nothing was published: your site has changes that are not live yet, and they would have gone live with this page. Publish your site first, then click Publish Landing Page & Activate.'
              : '活动与落地页已保存为草稿，没有发布任何内容：网站有还没发布的改动，单独发布落地页会把它们一起带上线。请先发布一次网站，再点「一键发布落地页并开始投放」。'}
          </div>
        ) : null}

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

        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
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
                        <th className="pb-2 font-medium">{isEn ? 'Campaign & Storefront URL' : '活动与买家站点落地页'}</th>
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
                        const isLive = c.status === 'ACTIVE' && c.landingInLiveRelease
                        return (
                          <tr key={c.id}>
                            <td className="py-3 pr-3">
                              <p className="font-medium text-ink">{c.campaignName}</p>
                              <p className="mt-0.5 break-all text-xs text-ink-muted">
                                {isLive ? (
                                  <a href={c.trackingUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-brand underline">
                                    {c.trackingUrl}
                                  </a>
                                ) : (
                                  <code>{c.trackingUrl}</code>
                                )}
                              </p>
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                <span className="inline-block rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand-strong">
                                  {tplLabel}
                                </span>
                                {isLive ? (
                                  <span className="inline-block rounded-full bg-ok-soft px-2 py-0.5 text-[11px] font-medium text-ok">
                                    {isEn ? 'ACTIVE · Live Landing Page' : '投放中 · 落地页已上线'}
                                  </span>
                                ) : c.status === 'DRAFT' ? (
                                  <span className="inline-block rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning">
                                    {c.landingPageId
                                      ? isEn
                                        ? 'Draft — click Publish Landing Page after completing site setup'
                                        : '草稿 — 完成站点发布前置设置后点右侧发布落地页'
                                      : isEn
                                        ? 'Draft — review copy & click Publish Landing Page & Activate'
                                        : '草稿 — 核对文案无误后点右侧发布落地页并开始投放'}
                                  </span>
                                ) : (
                                  <span className="inline-block rounded-full bg-canvas px-2 py-0.5 text-[11px] font-medium text-ink-muted">{c.status}</span>
                                )}
                              </div>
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
                                  canPublish ? (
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
                                    <p data-role-note="" className="text-xs text-ink-muted">
                                      {isEn
                                        ? 'Only an owner, an admin or an editor with publishing permission can do this.'
                                        : '只有所有者、管理员或获得发布授权的编辑可以执行此操作。'}
                                    </p>
                                  )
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
                                ) : (
                                  <form method="POST" action="/api/r3/marketing">
                                    <input type="hidden" name="action" value="create_campaign_landing" />
                                    <input type="hidden" name="campaignId" value={c.id} />
                                    <input type="hidden" name="returnTo" value="/marketing/campaigns" />
                                    <button
                                      type="submit"
                                      className="ui-interactive inline-flex min-h-9 items-center whitespace-nowrap rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-brand hover:bg-surface-hover"
                                    >
                                      {isEn ? 'Build Draft Landing Page' : '生成落地页草稿预览'}
                                    </button>
                                  </form>
                                )}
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
                    {isEn
                      ? 'Campaign Asset Packs (Landing Template + Full Storefront UTM + Social Posts)'
                      : '活动素材包明细（落地页模板 + 完整站点追踪链接 + 社媒帖子组）'}
                  </h3>
                  {campaigns.map((c, idx) => (
                    <details key={`pack-${c.id}`} open className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs">
                      <summary className="cursor-pointer break-all font-medium text-ink">
                        {c.campaignName} ·{' '}
                        <span className="text-brand-strong">
                          {isEn ? 'Unified UTM Link: ' : '统一追踪参数链接：'}
                          {c.status === 'ACTIVE' && c.landingInLiveRelease ? (
                            <a href={c.trackingUrl} target="_blank" rel="noopener noreferrer" className="underline">
                              <code>{c.trackingUrl}</code>
                            </a>
                          ) : (
                            <code>{c.trackingUrl}</code>
                          )}
                        </span>
                      </summary>
                      {c.status !== 'ACTIVE' ? (
                        <form
                          method="POST"
                          action="/api/r3/marketing"
                          className="mt-3 grid gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
                        >
                          <input type="hidden" name="action" value="update_campaign_draft" />
                          <input type="hidden" name="campaignId" value={c.id} />
                          <input type="hidden" name="returnTo" value="/marketing/campaigns" />
                          <div>
                            <label htmlFor={`f8-draft-headline-${idx}`} className="block text-[11px] font-medium text-ink">
                              {isEn ? 'Review Landing Headline' : '核对落地页主标题'}
                            </label>
                            <input
                              id={`f8-draft-headline-${idx}`}
                              name="headline"
                              required
                              maxLength={90}
                              defaultValue={c.headline}
                              className="mt-1 block min-h-10 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs text-ink"
                            />
                          </div>
                          <div>
                            <label htmlFor={`f8-draft-cta-${idx}`} className="block text-[11px] font-medium text-ink">
                              {isEn ? 'Review Offer / CTA Heading' : '核对转化邀约标题'}
                            </label>
                            <input
                              id={`f8-draft-cta-${idx}`}
                              name="offerCta"
                              required
                              maxLength={200}
                              defaultValue={c.offerCta}
                              className="mt-1 block min-h-10 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs text-ink"
                            />
                          </div>
                          <button
                            type="submit"
                            className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                          >
                            {isEn ? 'Save Draft Copy' : '保存文案修改'}
                          </button>
                        </form>
                      ) : null}
                      {c.socialBundle.length > 0 ? (
                        <div className="mt-3 grid gap-2 sm:grid-cols-3">
                          {c.socialBundle.map((post) => (
                            <div key={`${c.id}-${post.platform}`} className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                              <p className="font-semibold text-brand-strong">{platformName(post.platform)}</p>
                              <p className="mt-1 whitespace-pre-line wrap-anywhere text-ink-muted">{post.copy}</p>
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
                  ? 'No campaigns launched yet. Create a New Product, Trade Show, or Promotion campaign draft on the right.'
                  : '当前暂无营销活动。可在右侧新建新品、展会或促销活动草稿，核对专属落地页与社媒素材文案后再发布上线。'}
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
                    {isEn ? 'Campaign Type' : '活动类型（新品/展会/促销）'}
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
                    {isEn ? 'Landing Template' : '落地页模板'}
                  </label>
                  <select
                    id="f8-template-key"
                    name="templateKey"
                    defaultValue=""
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="">{isEn ? 'Match campaign type' : '按活动类型自动选择'}</option>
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
                {isEn ? 'Save Campaign & Asset Pack Draft' : '保存活动与素材包草稿（核对后发布）'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
