'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] 营销桌面工作台：D12（8:1398）/ D13（9:1035）/ D14（9:1255）/ D15（9:1468）。
// 严格遵循 Tokens v2、7 档字号、MWG sortable-table/responsive-table/accessibility，空库诚实空态。

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { AutomationKillSwitchCard } from '@/app/automation/automation-kill-switch'
import { useLiveGrants } from '@/components/desktop/ops-live-grants'
import { PlanOverview, PostsOverview, useMayStopAutomation, useStoredAccounts } from '@/components/desktop/ops-marketing-live'
import { AUTONOMY_LEVELS, MARKETING_GATES, MARKETING_PLATFORMS, MARKETING_TABS, type MarketingTab, pickText } from '@/components/desktop/ops-model'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SortableHeader } from '@/components/ui/sortable-header'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { InfoPopover } from '@/components/ui/tooltip'
import { useTableSort } from '@/components/ui/use-table-sort'

type GrantRow = ReturnType<typeof useLiveGrants>['rows'][number]

const GRANT_SORT_COLUMNS = {
  scope: (row: GrantRow) => row.scopeText,
  channel: (row: GrantRow) => row.channels.join(', '),
  limits: (row: GrantRow) => row.limits,
  signer: (row: GrantRow) => row.signer,
  expires: (row: GrantRow) => row.expires,
  status: (row: GrantRow) => row.statusText,
}

const COPY = {
  'zh-CN': {
    rootCrumb: '营销',
    tabsAria: '营销功能分区',
    closeDrawer: '关闭抽屉',
    accountsHeading: '社媒账号',
    accountsSubtitle: '暂时无法连接社媒账号：本平台还没有配置发帖服务商。账号未连接前，不会发布任何帖子。',
    openPlans: '编辑内容计划',
    openPosts: '写帖子草稿',
    notConnectedBadge: '未连接',
    connectedBadge: '已连接',
    accountsForbidden: '你的角色不能查看社媒账号。请联系工作区所有者或管理员。',
    plansHeading: '内容计划',
    plansSubtitle: '这里显示已保存的发帖计划和草稿的计划日期。目前不会自动排期或发布；接入发帖服务商后，排期规则为同一产品 14 天内不重复、促销内容不超过 30%。',
    postsHeading: '帖子',
    postsSubtitle: '每条帖子发布前都要过检查闸门：事实引用、敏感词、版权音乐、平台规则。',
    pauseAutoPublish: '暂停全部自动发布',
    gatesHeading: '发布前检查闸门',
    gateInfoTrigger: '查看闸门规则说明',
    grantsHeading: '自动化授权',
    grantsSubtitle: '全自动必须先签书面授权；授权有期限、有范围，可随时一键撤销。',
    stopAllAuto: '一键停止全部自动化',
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
    drawerStopTitle: '一键停止全部自动化',
    drawerStopDesc: '暂停后，自动社媒回复和已排期的帖子都会停下。',
  },
  en: {
    rootCrumb: 'Marketing',
    tabsAria: 'Marketing sections',
    closeDrawer: 'Close drawer',
    accountsHeading: 'Social Accounts',
    accountsSubtitle:
      'Social accounts cannot be connected yet: no publishing provider is configured on this platform. Nothing is posted while no account is connected.',
    openPlans: 'Edit the content plan',
    openPosts: 'Write post drafts',
    notConnectedBadge: 'Not connected',
    connectedBadge: 'Connected',
    accountsForbidden: 'Your role cannot view social accounts. Ask a workspace owner or admin.',
    plansHeading: 'Content Plan',
    plansSubtitle:
      'The saved posting plan and planned draft dates. Nothing is scheduled or published yet; once a publishing provider is connected, a product will not repeat within 14 days and promotions stay within 30%.',
    postsHeading: 'Posts',
    postsSubtitle: 'Every post must pass pre-publish gates before going live: fact citations, sensitive terms, licensed audio, and platform policy.',
    pauseAutoPublish: 'Pause All Auto-Publishing',
    gatesHeading: 'Pre-Publish Gates',
    gateInfoTrigger: 'View gate policy details',
    grantsHeading: 'Automation Grants',
    grantsSubtitle: 'Full automation requires a written grant with explicit scope and expiry, revocable in one click at any time.',
    stopAllAuto: 'Stop All Automation',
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
    drawerStopTitle: 'Stop All Automation',
    drawerStopDesc: 'Pausing stops automatic social replies and scheduled posts.',
  },
} as const

export interface OpsMarketingWorkbenchProps {
  locale: EnabledAdminLocale
  defaultTab?: MarketingTab
  /** Show and change the workspace's stored stop switch and authorizations */
  live?: boolean
  /** False: the role cannot read social accounts, so they are not requested */
  canViewAccounts?: boolean
}

