import type { Permission } from '@platform/core'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { Fragment, type ReactNode } from 'react'
import { AppShell } from '@/components/app-shell'
import { EnforcementNotices } from '@/components/enforcement-notices'
import { Icon, type IconName } from '@/components/icons'
import { LowCreditsNotice } from '@/components/low-credits-notice'
import { NumberTicker } from '@/components/magicui/number-ticker'
import { MobileHomeWorklist } from '@/components/mobile/mobile-home-worklist'
import type { NavIconKey } from '@/components/nav'
import { NavIcon } from '@/components/nav-icons'
import { inquiryChannelText } from '@/lib/inquiry-channel-label'
import { merchantMoney } from '@/lib/money'
import { getDb } from '@/server/db'
import { canQueryAdminTenantBusinessData, loadAdminHomeLiveSnapshot } from '@/server/home-dashboard-pg'
import { readLowCredits } from '@/server/low-credits'
import { loadMaterialGaps } from '@/server/material-gaps'
import { memberMay, memberReads } from '@/server/member-may'
import { loadMerchantEnforcement } from '@/server/merchant-enforcement'
import { listQuotesSentBack, listQuotesToApprove } from '@/server/quote-approval'
import { requireSession } from '@/server/session'
import { liveNoindexSinceVerification } from '@/server/site-noindex'

export const dynamic = 'force-dynamic'

async function databaseStatus(): Promise<{ ok: boolean; roles: readonly string[]; db: Awaited<ReturnType<typeof getDb>> | null }> {
  try {
    const db = await getDb()
    await db.asAuth({}, (tx) => tx.query('SELECT 1'))
    return { ok: true, roles: db.roles, db }
  } catch (e) {
    console.error('[home] database check failed:', e instanceof Error ? e.message : e)
    return { ok: false, roles: [], db: null }
  }
}

const TODOS: readonly {
  key: 'unrepliedInquiries' | 'factsToConfirm' | 'postsToConfirm' | 'qaFailures' | 'expiring'
  href: string
  icon: NavIconKey | IconName
  /** Without this the list behind the tile is closed to the member, so the tile is left out */
  needs: Permission
}[] = [
  { key: 'unrepliedInquiries', href: '/inquiries', icon: 'inquiries', needs: 'inquiry.view' },
  { key: 'factsToConfirm', href: '/facts', icon: 'facts', needs: 'fact.manage' },
  { key: 'postsToConfirm', href: '/marketing/posts', icon: 'marketing', needs: 'content_plan.manage' },
  { key: 'qaFailures', href: '/site/releases', icon: 'alertTriangle', needs: 'page.edit' },
  { key: 'expiring', href: '/settings', icon: 'clock', needs: 'fact.manage' },
]

const MATERIAL_GAPS = {
  productPhotos: { href: '/assets', needs: 'product.manage', en: 'Add photos for products that have none', zh: '为没有图片的产品补充照片' },
  factoryPhotos: {
    href: '/assets',
    needs: 'product.manage',
    en: 'Upload factory photos (no factory gallery until then)',
    zh: '上传工厂实拍（在此之前网站不放工厂图集）',
  },
  certificates: {
    href: '/facts',
    needs: 'fact.manage',
    en: 'Add your certificates (no certificate wall until then)',
    zh: '补充证书（在此之前网站不放证书区块）',
  },
} as const

const STATS: readonly { key: 'statInquiries' | 'statConversion' | 'statQuoted' | 'statVisitors'; icon: NavIconKey }[] = [
  { key: 'statInquiries', icon: 'inquiries' },
  { key: 'statConversion', icon: 'analytics' },
  { key: 'statQuoted', icon: 'wallet' },
  { key: 'statVisitors', icon: 'site' },
]

