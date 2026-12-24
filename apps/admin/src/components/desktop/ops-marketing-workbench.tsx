'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] 营销桌面工作台：D12（8:1398）/ D13（9:1035）/ D14（9:1255）/ D15（9:1468）。
// 严格遵循 Tokens v2、7 档字号、MWG sortable-table/responsive-table/accessibility，空库诚实空态。

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { AutomationKillSwitchCard } from '@/app/automation/automation-kill-switch'
import { useLiveGrants } from '@/components/desktop/ops-live-grants'
import {
  AUTONOMY_LEVELS,
  getColumnSort,
  MARKETING_GATES,
  MARKETING_PLATFORMS,
  MARKETING_POST_STATUSES,
  MARKETING_TABS,
  type MarketingTab,
  nextSortState,
  PLAN_CHANNELS,
  type PlanChannelFilter,
  type PostStatusKey,
  pickText,
  type SortState,
  WEEKDAY_HEADERS,
} from '@/components/desktop/ops-model'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { DatePicker } from '@/components/ui/date-picker'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SortableHeader } from '@/components/ui/sortable-header'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { InfoPopover } from '@/components/ui/tooltip'

type GrantSortKey = 'scope' | 'channel' | 'limits' | 'signer' | 'expires' | 'status'
type MarketingDrawerKind = 'connect' | 'plan' | 'post' | 'grant' | 'stopAll' | null