export function OpsMarketingWorkbench({ locale, defaultTab = 'accounts', live = false, canViewAccounts = true }: OpsMarketingWorkbenchProps) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [tab, setTab] = useState<MarketingTab>(defaultTab)
  useEffect(() => {
    setTab(defaultTab)
  }, [defaultTab])
  const [stopOpen, setStopOpen] = useState(false)
  const [automationPaused, setAutomationPaused] = useState(false)
  const grants = useLiveGrants(locale, live && tab === 'grants')
  const accounts = useStoredAccounts(live && canViewAccounts && tab === 'accounts')
  // Offer only what the server allows this role: stopping automation, and editing the plan and posts.
  const mayStop = useMayStopAutomation(live)
  const [contentRefused, setContentRefused] = useState(false)
  const refuseContent = useCallback(() => setContentRefused(true), [])
  const grantSort = useTableSort({ columns: GRANT_SORT_COLUMNS, rows: grants.rows })

  const current = grants.level
  const levels = current
    ? AUTONOMY_LEVELS.map((lvl) => ({
        ...lvl,
        stepState: lvl.code === current ? ('current' as const) : lvl.code < current ? ('done' as const) : ('upcoming' as const),
      }))
    : AUTONOMY_LEVELS
  const activeTabMeta = MARKETING_TABS.find((item) => item.id === tab) ?? MARKETING_TABS[0]

  return (
    <div className="space-y-5">
      {automationPaused ? (
        <div
          role="status"
          data-marketing-automation-paused=""
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-2.5 text-xs font-medium text-warn"
        >
          <span>{locale === 'en' ? 'Automations paused' : '自动化已暂停'}</span>
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => setStopOpen(true)}>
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
          </header>

          {accounts.refused || !canViewAccounts ? (
            <p role={canViewAccounts ? 'alert' : 'status'} className="type-body text-ink-muted">
              {t.accountsForbidden}
            </p>
          ) : null}
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {(accounts.refused || !canViewAccounts ? [] : MARKETING_PLATFORMS).map((platform) => {
              const name = pickText(platform.name, locale)
              const stored = (accounts.data?.accounts ?? []).filter((a) => a.platform === platform.id.toUpperCase() && a.status !== 'DISCONNECTED')
              const connected = stored.some((a) => a.status === 'ACTIVE')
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
                        {connected ? t.connectedBadge : t.notConnectedBadge}
                      </span>
                    </div>
                    <p className="type-body break-words text-ink-subtle">{stored.map((a) => a.displayName ?? '—').join(', ') || '—'}</p>
                    <p className="type-caption text-ink-muted">{pickText(platform.purpose, locale)}</p>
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
              {contentRefused ? null : (
                <Button asChild>
                  <Link href="/marketing/plans">{t.openPlans}</Link>
                </Button>
              )}
            </div>
          </header>

          <PlanOverview locale={locale} live={live} onRefused={refuseContent} />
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
              {mayStop ? (
                <Button type="button" variant="outline" onClick={() => setStopOpen(true)}>
                  {t.pauseAutoPublish}
                </Button>
              ) : null}
              {contentRefused ? null : (
                <Button asChild>
                  <Link href="/marketing/posts">{t.openPosts}</Link>
                </Button>
              )}
            </div>
          </header>

          <PostsOverview locale={locale} live={live} onRefused={refuseContent} />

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
              {mayStop ? (
                <Button type="button" variant="danger" onClick={() => setStopOpen(true)}>
                  {t.stopAllAuto}
                </Button>
              ) : null}
              {grants.signButton}
            </div>
          </header>

          <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="type-h3 text-ink">{t.autonomyHeading}</h2>
              {grants.level !== 'L2' && grants.rows.length === 0 ? <p className="type-caption text-ink-muted">{t.autonomyDefaultNote}</p> : null}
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
                    <SortableHeader sort={grantSort.dirFor('scope')} onSort={() => grantSort.toggle('scope')}>
                      {t.colScope}
                    </SortableHeader>
                    <SortableHeader sort={grantSort.dirFor('channel')} onSort={() => grantSort.toggle('channel')}>
                      {t.colChannel}
                    </SortableHeader>
                    <SortableHeader sort={grantSort.dirFor('limits')} onSort={() => grantSort.toggle('limits')}>
                      {t.colLimits}
                    </SortableHeader>
                    <SortableHeader sort={grantSort.dirFor('signer')} onSort={() => grantSort.toggle('signer')}>
                      {t.colSigner}
                    </SortableHeader>
                    <SortableHeader sort={grantSort.dirFor('expires')} onSort={() => grantSort.toggle('expires')}>
                      {t.colExpires}
                    </SortableHeader>
                    <SortableHeader sort={grantSort.dirFor('status')} onSort={() => grantSort.toggle('status')}>
                      {t.colStatus}
                    </SortableHeader>
                    <th scope="col" className="bg-surface-muted px-3 py-2 type-body-strong text-ink-muted">
                      {t.colAction}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {grants.rows.length ? (
                    grantSort.rows.map((grant) => (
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

      <Sheet open={stopOpen} onOpenChange={setStopOpen}>
        <SheetContent side="right" closeLabel={t.closeDrawer}>
          <SheetHeader>
            <SheetTitle>{t.drawerStopTitle}</SheetTitle>
            <SheetDescription>{t.drawerStopDesc}</SheetDescription>
          </SheetHeader>
          <div className="mt-2">
            <AutomationKillSwitchCard locale={locale} onPausedChange={setAutomationPaused} live={live} />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