const EXPANSION_MODULES: readonly {
  readonly href: string
  readonly zhTitle: string
  readonly enTitle: string
  readonly zhDesc: string
  readonly enDesc: string
  readonly needs?: Permission
}[] = [
  {
    href: '/marketing/interactions',
    zhTitle: '社媒互动收件箱',
    enTitle: 'Social Engagement Inbox',
    zhDesc: '评论私信聚合、高意向一键转询盘与自动规则',
    enDesc: 'Unified comments/DMs, lead conversion & rules',
  },
  {
    href: '/marketing/content-hub',
    needs: 'content_plan.manage',
    zhTitle: 'B2B 内容中心与白皮书',
    enTitle: 'Content Hub & Whitepapers',
    zhDesc: '技术文章、案例页、选型白皮书留资门禁与多渠道分发',
    enDesc: 'Technical articles, case studies & gated downloads',
  },
  {
    href: '/marketing/campaigns',
    needs: 'content_plan.manage',
    zhTitle: '营销活动与投放落地页',
    enTitle: 'Campaigns & Landing Pages',
    zhDesc: 'UTM 归因看板、投放专属落地页与转化成本核算',
    enDesc: 'UTM attribution, ad landing pages & ROI tracking',
  },
  {
    href: '/customers/trade-shows',
    zhTitle: '展会获客与名片跟进',
    enTitle: 'Trade Shows & Booth Leads',
    zhDesc: '展会签到页、名片批量入库与参展成本商机复盘',
    enDesc: 'Booth QR check-in, badge scan & show ROI',
  },
  {
    href: '/marketing/outreach',
    zhTitle: '合规主动开发序列',
    enTitle: 'Compliant Outbound Sequences',
    zhDesc: '老客激活与展会后续多步触达、退订与频控守卫',
    enDesc: 'Opt-in follow-up sequences with unsubscribe guard',
  },
  {
    href: '/analytics/search-performance',
    zhTitle: '搜索表现与自然词诊断',
    enTitle: 'Search Performance & SEO',
    zhDesc: 'GSC/Bing 搜索词曝光点击与低点击率页面优化建议',
    enDesc: 'Search queries, impressions, CTR & meta tuning',
  },
  {
    href: '/settings/data-api',
    zhTitle: '批量导出与开放接口',
    enTitle: 'Bulk Export & Open API',
    zhDesc: 'CSV 全量导出、API 密钥与 Webhook 事件订阅连接',
    enDesc: 'CSV exports, scoped API keys & HMAC webhooks',
  },
  {
    href: '/partners',
    zhTitle: '代理商授权',
    enTitle: 'Agency Access',
    zhDesc: '授权代理商代运营，随时撤销',
    enDesc: 'Let an agency work on your site and revoke it any time',
  },
  {
    href: '/agency',
    zhTitle: '代理商工作台',
    enTitle: 'Agency Workspace',
    zhDesc: '管理多个客户工作区、批量邀请与分润对账单',
    enDesc: 'Client workspaces, bulk invitations & revenue share statement',
  },
  {
    href: '/brands',
    zhTitle: '多品牌',
    enTitle: 'Brands',
    zhDesc: '每个品牌有自己的标志、语气和站点',
    enDesc: 'Separate logo, tone and site for each brand',
  },
]

function TodoIcon({ name }: { name: NavIconKey | IconName }) {
  return name === 'alertTriangle' || name === 'clock' ? <Icon name={name} size={16} /> : <NavIcon name={name as NavIconKey} />
}

function Card({ labelledBy, className = '', children }: { labelledBy: string; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={labelledBy} className={`rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] ${className}`}>
      {children}
    </section>
  )
}