const COPY = {
  'zh-CN': {
    rootCrumb: '营销',
    tabsAria: '营销功能分区',
    closeDrawer: '关闭抽屉',
    accountsHeading: '社媒账号',
    accountsSubtitle: '连接需要有权限的成员确认；本平台保存账号、范围和状态，聚合商管理授权令牌。',
    connectNew: '连接新账号',
    notConnectedBadge: '未连接',
    connectAction: '连接',
    plansHeading: '内容计划',
    plansSubtitle: '四周滚动日历：根据在售产品和季节自动排期，14 天内不重复，促销内容不超过 30%。',
    regenerateWeek: '重新生成下周',
    addContent: '新增内容',
    weekPickerAria: '选择计划起始日期',
    weekPickerPlaceholder: '选择起始日期',
    allChannels: '全部渠道',
    calendarCaption: '每周内容排期日历',
    calendarRegionAria: '内容计划七日周历',
    calendarEmptyTitle: '当前筛选下暂无排期内容',
    calendarEmptyDesc: '连接社媒账号并确认在售产品事实后，可生成四周滚动内容计划。',
    postsHeading: '帖子',
    postsSubtitle: '每条帖子发布前都要过检查闸门：事实引用、敏感词、版权音乐、平台规则。',
    pauseAutoPublish: '暂停全部自动发布',
    newPost: '新建帖子',
    postStatusTabsAria: '帖子状态筛选',
    postsEmptyTitle: '当前状态下暂无帖子',
    postsEmptyDesc: '新建帖子或由内容计划生成草稿后，将在此逐项通过 4 道发布前检查闸门。',
    gatesHeading: '发布前检查闸门',
    gateInfoTrigger: '查看闸门规则说明',
    grantsHeading: '自动化授权',
    grantsSubtitle: '全自动必须先签书面授权；授权有期限、有范围，可随时一键撤销。',
    stopAllAuto: '一键停止全部自动化',
    signNewGrant: '签署新授权',
    autonomyHeading: '当前自主等级',
    autonomyStepperAria: '自主等级进度',
    autonomyDefaultNote: '尚未签署常设授权，当前默认处于 L1 人确认模式，所有对外动作均由人工确认后执行。',
    grantsTableHeading: '已签署的授权',
    grantsTableCaption: '已签署的自动化授权列表',
    grantsRegionAria: '已签署的自动化授权表',
    colScope: '授权范围',
    colChannel: '渠道',
    colLimits: '限制',
    colSigner: '签署人',
    colExpires: '有效期',
    colStatus: '状态',
    colAction: '操作',
    grantsEmpty: '暂无已签署的自动化授权。全自动执行前须由所有者或管理员签署书面授权。',
    drawerConnectTitle: '连接社媒账号',
    drawerConnectDesc: '连接外部社媒渠道需具备管理员或所有者权限，由聚合商完成 OAuth 授权。',
    drawerPlanTitle: '新增排期内容',
    drawerPlanDesc: '排期内容需关联已确认产品事实，并自动遵守 14 天不重复与促销占比 ≤ 30% 约束。',
    drawerPostTitle: '新建帖子草稿',
    drawerPostDesc: '草稿发布前会自动运行事实引用、敏感词、版权音乐与平台规则 4 道检查闸门。',
    drawerGrantTitle: '签署常设自动化授权',
    drawerGrantDesc: '仅所有者或管理员可签署 L2 授权，必须限定渠道、频次与有效期，并可随时撤销。',
    drawerStopTitle: '一键停止全部自动化',
    drawerStopDesc: '当前生效的自动化授权为 0 条。若后续存在生效授权，此操作将立即终止所有自动发布任务。',
    drawerChannelLabel: '目标渠道',
    drawerStatusLabel: '当前状态',
    drawerStatusValue: '等待外部聚合商凭证与授权通道接入',
    drawerAuditLabel: '合规要求',
    drawerAuditValue: '所有授权、连接与撤销动作均写入 24 个月审计日志',
  },
  en: {
    rootCrumb: 'Marketing',
    tabsAria: 'Marketing sections',
    closeDrawer: 'Close drawer',
    accountsHeading: 'Social Accounts',
    accountsSubtitle: 'Connections require approval from authorized members; the platform stores scope and status while aggregators manage OAuth tokens.',
    connectNew: 'Connect Account',
    notConnectedBadge: 'Not connected',
    connectAction: 'Connect',
    plansHeading: 'Content Plan',
    plansSubtitle: '4-week rolling calendar scheduled from active products and seasons: no repeats within 14 days, promotions capped at 30%.',
    regenerateWeek: 'Regenerate Next Week',
    addContent: 'Add Content',
    weekPickerAria: 'Select plan start date',
    weekPickerPlaceholder: 'Select start date',
    allChannels: 'All Channels',
    calendarCaption: 'Weekly content schedule calendar',
    calendarRegionAria: 'Seven-day content plan calendar',
    calendarEmptyTitle: 'No scheduled items for this filter',
    calendarEmptyDesc: 'Connect a social account and confirm product facts to build a 4-week rolling content plan.',
    postsHeading: 'Posts',
    postsSubtitle: 'Every post must pass pre-publish gates before going live: fact citations, sensitive terms, licensed audio, and platform policy.',
    pauseAutoPublish: 'Pause All Auto-Publishing',
    newPost: 'New Post',
    postStatusTabsAria: 'Post status filter',
    postsEmptyTitle: 'No posts in this status',
    postsEmptyDesc: 'Drafts created manually or from the content plan will appear here after running all 4 publishing gates.',
    gatesHeading: 'Pre-Publish Gates',
    gateInfoTrigger: 'View gate policy details',
    grantsHeading: 'Automation Grants',
    grantsSubtitle: 'Full automation requires a written grant with explicit scope and expiry, revocable in one click at any time.',
    stopAllAuto: 'Stop All Automation',
    signNewGrant: 'Sign New Grant',
    autonomyHeading: 'Current Autonomy Level',
    autonomyStepperAria: 'Autonomy level progression',
    autonomyDefaultNote: 'No standing grants are signed yet. Defaulting safely to L1 Human Approval so every outbound action requires sign-off.',
    grantsTableHeading: 'Signed Grants',
    grantsTableCaption: 'Signed automation grants list',
    grantsRegionAria: 'Signed automation grants table',
    colScope: 'Scope',
    colChannel: 'Channel',
    colLimits: 'Limits',
    colSigner: 'Signed By',
    colExpires: 'Valid Until',
    colStatus: 'Status',
    colAction: 'Action',
    grantsEmpty: 'No signed automation grants yet. Owners or admins must sign a written grant before L2 automation runs.',
    drawerConnectTitle: 'Connect Social Account',
    drawerConnectDesc: 'Connecting social accounts requires Owner or Admin permissions and OAuth authorization via the aggregator.',
    drawerPlanTitle: 'Add Scheduled Content',
    drawerPlanDesc: 'Scheduled items must reference confirmed product facts and respect the 14-day no-repeat and 30% promo limits.',
    drawerPostTitle: 'Create Post Draft',
    drawerPostDesc: 'Drafts automatically run through fact citation, sensitive term, licensed audio, and platform policy gates.',
    drawerGrantTitle: 'Sign Automation Grant',
    drawerGrantDesc: 'Only Owners or Admins may sign L2 grants with explicit channel, frequency cap, and expiration date.',
    drawerStopTitle: 'Stop All Automation',
    drawerStopDesc: 'There are currently 0 active automation grants. Once active grants exist, this control halts all automated publishing immediately.',
    drawerChannelLabel: 'Target Channel',
    drawerStatusLabel: 'Current Status',
    drawerStatusValue: 'Waiting for social aggregator credentials and OAuth connection',
    drawerAuditLabel: 'Compliance Rule',
    drawerAuditValue: 'Every connect, grant, and revoke action is written to the 24-month audit log',
  },
} as const

export interface OpsMarketingWorkbenchProps {
  locale: EnabledAdminLocale
  defaultTab?: MarketingTab
  /** Show and change the workspace's stored stop switch and authorizations */
  live?: boolean
}

export function OpsMarketingWorkbench({ locale, defaultTab = 'accounts', live = false }: OpsMarketingWorkbenchProps) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [tab, setTab] = useState<MarketingTab>(defaultTab)
  useEffect(() => {
    setTab(defaultTab)
  }, [defaultTab])
  const [planDate, setPlanDate] = useState<string>('')
  const [planChannel, setPlanChannel] = useState<PlanChannelFilter>('all')
  const [postStatus, setPostStatus] = useState<PostStatusKey>('pending')
  const [grantSort, setGrantSort] = useState<SortState<GrantSortKey>>({ key: null, direction: 'none' })
  const [drawer, setDrawer] = useState<{ kind: MarketingDrawerKind; target?: string }>({ kind: null })
  const [automationPaused, setAutomationPaused] = useState(false)
  const grants = useLiveGrants(locale, live && tab === 'grants')

  const current = grants.level
  const levels = current
    ? AUTONOMY_LEVELS.map((lvl) => ({
        ...lvl,
        stepState: lvl.code === current ? ('current' as const) : lvl.code < current ? ('done' as const) : ('upcoming' as const),
      }))
    : AUTONOMY_LEVELS
  const activeTabMeta = MARKETING_TABS.find((item) => item.id === tab) ?? MARKETING_TABS[0]
  const toggleGrantSort = (key: GrantSortKey) => setGrantSort((prev) => nextSortState(prev, key))

  const drawerContent = (() => {
    switch (drawer.kind) {
      case 'connect':
        return { title: t.drawerConnectTitle, desc: t.drawerConnectDesc }
      case 'plan':
        return { title: t.drawerPlanTitle, desc: t.drawerPlanDesc }
      case 'post':
        return { title: t.drawerPostTitle, desc: t.drawerPostDesc }
      case 'grant':
        return { title: t.drawerGrantTitle, desc: t.drawerGrantDesc }
      case 'stopAll':
        return { title: t.drawerStopTitle, desc: t.drawerStopDesc }
      default:
        return null
    }
  })()

  return (
    <div className="space-y-5">
      {automationPaused ? (
        <div
          role="status"
          data-marketing-automation-paused=""
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-2.5 text-xs font-medium text-warn"
        >
          <span>
            {live
              ? locale === 'en'
                ? 'Automations paused'
                : '自动化已暂停'
              : locale === 'en'
                ? 'Automations paused (local preview · API pending)'
                : '自动化已暂停（本机预览 · 待接后端接口）'}
          </span>
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => setDrawer({ kind: 'stopAll' })}>
            {locale === 'en' ? 'Manage kill switch' : '管理总开关'}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Breadcrumb aria-label={t.rootCrumb}>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="/marketing">{t.rootCrumb}</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{activeTabMeta ? pickText(activeTabMeta.label, locale) : t.accountsHeading}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>

        <div className="max-w-full overflow-x-auto">
          <SegmentedControl
            aria-label={t.tabsAria}
            value={tab}
            onValueChange={(next) => {
              if (next === 'accounts' || next === 'plans' || next === 'posts' || next === 'grants') setTab(next)
            }}
          >
            {MARKETING_TABS.map((item) => (
              <SegmentedControlItem key={item.id} value={item.id}>
                {pickText(item.label, locale)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      </div>

      {/* D12 社媒账号 */}
      {tab === 'accounts' ? (
        <div className="space-y-5">
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h1 className="type-h1 text-ink">{t.accountsHeading}</h1>
              <p className="type-body text-ink-muted">{t.accountsSubtitle}</p>
            </div>
            <Button type="button" onClick={() => setDrawer({ kind: 'connect' })}>
              {t.connectNew}
            </Button>
          </header>

          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {MARKETING_PLATFORMS.map((platform) => {
              const name = pickText(platform.name, locale)
              return (
                <li
                  key={platform.id}
                  className="flex flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="type-h3 text-ink">{name}</h2>
                      <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-ink-subtle" />
                        {t.notConnectedBadge}
                      </span>
                    </div>
                    <p className="type-body text-ink-subtle">—</p>
                    <p className="type-caption text-ink-muted">{pickText(platform.purpose, locale)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setDrawer({ kind: 'connect', target: name })}>
                      {t.connectAction}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      {/* D13 内容计划 */}
      {tab === 'plans' ? (
        <div className="space-y-5">
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h1 className="type-h1 text-ink">{t.plansHeading}</h1>
              <p className="type-body text-ink-muted">{t.plansSubtitle}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => setDrawer({ kind: 'plan' })}>
                {t.regenerateWeek}
              </Button>
              <Button type="button" onClick={() => setDrawer({ kind: 'plan' })}>
                {t.addContent}
              </Button>
            </div>
          </header>

          <div className="flex flex-wrap items-center gap-2">
            <DatePicker
              value={planDate}
              onChange={setPlanDate}
              aria-label={t.weekPickerAria}
              placeholder={t.weekPickerPlaceholder}
              weekdays={locale === 'en' ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['一', '二', '三', '四', '五', '六', '日']}
              formatMonthTitle={locale === 'en' ? (y, m) => `${y}-${String(m).padStart(2, '0')}` : (y, m) => `${y} 年 ${m} 月`}
              prevMonthLabel={locale === 'en' ? 'Previous month' : '上个月'}
              nextMonthLabel={locale === 'en' ? 'Next month' : '下个月'}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              {PLAN_CHANNELS.map((ch) => {
                const selected = planChannel === ch
                const label = ch === 'all' ? t.allChannels : ch
                return (
                  <button
                    key={ch}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setPlanChannel(ch)}
                    className={
                      selected
                        ? 'ui-interactive inline-flex min-h-8 items-center rounded-[var(--radius-pill)] border border-ink bg-ink px-3 py-1 type-caption text-on-brand'
                        : 'ui-interactive inline-flex min-h-8 items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3 py-1 type-caption text-ink hover:bg-surface-hover'
                    }
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
            <section aria-label={t.calendarRegionAria} className="overflow-x-auto">
              <table className="w-full min-w-[700px] border-collapse text-left">
                <caption className="sr-only">{t.calendarCaption}</caption>
                <thead>
                  <tr className="border-b border-line bg-surface-muted">
                    {WEEKDAY_HEADERS.map((day) => (
                      <th key={day.en} scope="col" className="border-r border-line px-3 py-2.5 type-caption text-ink-muted last:border-r-0">
                        {pickText(day, locale)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td colSpan={7} className="px-6 py-12 text-center">
                      <p className="type-body-strong text-ink">{t.calendarEmptyTitle}</p>
                      <p className="mt-1 type-body text-ink-muted">{t.calendarEmptyDesc}</p>
                    </td>
                  </tr>
                </tbody>
              </table>
            </section>
          </div>
        </div>
      ) : null}

      {/* D14 帖子 */}
      {tab === 'posts' ? (
        <div className="space-y-5">
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h1 className="type-h1 text-ink">{t.postsHeading}</h1>
              <p className="type-body text-ink-muted">{t.postsSubtitle}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => setDrawer({ kind: 'stopAll' })}>
                {t.pauseAutoPublish}
              </Button>
              <Button type="button" onClick={() => setDrawer({ kind: 'post' })}>
                {t.newPost}
              </Button>
            </div>
          </header>

          <div role="tablist" aria-label={t.postStatusTabsAria} className="flex flex-wrap items-center gap-6 border-b border-line">
            {MARKETING_POST_STATUSES.map((status) => {
              const active = postStatus === status.id
              return (
                <button
                  key={status.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setPostStatus(status.id)}
                  className={
                    active
                      ? 'ui-interactive -mb-px inline-flex min-h-9 items-center gap-1.5 border-b-2 border-brand pb-2.5 type-body-strong text-brand'
                      : 'ui-interactive -mb-px inline-flex min-h-9 items-center gap-1.5 border-b-2 border-transparent pb-2.5 type-body text-ink-muted hover:text-ink'
                  }
                >
                  <span>{pickText(status.label, locale)}</span>
                  <span className="tabular-nums type-caption">0</span>
                </button>
              )
            })}
          </div>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-8 text-center shadow-[var(--shadow-card)]">
            <p className="type-body-strong text-ink">{t.postsEmptyTitle}</p>
            <p className="mt-1 type-body text-ink-muted">{t.postsEmptyDesc}</p>
          </section>

          <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="type-h3 text-ink">{t.gatesHeading}</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
              {MARKETING_GATES.map((gate) => {
                const title = pickText(gate.title, locale)
                const detail = pickText(gate.detail, locale)
                return (
                  <DataRow
                    key={gate.id}
                    label={title}
                    value={detail}
                    trailing={<InfoPopover triggerLabel={`${t.gateInfoTrigger}: ${title}`} title={title} body={detail} />}
                  />
                )
              })}
            </div>
          </section>
        </div>
      ) : null}

      {/* D15 自动化授权 */}
      {tab === 'grants' ? (
        <div className="space-y-5">
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h1 className="type-h1 text-ink">{t.grantsHeading}</h1>
              <p className="type-body text-ink-muted">{t.grantsSubtitle}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="danger" onClick={() => setDrawer({ kind: 'stopAll' })}>
                {t.stopAllAuto}
              </Button>
              {grants.signButton ?? (
                <Button type="button" onClick={() => setDrawer({ kind: 'grant' })}>
                  {t.signNewGrant}
                </Button>
              )}
            </div>
          </header>

          <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="type-h3 text-ink">{t.autonomyHeading}</h2>
              {grants.rows.length === 0 ? <p className="type-caption text-ink-muted">{t.autonomyDefaultNote}</p> : null}
            </div>
            <Stepper aria-label={t.autonomyStepperAria}>
              {levels.map((lvl) => (
                <StepperItem key={lvl.code} step={lvl.code} label={pickText(lvl.title, locale)} state={lvl.stepState} />
              ))}
            </Stepper>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {levels.map((lvl) => (
                <div
                  key={lvl.code}
                  className={
                    lvl.stepState === 'current'
                      ? 'space-y-1.5 rounded-[var(--radius-control)] border border-brand bg-brand-soft p-3.5'
                      : 'space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5'
                  }
                >
                  <p className={lvl.stepState === 'current' ? 'type-body-strong text-brand' : 'type-body-strong text-ink'}>{pickText(lvl.title, locale)}</p>
                  <p className="type-caption text-ink-muted">{pickText(lvl.description, locale)}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex items-center justify-between gap-2">
              <h2 className="type-h3 text-ink">{t.grantsTableHeading}</h2>
              <Link href="/marketing/accounts" className="type-caption text-brand hover:text-brand-strong">
                {t.accountsHeading}
              </Link>
            </div>
            <section aria-label={t.grantsRegionAria} className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <caption className="sr-only">{t.grantsTableCaption}</caption>
                <thead>
                  <tr className="border-b border-line">
                    <SortableHeader sort={getColumnSort(grantSort, 'scope')} onSort={() => toggleGrantSort('scope')}>
                      {t.colScope}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(grantSort, 'channel')} onSort={() => toggleGrantSort('channel')}>
                      {t.colChannel}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(grantSort, 'limits')} onSort={() => toggleGrantSort('limits')}>
                      {t.colLimits}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(grantSort, 'signer')} onSort={() => toggleGrantSort('signer')}>
                      {t.colSigner}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(grantSort, 'expires')} onSort={() => toggleGrantSort('expires')}>
                      {t.colExpires}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(grantSort, 'status')} onSort={() => toggleGrantSort('status')}>
                      {t.colStatus}
                    </SortableHeader>
                    <th scope="col" className="bg-surface-muted px-3 py-2 type-body-strong text-ink-muted">
                      {t.colAction}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {grants.rows.length ? (
                    grants.rows.map((grant) => (
                      <tr key={grant.id} data-grant-status={grant.status} className="border-b border-line last:border-b-0">
                        <td className="px-3 py-2 type-body text-ink">{grant.scopeText}</td>
                        <td className="px-3 py-2 type-body text-ink-muted">{grant.channels.join(', ')}</td>
                        <td className="px-3 py-2 type-body text-ink-muted">{grant.limits}</td>
                        <td className="px-3 py-2 type-body text-ink-muted">{grant.signer}</td>
                        <td className="px-3 py-2 type-body text-ink-muted">{grant.expires}</td>
                        <td className="px-3 py-2 type-body text-ink">{grant.statusText}</td>
                        <td className="px-3 py-2">{grant.action}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center type-body text-ink-muted">
                        {grants.error ?? t.grantsEmpty}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </section>
          </section>
        </div>
      ) : null}

      {grants.dialogs}

      <Sheet open={drawer.kind !== null} onOpenChange={(open) => !open && setDrawer({ kind: null })}>
        <SheetContent side="right" closeLabel={t.closeDrawer}>
          {drawerContent ? (
            <>
              <SheetHeader>
                <SheetTitle>{drawerContent.title}</SheetTitle>
                <SheetDescription>{drawerContent.desc}</SheetDescription>
              </SheetHeader>
              {drawer.kind === 'stopAll' ? (
                <div className="mt-2">
                  <AutomationKillSwitchCard locale={locale} onPausedChange={setAutomationPaused} live={live} />
                </div>
              ) : (
                <div className="mt-2 space-y-3">
                  {drawer.target ? <DataRow label={t.drawerChannelLabel} value={drawer.target} /> : null}
                  <DataRow label={t.drawerStatusLabel} value={t.drawerStatusValue} />
                  <DataRow label={t.drawerAuditLabel} value={t.drawerAuditValue} />
                </div>
              )}
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  )
}