export default async function HomePage() {
  const session = await requireSession()
  const [locale, t, status] = await Promise.all([getLocale(), getTranslations(), databaseStatus()])
  const isEn = locale === 'en'

  const liveSnapshot =
    status.ok && status.db && canQueryAdminTenantBusinessData(session, status.roles) ? await loadAdminHomeLiveSnapshot(status.db, session) : null

  // null only when the read failed
  const enforcements =
    status.db && canQueryAdminTenantBusinessData(session, status.roles)
      ? await loadMerchantEnforcement(status.db, session).then(
          (view) => view.actions,
          () => null,
        )
      : []
  const materialGaps = status.db && canQueryAdminTenantBusinessData(session, status.roles) ? await loadMaterialGaps(status.db, session) : []

  const db = status.db
  // a notice only: a read that fails leaves the page without it
  const noindexStale =
    db && canQueryAdminTenantBusinessData(session, status.roles)
      ? await (async () => db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, liveNoindexSinceVerification))().catch(() => false)
      : false

  const lowCredits =
    db && canQueryAdminTenantBusinessData(session, status.roles) && (await memberMay(session, 'wallet.manage', 'read'))
      ? await (async () => db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => readLowCredits(tx, session.tenantId)))().catch(() => null)
      : null

  // What this member can open: a tile or link to a page that would refuse them is not shown
  const may = await memberReads(session, [
    'inquiry.view',
    'inquiry.reply',
    'quote.create',
    'fact.manage',
    'product.manage',
    'page.edit',
    'social.connect',
    'content_plan.manage',
    'autopilot.grant',
  ])
  const starter = liveSnapshot?.isZeroDataTenant ? await memberMay(session, 'product.manage') : false
  // a list only: a read that fails leaves the page without it, and the quotes list still marks what waits
  const toApprove =
    db && canQueryAdminTenantBusinessData(session, status.roles)
      ? await listQuotesToApprove(db, session).catch(() => ({ items: [], total: 0 }))
      : { items: [], total: 0 }

  const sentBack = db && canQueryAdminTenantBusinessData(session, status.roles) ? await listQuotesSentBack(db, session).catch(() => []) : []

  // Until the site has been published once: the one thing to do next. An empty workspace has the starter card instead.
  const unpublishedStep =
    liveSnapshot &&
    liveSnapshot.site.liveReleaseCount === 0 &&
    liveSnapshot.site.siteStatus !== 'SUSPENDED' &&
    (liveSnapshot.site.hasDraft || !liveSnapshot.isZeroDataTenant) &&
    (await memberMay(session, 'site.publish'))
      ? liveSnapshot.site.hasDraft
        ? {
            href: '/site/releases',
            title: isEn ? 'Your website is not published yet' : '网站还没有发布',
            action: isEn ? 'Publish the website' : '发布网站',
          }
        : {
            href: '/onboarding',
            title: isEn ? 'Your website is not set up yet' : '网站还没有搭建完成',
            action: isEn ? 'Continue setup' : '继续开通',
          }
      : null
  const nextStep =
    unpublishedStep ??
    (noindexStale && liveSnapshot?.site.siteStatus !== 'SUSPENDED' && (await memberMay(session, 'site.publish'))
      ? {
          href: '/site/releases',
          title: isEn ? 'Verified, but the live website is still hidden from search engines' : '已通过核验，但线上网站仍不允许搜索引擎收录',
          action: isEn ? 'Publish again' : '重新发布',
        }
      : null)

  const statDisplay = (key: (typeof STATS)[number]['key']): { value: string; sub: string } | null => {
    if (!liveSnapshot) return null
    switch (key) {
      case 'statInquiries':
        return { value: String(liveSnapshot.stats.inquiries7d), sub: isEn ? 'Last 7 days' : '近 7 天收到' }
      case 'statConversion':
        return { value: liveSnapshot.stats.conversionPct, sub: isEn ? '7-day inquiry conversion' : '近 7 天询盘转化率' }
      case 'statQuoted':
        return { value: String(liveSnapshot.stats.quotesSentCount), sub: isEn ? 'Quotes created in workspace' : '工作台累计报价单' }
      case 'statVisitors':
        return { value: String(liveSnapshot.stats.uniqueVisitors7d), sub: isEn ? 'Recorded storefront events (7d)' : '近 7 天买家站访问事件' }
    }
  }

  return (
    <AppShell current="/" title={t('home.title')}>
      <div className="sr-only md:not-sr-only">
        <h1 className="text-2xl font-semibold">{t('home.greeting')}</h1>
        <p className="mt-1 text-sm text-ink-muted">{t('home.subtitle')}</p>
      </div>

      <EnforcementNotices locale={locale} actions={enforcements} />

      {lowCredits ? (
        <LowCreditsNotice
          state={lowCredits}
          locale={locale}
          href="/wallet"
          action={isEn ? 'Open the wallet' : '查看钱包'}
          className="mt-4 mb-4 md:mt-6 md:mb-0"
        />
      ) : null}

      {toApprove.items.length > 0 ? (
        <section
          data-quotes-to-approve=""
          aria-labelledby="quotes-to-approve-heading"
          className="mt-4 rounded-[var(--radius-card)] border border-brand bg-brand-soft/40 p-4 md:mt-6"
        >
          <h2 id="quotes-to-approve-heading" className="text-base font-semibold text-ink">
            {isEn ? 'Quotes waiting for your approval' : '等待你审批的报价'}
          </h2>
          <ul className="mt-2 divide-y divide-line">
            {toApprove.items.map((q) => (
              <li key={q.approvalId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 text-sm text-ink [overflow-wrap:anywhere]">
                  {q.requestedBy} · <span className="tabular-nums">{merchantMoney(q.totalMinor, q.currency)}</span>
                </span>
                <Link
                  href={`/quotes/editor/${q.quoteId}`}
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {isEn ? 'Approve or send back' : '批准或退回'}
                </Link>
              </li>
            ))}
          </ul>
          {toApprove.total > toApprove.items.length ? (
            <p className="mt-2 text-sm text-ink-muted">
              {isEn
                ? `The oldest ${toApprove.items.length} of ${toApprove.total} are shown.`
                : `这里只列出最早的 ${toApprove.items.length} 份，共 ${toApprove.total} 份等待审批。`}{' '}
              <Link href="/quotes?status=waiting" className="inline-flex min-h-11 items-center font-medium text-brand underline">
                {isEn ? 'See all waiting quotes' : '查看全部待审批报价'}
              </Link>
            </p>
          ) : null}
        </section>
      ) : null}

      {sentBack.length > 0 ? (
        <section
          data-quotes-sent-back=""
          aria-labelledby="quotes-sent-back-heading"
          className="mt-4 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4 md:mt-6"
        >
          <h2 id="quotes-sent-back-heading" className="text-base font-semibold text-ink">
            {isEn ? 'Quotes sent back to you' : '退回给你的报价'}
          </h2>
          <ul className="mt-2 divide-y divide-line">
            {sentBack.map((q) => (
              <li key={q.quoteId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 text-sm text-ink [overflow-wrap:anywhere]">
                  <span className="tabular-nums">{merchantMoney(q.totalMinor, q.currency)}</span> · {q.reason}
                </span>
                <Link
                  href={`/quotes/editor/${q.quoteId}`}
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {isEn ? 'Open the quote' : '打开报价'}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {nextStep ? (
        <section
          data-next-step=""
          aria-labelledby="next-step-heading"
          className="mt-4 flex flex-col gap-3 rounded-[var(--radius-card)] border border-brand bg-brand-soft/40 p-4 sm:flex-row sm:items-center sm:justify-between md:mt-6"
        >
          <h2 id="next-step-heading" className="text-base font-semibold text-ink">
            {nextStep.title}
          </h2>
          <Link
            href={nextStep.href}
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
          >
            {nextStep.action}
          </Link>
        </section>
      ) : null}

      {liveSnapshot?.isZeroDataTenant && starter ? (
        <section
          aria-labelledby="starter-guide-heading"
          className="mt-4 rounded-[var(--radius-card)] border border-brand bg-brand-soft/40 p-5 shadow-[var(--shadow-card)] md:mt-6"
        >
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="space-y-1">
              <h2 id="starter-guide-heading" className="text-base font-semibold text-ink">
                {isEn
                  ? 'Welcome! Initialize your workspace in one step'
                  : liveSnapshot.sampleFits
                    ? '新工作台已就绪：可上传自有画册，或一键载入外贸样板数据体验全链路'
                    : '新工作台已就绪：请上传自有画册'}
              </h2>
              <p className="text-sm text-ink-muted">
                {liveSnapshot.sampleFits
                  ? isEn
                    ? 'Upload your catalog PDF to extract specs, or load a sample LED downlight SKU, draft fact, and overseas RFQ inquiry.'
                    : '支持直接上传产品画册提取事实，也可一键导入 1 条工程筒灯示例产品、1 条待确认光效事实与 1 封德国采购询盘。'
                  : isEn
                    ? 'Upload your catalog PDF to extract specs.'
                    : '上传产品画册即可提取事实。'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Link
                href="/onboarding"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {isEn ? 'Upload My Catalog' : '上传自有资料建站'}
              </Link>
              {liveSnapshot.sampleFits ? (
                <form method="POST" action="/api/home/seed-starter">
                  <button
                    type="submit"
                    className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                  >
                    {isEn ? 'Load Sample SKU & RFQ' : '一键导入示例产品与询盘'}
                  </button>
                </form>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      <ul aria-label={t('nav.analytics')} className="grid grid-cols-2 gap-3 md:mt-6 md:grid-cols-4 md:gap-4">
        {STATS.map((s, i) => {
          const liveMetric = statDisplay(s.key)
          return (
            <li
              key={s.key}
              className={`rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:block md:p-5 ${i >= 2 ? 'hidden' : ''}`}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-ink-muted">{t(`home.${s.key}`)}</span>
                <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand-soft text-brand">
                  <NavIcon name={s.icon} />
                </span>
              </div>
              {liveMetric ? (
                <>
                  <p className="mt-2 text-2xl font-semibold text-ink md:text-3xl">{liveMetric.value}</p>
                  <p className="mt-1 text-xs text-ink-muted">{liveMetric.sub}</p>
                </>
              ) : (
                <>
                  <p className="mt-2 text-2xl font-semibold text-ink-subtle md:text-3xl">
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">{t('common.notConnected')}</span>
                  </p>
                  <p className="mt-1 text-xs text-ink-subtle">{t('home.statPending')}</p>
                </>
              )}
            </li>
          )
        })}
      </ul>

      <MobileHomeWorklist
        locale={locale}
        cards={(
          [
            ['inquiries', 'inquiry.view'],
            ['quotes', 'quote.create'],
            ['facts', 'fact.manage'],
            ['site', 'page.edit'],
            ['marketing', 'social.connect'],
          ] as const
        )
          .filter(([, needs]) => may(needs))
          .map(([card]) => card)}
      />

      <div className="mt-4 grid gap-4 md:mt-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card labelledBy="todo-title">
          <div className="flex items-center justify-between gap-3">
            <h2 id="todo-title" className="text-base font-semibold">
              {t('home.todoTitle')}
            </h2>
          </div>
          <ul className="mt-2 divide-y divide-line">
            {TODOS.filter((item) => may(item.needs)).map((item) => {
              const count = liveSnapshot ? liveSnapshot.todos[item.key] : undefined
              return (
                <Fragment key={item.key}>
                  <li>
                    <Link
                      // a counted to-do opens the list the number stands for
                      href={item.key === 'unrepliedInquiries' && count !== undefined ? '/inquiries?status=unreplied' : item.href}
                      className="ui-interactive -mx-2 flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] px-2 py-3 hover:bg-surface-hover"
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand-soft text-brand"
                      >
                        <TodoIcon name={item.icon} />
                      </span>
                      <span className="min-w-0 flex-1 text-sm font-medium text-ink">{t(`home.${item.key}`)}</span>
                      <span
                        className={`shrink-0 text-xs ${count !== undefined && count > 0 ? 'rounded-full bg-brand-soft px-2 py-0.5 font-semibold text-brand-strong' : 'text-ink-subtle'}`}
                      >
                        {count === undefined ? t('home.countPending') : count === 0 ? '0' : <NumberTicker value={count} />}
                      </span>
                      <Icon name="chevronRight" className="shrink-0 text-ink-subtle" />
                    </Link>
                  </li>
                  {item.key === 'unrepliedInquiries' && liveSnapshot && liveSnapshot.newBuyerMessages > 0 ? (
                    <li>
                      <Link
                        href="/inquiries?status=new-messages"
                        data-todo="new-messages"
                        className="ui-interactive -mx-2 flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] px-2 py-3 hover:bg-surface-hover"
                      >
                        <span
                          aria-hidden="true"
                          className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand-soft text-brand"
                        >
                          <TodoIcon name="inquiries" />
                        </span>
                        <span className="min-w-0 flex-1 text-sm font-medium text-ink">{isEn ? 'New buyer messages' : '买家新消息'}</span>
                        <span className="shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand-strong">
                          {liveSnapshot.newBuyerMessages}
                        </span>
                        <Icon name="chevronRight" className="shrink-0 text-ink-subtle" />
                      </Link>
                    </li>
                  ) : null}
                </Fragment>
              )
            })}
          </ul>
          {materialGaps.some((gap) => may(MATERIAL_GAPS[gap].needs)) ? (
            <div className="mt-3 border-t border-line pt-3">
              <h3 id="material-gaps-title" className="text-sm font-semibold text-ink">
                {isEn ? 'Material still missing' : '待补充的资料'}
              </h3>
              <ul aria-labelledby="material-gaps-title">
                {materialGaps
                  .filter((gap) => may(MATERIAL_GAPS[gap].needs))
                  .map((gap) => (
                    <li key={gap}>
                      <Link
                        href={MATERIAL_GAPS[gap].href}
                        className="ui-interactive -mx-2 flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] px-2 py-2 text-sm text-ink hover:bg-surface-hover"
                      >
                        <span className="min-w-0 flex-1">{isEn ? MATERIAL_GAPS[gap].en : MATERIAL_GAPS[gap].zh}</span>
                        <Icon name="chevronRight" className="shrink-0 text-ink-subtle" />
                      </Link>
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}
          <p className="mt-3 text-sm text-ink-muted">{t('home.todoEmptyHint')}</p>
        </Card>

        <div className="grid content-start gap-4">
          <Card labelledBy="automation-title">
            <div className="flex items-center justify-between gap-2">
              <h2 id="automation-title" className="text-base font-semibold">
                {t('home.automationTitle')}
              </h2>
              {may('autopilot.grant') || may('inquiry.reply') || may('content_plan.manage') ? (
                <Link href="/automation" className="text-xs font-medium text-brand hover:text-brand-strong">
                  {isEn ? 'Configure →' : '管理授权 →'}
                </Link>
              ) : null}
            </div>
            {liveSnapshot ? (
              <div className="mt-3 space-y-2 text-sm">
                <div className="flex items-center justify-between rounded-[var(--radius-control)] bg-canvas px-3 py-2">
                  <span className="text-ink-muted">{isEn ? 'Active autopilot grants' : '生效自动化授权'}</span>
                  <span className="font-medium text-ink">{liveSnapshot.automation.activeGrantsCount}</span>
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-control)] bg-canvas px-3 py-2">
                  <span className="text-ink-muted">{isEn ? 'Connected social channels' : '已绑定社媒账号'}</span>
                  <span className="font-medium text-ink">{liveSnapshot.automation.socialAccountsCount}</span>
                </div>
              </div>
            ) : (
              <p className="mt-3 text-sm text-ink-muted">{t('home.statPending')}</p>
            )}
          </Card>

          <Card labelledBy="site-title">
            <div className="flex items-center justify-between gap-2">
              <h2 id="site-title" className="text-base font-semibold">
                {t('home.siteTitle')}
              </h2>
              {may('page.edit') ? (
                <Link href="/site" className="text-xs font-medium text-brand hover:text-brand-strong">
                  {isEn ? 'Site Studio →' : '进入站点工作区 →'}
                </Link>
              ) : null}
            </div>
            {liveSnapshot ? (
              <div className="mt-3 space-y-2 text-sm">
                <div className="flex items-center justify-between rounded-[var(--radius-control)] bg-canvas px-3 py-2">
                  <span className="text-ink-muted">{isEn ? 'Release status' : '当前站点状态'}</span>
                  <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                    {liveSnapshot.site.siteStatus === 'SUSPENDED'
                      ? isEn
                        ? 'Suspended'
                        : '已停用'
                      : liveSnapshot.site.liveReleaseCount > 0
                        ? isEn
                          ? 'LIVE'
                          : '已发布上线'
                        : liveSnapshot.site.hasDraft
                          ? isEn
                            ? 'Draft, not published'
                            : '有草稿，尚未发布'
                          : isEn
                            ? 'No site draft yet'
                            : '还没有网站草稿'}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-control)] bg-canvas px-3 py-2">
                  <span className="text-ink-muted">{isEn ? 'Catalog SKUs' : '目录在册产品数'}</span>
                  <span className="font-medium text-ink">{liveSnapshot.site.productCount}</span>
                </div>
              </div>
            ) : (
              <p className="mt-3 text-sm text-ink-muted">{t('home.statPending')}</p>
            )}
          </Card>
        </div>
      </div>

      {may('inquiry.view') ? (
        <Card labelledBy="recent-title" className="mt-4 md:mt-6">
          <div className="flex items-center justify-between gap-3">
            <h2 id="recent-title" className="text-base font-semibold">
              {t('home.recentInquiries')}
            </h2>
            <Link
              href="/inquiries"
              className="ui-interactive inline-flex min-h-11 items-center gap-1 rounded-[var(--radius-control)] px-2 text-sm text-brand hover:text-brand-strong"
            >
              {t('home.openInbox')}
              <Icon name="arrowRight" size={14} />
            </Link>
          </div>
          {liveSnapshot ? (
            liveSnapshot.recentInquiries.length > 0 ? (
              <ul className="mt-3 divide-y divide-line">
                {liveSnapshot.recentInquiries.map((inq) => (
                  <li key={inq.id}>
                    <Link
                      href={`/inquiries/${inq.id}`}
                      className="ui-interactive -mx-2 flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-3 hover:bg-surface-hover"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">{inq.subject}</p>
                        <p className="mt-0.5 truncate text-xs text-ink-muted">
                          {inq.buyerName}
                          {inq.buyerCompany ? ` · ${inq.buyerCompany}` : ''}
                          {inq.buyerCountry ? ` (${inq.buyerCountry})` : ''}
                        </p>
                      </div>
                      <span className="rounded-full bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
                        {inquiryChannelText(inq.channel, isEn ? 'en' : 'zh-CN')}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-ink-muted">
                {/* The import button is only on the page of a workspace with nothing in it */}
                {liveSnapshot.isZeroDataTenant && liveSnapshot.sampleFits
                  ? isEn
                    ? 'No buyer inquiries received yet. Publish your storefront or load sample data above to test the RFQ inbox workflow.'
                    : '当前尚无新买家询盘。发布买家独立站或点击上方“一键导入示例产品与询盘”即可演练完整回复与报价闭环。'
                  : isEn
                    ? 'No buyer inquiries received yet. Publish your storefront so buyers can write to you.'
                    : '当前尚无新买家询盘。发布买家独立站后，买家即可向你发来询盘。'}
              </p>
            )
          ) : (
            <p className="mt-3 text-sm text-ink-muted">{t('home.statPending')}</p>
          )}
        </Card>
      ) : null}

      {liveSnapshot ? (
        <Card labelledBy="growth-hub-title" className="mt-4 md:mt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="growth-hub-title" className="text-base font-semibold text-ink">
                {isEn ? 'Full-Channel Growth & Open Integration Modules' : '全渠道增长、展会开发与开放连接工作区'}
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                {isEn
                  ? 'Direct access to social engagement, content hub, campaigns, trade shows, SEO & Open API.'
                  : '直达社媒互动、内容中心、投放落地页、展会获客、搜索表现、开放接口与代理商工作台。'}
              </p>
            </div>
            <Link
              href="/settings/extensions"
              className="ui-interactive inline-flex min-h-11 items-center px-2 text-xs font-medium text-brand hover:text-brand-strong"
            >
              {isEn ? 'Extension Settings →' : '高级扩展开关 →'}
            </Link>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {EXPANSION_MODULES.filter((m) => !m.needs || may(m.needs)).map((m) => (
              <Link
                key={m.href}
                href={m.href}
                className="ui-interactive flex min-h-11 flex-col justify-between rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 hover:border-brand hover:bg-surface-hover"
              >
                <span className="text-sm font-medium text-ink">{isEn ? m.enTitle : m.zhTitle}</span>
                <span className="mt-1 text-xs leading-5 text-ink-muted">{isEn ? m.enDesc : m.zhDesc}</span>
              </Link>
            ))}
          </div>
        </Card>
      ) : null}

      <details className="group mt-4 rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--radius-card)] px-5 py-4 [&::-webkit-details-marker]:hidden">
          <span className="text-sm font-medium text-ink-muted">{t('status.systemTitle')}</span>
          <span className="flex items-center gap-2">
            <span
              data-testid="db-status"
              className={status.ok ? 'rounded-full bg-ok-soft px-2 py-0.5 text-xs text-ok' : 'rounded-full bg-danger-soft px-2 py-0.5 text-xs text-danger'}
            >
              {t('status.database')} · {status.ok ? t('status.ok') : t('status.down')}
            </span>
            <Icon name="chevronRight" className="rotate-90 text-ink-subtle group-open:-rotate-90" />
          </span>
        </summary>
        <dl className="grid border-t border-line px-5 py-4 grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-y-2">
          <dt className="text-ink-muted">{t('status.roles')}</dt>
          <dd data-testid="db-roles" className="mb-2 sm:mb-0">
            {status.roles.length ? status.roles.join(', ') : t('common.none')}
          </dd>
          <dt className="text-ink-muted">{t('status.profile')}</dt>
          <dd className="mb-2 sm:mb-0">{process.env.APP_PROFILE || 'local'}</dd>
        </dl>
      </details>
    </AppShell>
  )
}
