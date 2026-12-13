'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] 设置桌面工作台：D27（26:2329）/ D18（10:1580）/ D19（10:1956）/ D28（27:2080）/ D20（10:2114）。
// 严格保留既有 <Changelog>（内含 <InquiryPreferences>）与 <LogoPreflight> 契约，不触碰其源码，空库诚实空态。

import type { EnabledAdminLocale } from '@platform/i18n'
import { type ReactNode, useState } from 'react'
import {
  getColumnSort,
  NOTIFICATION_EVENTS,
  nextSortState,
  type PermissionCell,
  pickText,
  RBAC_MATRIX,
  RBAC_ROLES,
  SETTINGS_NAV_SECTIONS,
  type SettingsSection,
  type SortState,
  VERIFICATION_STEPS,
} from '@/components/desktop/ops-model'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { DatePicker } from '@/components/ui/date-picker'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SortableHeader } from '@/components/ui/sortable-header'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { InfoPopover } from '@/components/ui/tooltip'

type MemberSortKey = 'name' | 'mail' | 'role' | 'twoFactor' | 'lastLogin'
type AuditSortKey = 'time' | 'actor' | 'action' | 'target' | 'ip'
type SettingsDrawerKind = 'company' | 'export' | 'deleteAccount' | 'invite' | 'verification' | 'quietHours' | null

const COPY = {
  'zh-CN': {
    navAria: '设置分区导航',
    crumbAria: '设置路径',
    closeDrawer: '关闭抽屉',
    // D27 公司资料（默认视图：严格遵守既有锁测文案与 DOM 边界）
    companyHeading: '公司资料',
    companySubtitle: '这些信息用于网站关于我们与报价抬头，保存前须由有权限的成员核对。',
    editProfileBtn: '编辑资料',
    basicCardTitle: '基本信息',
    fieldCnName: '公司中文名',
    fieldEnName: '公司英文名',
    fieldFounded: '成立年份',
    fieldTeamSize: '员工人数',
    fieldAddress: '工厂地址',
    fieldContact: '对外联络',
    fieldPhone: '对外电话',
    fieldTimezone: '时区',
    marketCardTitle: '主营与市场',
    fieldMainProducts: '主营产品',
    fieldTargetMarkets: '目标市场',
    logoCardTitle: 'Logo 与名片',
    logoCardNote: '检查品牌标志像素规格及浅色、深色与站点图标派生记录。',
    accountCardTitle: '数据与账户',
    exportAllBtn: '导出全部数据（CSV / JSON）',
    deleteAccountBtn: '删除公司账户',
    deleteAccountHint: '删除后 90 天内可恢复，之后彻底删除并出具删除证明。只有所有者可操作。',
    // 品牌分区
    brandHeading: '品牌与视觉规范',
    brandSubtitle: '管理站点品牌标志、主题令牌与字体选择，确保对外页面一致呈现。',
    brandThemeLabel: '界面令牌版本',
    brandThemeValue: 'Tokens v2（浅色基线）',
    brandTypeLabel: '字号阶梯',
    brandTypeValue: '7 档语义字号体系',
    // D18 成员与权限
    membersHeading: '成员（0 / 10）',
    inviteMemberBtn: '邀请成员',
    membersCaption: '团队成员与角色表',
    membersRegionAria: '团队成员表',
    colMember: '成员',
    colMail: '邮箱',
    colRole: '角色',
    colTwoFactor: '两步验证',
    colLastLogin: '最近登录',
    colAction: '操作',
    membersEmpty: '当前仅显示已核验会话边界，暂无成员名录记录。',
    rbacHeading: '角色权限一览',
    rbacSpecTag: '共用规范 5.2',
    rbacCaption: '六类角色权限矩阵',
    rbacRegionAria: '角色权限一览矩阵',
    colResourceAction: '资源与动作',
    permAllow: '✓',
    permReadonly: '只读',
    permGrantable: '可授权',
    permNone: '—',
    rbacNotesTitle: '权限分层说明',
    rbacNoteOwnerQ: '所有者与管理员的边界是什么？',
    rbacNoteOwnerA: '账户删除与退款仅限所有者或财务角色按职责执行，管理员不可替代所有者删除企业账户。',
    rbacNoteGrantQ: '“可授权”项如何生效？',
    rbacNoteGrantA: '编辑发布站点、业务直接发报价等动作默认需复核，须由所有者或管理员显式授权后方可放开。',
    // D19 企业验证
    verificationStatusTitle: '企业验证状态',
    verificationStepperAria: '企业验证流程进度',
    verificationNotice: '当前尚未提交企业验证材料。T1 通过后可配置自定义域名并按授权自动发帖；在线收款须支付机构另行审核至 T2。',
    verificationMaterialsTitle: '提交材料',
    matCompany: '公司名称（与执照一致）',
    matCreditCode: '统一社会信用代码',
    matLicense: '营业执照',
    matLegalId: '法定代表人身份证明',
    matLegalIdNote: '加密存储，仅审核员可见',
    matEmpty: '未提交',
    resubmitBtn: '提交审核材料',
    saveDraftBtn: '保存草稿',
    // D28 通知
    notifyHeading: '通知设置',
    notifySubtitle: '选择每类事件用什么渠道提醒你。免打扰时段内只有“紧急”类会打扰你。',
    notifyMatrixTitle: '事件与渠道',
    viewDeliveryBtn: '查看送达记录',
    notifyCaption: '事件与通知渠道配置表',
    notifyRegionAria: '事件与渠道矩阵表',
    colEvent: '事件',
    colInApp: '站内',
    colEmail: '邮件',
    colSms: '短信',
    colSocialMsg: '微信 / WhatsApp',
    urgentTag: '紧急',
    unconfigured: '未配置',
    quietCardTitle: '免打扰',
    quietStart: '开始',
    quietEnd: '结束',
    quietZone: '时区',
    quietUnset: '未设置',
    quietConfigBtn: '配置免打扰',
    quietUrgentNote: '紧急类（余额为零导致自动任务暂停、异地登录、支付争议）不受免打扰限制。',
    // D20 审计日志
    auditHeading: '审计日志（保留不少于 24 个月）',
    auditExportBtn: '导出',
    auditDateAria: '按日期筛选审计日志',
    auditDatePlaceholder: '筛选日期',
    auditCaption: '系统与成员操作审计日志',
    auditRegionAria: '审计日志表',
    colTime: '时间',
    colActor: '操作人',
    colAuditAction: '动作',
    colTarget: '对象',
    colIp: '来源 IP',
    auditEmpty: '暂无审计日志记录。关键操作将自动留存不少于 24 个月并支持按范围导出。',
    // 数据导出 & 安全
    exportHeading: '数据导出与账户留存',
    exportSubtitle: '随时导出企业业务数据，保留完整可迁移性。',
    exportFormatLabel: '支持导出格式',
    exportFormatValue: 'CSV / JSON 结构化归档',
    exportJobsLabel: '历史导出任务',
    exportJobsValue: '0 条',
    securityHeading: '安全（两步验证）',
    securitySubtitle: '保护企业账户与高敏操作，降低异地登录风险。',
    secTwoFactorLabel: '两步验证（TOTP）',
    secTwoFactorValue: '未开启',
    secAlertLabel: '异地登录告警',
    secAlertValue: '默认强制开启（不受免打扰限制）',
    secPolicyQ: '哪些操作强制二次确认？',
    secPolicyA: '签署常设自动化授权、修改收款信息、发起退款及删除企业账户均要求明确二次确认并记录审计日志。',
    // 抽屉文案
    drawerCompanyTitle: '编辑公司资料',
    drawerCompanyDesc: '公司中文名、英文名与工厂地址同步用于站点关于我们与报价抬头，须完成后端写入接口接入后提交。',
    drawerExportTitle: '导出全部数据（CSV / JSON）',
    drawerExportDesc: '将打包产品、事实账本、客户记录与审计摘要；完成后生成一次性下载包。',
    drawerDeleteTitle: '删除公司账户',
    drawerDeleteDesc: '仅所有者可执行。提交后进入 90 天可恢复保护期，期满彻底擦除并出具删除证明。',
    drawerInviteTitle: '邀请成员',
    drawerInviteDesc: '向企业成员发出角色邀请，支持所有者、管理员、编辑、业务、财务与只读 6 类角色。',
    drawerVerifyTitle: '提交企业验证材料',
    drawerVerifyDesc: '支持 T1 主体核验材料提交；证照文件加密落盘，仅审核员可见。',
    drawerQuietTitle: '配置免打扰时段',
    drawerQuietDesc: '设置每日免打扰起止时段与生效时区；紧急安全与余额提醒不受免打扰限制。',
    drawerFieldStatus: '当前状态',
    drawerFieldStatusVal: '只读预览（等待对应写入流程启用）',
  },
  en: {
    navAria: 'Settings sections',
    crumbAria: 'Settings breadcrumb',
    closeDrawer: 'Close drawer',
    companyHeading: 'Company Profile',
    companySubtitle: 'Used for the About Us page and quote headers; verify details with an authorized member before saving.',
    editProfileBtn: 'Edit Profile',
    basicCardTitle: 'Basic Information',
    fieldCnName: 'Chinese Name',
    fieldEnName: 'English Name',
    fieldFounded: 'Founded Year',
    fieldTeamSize: 'Team Size',
    fieldAddress: 'Factory Address',
    fieldContact: 'Public Contact',
    fieldPhone: 'Business Phone',
    fieldTimezone: 'Time Zone',
    marketCardTitle: 'Products & Markets',
    fieldMainProducts: 'Main Products',
    fieldTargetMarkets: 'Target Markets',
    logoCardTitle: 'Logo & Brand Card',
    logoCardNote: 'Inspect logo pixel dimensions and recorded light, dark, and favicon variants.',
    accountCardTitle: 'Data & Account',
    exportAllBtn: 'Export All Data (CSV / JSON)',
    deleteAccountBtn: 'Delete Company Account',
    deleteAccountHint: 'Recoverable within 90 days after deletion; permanently removed with a deletion certificate afterward. Owners only.',
    brandHeading: 'Brand & Visual Tokens',
    brandSubtitle: 'Manage brand logo preflight, design tokens, and typography consistency across your site.',
    brandThemeLabel: 'Design Token Set',
    brandThemeValue: 'Tokens v2 (Light Baseline)',
    brandTypeLabel: 'Typography Scale',
    brandTypeValue: '7-step semantic scale',
    membersHeading: 'Members (0 / 10)',
    inviteMemberBtn: 'Invite Member',
    membersCaption: 'Team members and role assignments',
    membersRegionAria: 'Team members table',
    colMember: 'Member',
    colMail: 'Email',
    colRole: 'Role',
    colTwoFactor: '2FA',
    colLastLogin: 'Last Login',
    colAction: 'Action',
    membersEmpty: 'No team directory records loaded for this workspace yet.',
    rbacHeading: 'Role Permissions Overview',
    rbacSpecTag: 'Shared Spec 5.2',
    rbacCaption: 'Six-role permission matrix',
    rbacRegionAria: 'Role permissions matrix',
    colResourceAction: 'Resource & Action',
    permAllow: '✓',
    permReadonly: 'Read-only',
    permGrantable: 'Grantable',
    permNone: '—',
    rbacNotesTitle: 'Permission Policy Notes',
    rbacNoteOwnerQ: 'How do Owner and Admin responsibilities differ?',
    rbacNoteOwnerA: 'Account deletion and refunds are restricted to Owner and Finance roles; Admins cannot delete the company account.',
    rbacNoteGrantQ: 'How do Grantable permissions work?',
    rbacNoteGrantA: 'Actions like publishing by Editors or sending quotes by Sales require explicit approval from an Owner or Admin.',
    verificationStatusTitle: 'Business Verification Status',
    verificationStepperAria: 'Verification progress',
    verificationNotice:
      'No verification documents submitted yet. T1 unlocks custom domains and granted auto-posting; online collections require T2 review by payment providers.',
    verificationMaterialsTitle: 'Verification Documents',
    matCompany: 'Legal Company Name',
    matCreditCode: 'Business Registration ID',
    matLicense: 'Business License',
    matLegalId: 'Legal Representative ID',
    matLegalIdNote: 'Encrypted at rest; reviewers only',
    matEmpty: 'Not submitted',
    resubmitBtn: 'Submit Documents',
    saveDraftBtn: 'Save Draft',
    notifyHeading: 'Notification Settings',
    notifySubtitle: 'Choose which channels alert you for each event. During quiet hours, only urgent alerts break through.',
    notifyMatrixTitle: 'Events & Channels',
    viewDeliveryBtn: 'View Delivery Logs',
    notifyCaption: 'Notification events and channels matrix',
    notifyRegionAria: 'Notification events and channels table',
    colEvent: 'Event',
    colInApp: 'In-App',
    colEmail: 'Email',
    colSms: 'SMS',
    colSocialMsg: 'WeChat / WhatsApp',
    urgentTag: 'Urgent',
    unconfigured: 'Unconfigured',
    quietCardTitle: 'Quiet Hours',
    quietStart: 'Start',
    quietEnd: 'End',
    quietZone: 'Time Zone',
    quietUnset: 'Not set',
    quietConfigBtn: 'Configure Quiet Hours',
    quietUrgentNote: 'Urgent alerts (zero-balance pause, unusual login, payment disputes) bypass quiet hours.',
    auditHeading: 'Audit Log (Retained ≥ 24 Months)',
    auditExportBtn: 'Export',
    auditDateAria: 'Filter audit log by date',
    auditDatePlaceholder: 'Filter date',
    auditCaption: 'Member and system audit log',
    auditRegionAria: 'Audit log table',
    colTime: 'Time',
    colActor: 'Actor',
    colAuditAction: 'Action',
    colTarget: 'Target',
    colIp: 'Source IP',
    auditEmpty: 'No audit log entries yet. Key actions are retained for at least 24 months and can be exported.',
    exportHeading: 'Data Export & Retention',
    exportSubtitle: 'Export your company records anytime with full portability.',
    exportFormatLabel: 'Supported Formats',
    exportFormatValue: 'CSV / JSON structured archive',
    exportJobsLabel: 'Past Export Jobs',
    exportJobsValue: '0',
    securityHeading: 'Security (Two-Factor Auth)',
    securitySubtitle: 'Protect member accounts and high-risk actions against unauthorized sign-ins.',
    secTwoFactorLabel: 'Two-Factor Auth (TOTP)',
    secTwoFactorValue: 'Off',
    secAlertLabel: 'Unusual Login Alerts',
    secAlertValue: 'Always enabled (bypasses quiet hours)',
    secPolicyQ: 'Which operations require explicit re-confirmation?',
    secPolicyA:
      'Signing automation grants, modifying payout details, issuing refunds, and deleting the company account all require confirmation and audit logging.',
    drawerCompanyTitle: 'Edit Company Profile',
    drawerCompanyDesc: 'Company names and factory details populate your About Us page and quote headers once write APIs are enabled.',
    drawerExportTitle: 'Export All Data (CSV / JSON)',
    drawerExportDesc: 'Packages products, confirmed facts, customer logs, and audit summaries into a downloadable archive.',
    drawerDeleteTitle: 'Delete Company Account',
    drawerDeleteDesc: 'Owner-only action with a 90-day recovery window, followed by permanent erasure and a deletion certificate.',
    drawerInviteTitle: 'Invite Team Member',
    drawerInviteDesc: 'Send a role invitation across Owner, Admin, Editor, Sales, Finance, or Read-only roles.',
    drawerVerifyTitle: 'Submit Verification Documents',
    drawerVerifyDesc: 'Submit T1 company registration records; files are encrypted and visible only to reviewers.',
    drawerQuietTitle: 'Configure Quiet Hours',
    drawerQuietDesc: 'Set daily quiet window and timezone; urgent security and balance alerts always bypass quiet hours.',
    drawerFieldStatus: 'Current State',
    drawerFieldStatusVal: 'Read-only preview (awaiting write endpoint connection)',
  },
} as const

export interface OpsSettingsWorkbenchProps {
  locale: EnabledAdminLocale
  title: string
  changelogSlot: ReactNode
  logoPreflightSlot: ReactNode
}

export function OpsSettingsWorkbench({ locale, title, changelogSlot, logoPreflightSlot }: OpsSettingsWorkbenchProps) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [section, setSection] = useState<SettingsSection>('company')
  const [memberSort, setMemberSort] = useState<SortState<MemberSortKey>>({ key: null, direction: 'none' })
  const [auditSort, setAuditSort] = useState<SortState<AuditSortKey>>({ key: null, direction: 'none' })
  const [auditDate, setAuditDate] = useState<string>('')
  const [drawer, setDrawer] = useState<SettingsDrawerKind>(null)

  const currentNav = SETTINGS_NAV_SECTIONS.find((item) => item.id === section) ?? SETTINGS_NAV_SECTIONS[0]
  const toggleMemberSort = (key: MemberSortKey) => setMemberSort((prev) => nextSortState(prev, key))
  const toggleAuditSort = (key: AuditSortKey) => setAuditSort((prev) => nextSortState(prev, key))

  const renderPermissionCell = (cell: PermissionCell) => {
    switch (cell) {
      case 'allow':
        return <span className="font-medium text-ok">{t.permAllow}</span>
      case 'readonly':
        return <span className="type-caption text-ink-muted">{t.permReadonly}</span>
      case 'grantable':
        return <span className="rounded-[var(--radius-pill)] bg-info-soft px-2 py-0.5 type-caption text-info">{t.permGrantable}</span>
      default:
        return <span className="text-ink-subtle">{t.permNone}</span>
    }
  }

  const drawerMeta = (() => {
    switch (drawer) {
      case 'company':
        return { title: t.drawerCompanyTitle, desc: t.drawerCompanyDesc }
      case 'export':
        return { title: t.drawerExportTitle, desc: t.drawerExportDesc }
      case 'deleteAccount':
        return { title: t.drawerDeleteTitle, desc: t.drawerDeleteDesc }
      case 'invite':
        return { title: t.drawerInviteTitle, desc: t.drawerInviteDesc }
      case 'verification':
        return { title: t.drawerVerifyTitle, desc: t.drawerVerifyDesc }
      case 'quietHours':
        return { title: t.drawerQuietTitle, desc: t.drawerQuietDesc }
      default:
        return null
    }
  })()

  return (
    <div className="space-y-5">
      {/* 顶栏：保持唯一 h1 且文案与 nav.settings 精确一致，Breadcrumb 不用 <a> 以严守既有安全锁测 */}
      <header className="space-y-2">
        <Breadcrumb aria-label={t.crumbAria}>
          <BreadcrumbList>
            <BreadcrumbItem>
              <button type="button" onClick={() => setSection('company')} className="ui-interactive rounded-[4px] font-normal text-ink-muted hover:text-ink">
                {title}
              </button>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{currentNav ? pickText(currentNav.label, locale) : title}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <h1 className="type-h1 text-ink">{title}</h1>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        {/* 左栏 220px 二级导航卡（对齐 Figma D18/D19/D20 8 项分区） */}
        <nav aria-label={t.navAria} className="h-fit rounded-[var(--radius-card)] border border-line bg-surface p-2 shadow-[var(--shadow-card)]">
          <ul className="flex flex-col gap-0.5">
            {SETTINGS_NAV_SECTIONS.map((item) => {
              const active = section === item.id
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setSection(item.id)}
                    className={
                      active
                        ? 'ui-interactive flex min-h-10 w-full items-center rounded-[var(--radius-control)] bg-brand-soft px-3 py-2 text-left type-body-strong text-brand'
                        : 'ui-interactive flex min-h-10 w-full items-center rounded-[var(--radius-control)] px-3 py-2 text-left type-body text-ink-muted hover:bg-surface-hover hover:text-ink'
                    }
                  >
                    {pickText(item.label, locale)}
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>

        {/* 右栏主工作区 */}
        <div className="min-w-0 space-y-4">
          {/* D27 公司资料（默认视图） */}
          {section === 'company' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <div className="min-w-0 flex-1 space-y-1">
                  <h2 className="type-h2 text-ink">{t.companyHeading}</h2>
                  <p className="type-body text-ink-muted">{t.companySubtitle}</p>
                </div>
                <Button type="button" onClick={() => setDrawer('company')}>
                  {t.editProfileBtn}
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
                <div className="space-y-4">
                  <section className="space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                    <h3 className="type-h3 text-ink">{t.basicCardTitle}</h3>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <DataRow label={t.fieldCnName} value="—" />
                      <DataRow label={t.fieldAddress} value="—" />
                      <DataRow label={t.fieldEnName} value="—" />
                      <DataRow label={t.fieldContact} value="—" />
                      <DataRow label={t.fieldFounded} value="—" />
                      <DataRow label={t.fieldPhone} value="—" />
                      <DataRow label={t.fieldTeamSize} value="—" />
                      <DataRow label={t.fieldTimezone} value="—" />
                    </div>
                  </section>

                  <section className="space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                    <h3 className="type-h3 text-ink">{t.marketCardTitle}</h3>
                    <div className="space-y-3">
                      <DataRow label={t.fieldMainProducts} value="—" />
                      <DataRow label={t.fieldTargetMarkets} value="—" />
                    </div>
                  </section>
                </div>

                <div className="space-y-4">
                  <section className="space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                    <h3 className="type-h3 text-ink">{t.logoCardTitle}</h3>
                    <p className="type-caption text-ink-muted">{t.logoCardNote}</p>
                    {logoPreflightSlot}
                  </section>

                  <section className="space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                    <h3 className="type-h3 text-ink">{t.accountCardTitle}</h3>
                    <div className="flex flex-col gap-2">
                      <Button type="button" variant="outline" className="w-full" onClick={() => setDrawer('export')}>
                        {t.exportAllBtn}
                      </Button>
                      <Button type="button" variant="danger" className="w-full" onClick={() => setDrawer('deleteAccount')}>
                        {t.deleteAccountBtn}
                      </Button>
                    </div>
                    <p className="type-caption text-ink-muted">{t.deleteAccountHint}</p>
                  </section>
                </div>
              </div>
            </div>
          ) : null}

          {/* 品牌分区 */}
          {section === 'brand' ? (
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="space-y-1">
                <h2 className="type-h2 text-ink">{t.brandHeading}</h2>
                <p className="type-body text-ink-muted">{t.brandSubtitle}</p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <DataRow label={t.brandThemeLabel} value={t.brandThemeValue} />
                <DataRow label={t.brandTypeLabel} value={t.brandTypeValue} />
              </div>
              <div className="pt-1">{logoPreflightSlot}</div>
            </section>
          ) : null}

          {/* D18 成员与权限 */}
          {section === 'members' ? (
            <div className="space-y-4">
              <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="type-h3 text-ink">{t.membersHeading}</h2>
                  <Button type="button" size="sm" onClick={() => setDrawer('invite')}>
                    {t.inviteMemberBtn}
                  </Button>
                </div>
                <section aria-label={t.membersRegionAria} className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
                  <table className="w-full min-w-[640px] border-collapse text-left">
                    <caption className="sr-only">{t.membersCaption}</caption>
                    <thead>
                      <tr className="border-b border-line">
                        <SortableHeader sort={getColumnSort(memberSort, 'name')} onSort={() => toggleMemberSort('name')}>
                          {t.colMember}
                        </SortableHeader>
                        <SortableHeader sort={getColumnSort(memberSort, 'mail')} onSort={() => toggleMemberSort('mail')}>
                          {t.colMail}
                        </SortableHeader>
                        <SortableHeader sort={getColumnSort(memberSort, 'role')} onSort={() => toggleMemberSort('role')}>
                          {t.colRole}
                        </SortableHeader>
                        <SortableHeader sort={getColumnSort(memberSort, 'twoFactor')} onSort={() => toggleMemberSort('twoFactor')}>
                          {t.colTwoFactor}
                        </SortableHeader>
                        <SortableHeader sort={getColumnSort(memberSort, 'lastLogin')} onSort={() => toggleMemberSort('lastLogin')}>
                          {t.colLastLogin}
                        </SortableHeader>
                        <th scope="col" className="bg-surface-muted px-3 py-2 type-body-strong text-ink-muted">
                          {t.colAction}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center type-body text-ink-muted">
                          {t.membersEmpty}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </section>
              </section>

              <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="type-h3 text-ink">{t.rbacHeading}</h2>
                    <InfoPopover triggerLabel={t.rbacNotesTitle} title={t.rbacNotesTitle} body={t.rbacNoteOwnerA} />
                  </div>
                  <span className="type-caption text-ink-muted">{t.rbacSpecTag}</span>
                </div>

                <section aria-label={t.rbacRegionAria} className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
                  <table className="w-full min-w-[680px] border-collapse text-left">
                    <caption className="sr-only">{t.rbacCaption}</caption>
                    <thead>
                      <tr className="border-b border-line bg-surface-muted">
                        <th scope="col" className="px-3 py-2.5 type-caption text-ink-muted">
                          {t.colResourceAction}
                        </th>
                        {RBAC_ROLES.map((role) => (
                          <th key={role.id} scope="col" className="px-3 py-2.5 text-center type-caption text-ink-muted">
                            {pickText(role.label, locale)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {RBAC_MATRIX.map((row) => (
                        <tr key={row.id}>
                          <th scope="row" className="px-3 py-3 type-body-strong text-ink">
                            {pickText(row.action, locale)}
                          </th>
                          {row.cells.map((cell, idx) => (
                            <td key={`${row.id}-${RBAC_ROLES[idx]?.id ?? idx}`} className="px-3 py-3 text-center type-body">
                              {renderPermissionCell(cell)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>

                <Accordion type="multiple">
                  <AccordionItem value="owner-boundary">
                    <AccordionTrigger>{t.rbacNoteOwnerQ}</AccordionTrigger>
                    <AccordionContent>{t.rbacNoteOwnerA}</AccordionContent>
                  </AccordionItem>
                  <AccordionItem value="grantable-boundary">
                    <AccordionTrigger>{t.rbacNoteGrantQ}</AccordionTrigger>
                    <AccordionContent>{t.rbacNoteGrantA}</AccordionContent>
                  </AccordionItem>
                </Accordion>
              </section>
            </div>
          ) : null}

          {/* D19 企业验证 */}
          {section === 'verification' ? (
            <div className="space-y-4">
              <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <h2 className="type-h3 text-ink">{t.verificationStatusTitle}</h2>
                <Stepper aria-label={t.verificationStepperAria}>
                  {VERIFICATION_STEPS.map((step, idx) => (
                    <StepperItem key={step.id} step={idx + 1} label={pickText(step.label, locale)} state={step.state} />
                  ))}
                </Stepper>
                <div className="rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 type-body text-warn">{t.verificationNotice}</div>
              </section>

              <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <h2 className="type-h3 text-ink">{t.verificationMaterialsTitle}</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <DataRow label={t.matCompany} value={t.matEmpty} />
                  <DataRow label={t.matLicense} value={t.matEmpty} />
                  <DataRow label={t.matCreditCode} value={t.matEmpty} />
                  <DataRow
                    label={t.matLegalId}
                    value={t.matEmpty}
                    trailing={<InfoPopover triggerLabel={t.matLegalId} title={t.matLegalId} body={t.matLegalIdNote} />}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" onClick={() => setDrawer('verification')}>
                    {t.resubmitBtn}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => setDrawer('verification')}>
                    {t.saveDraftBtn}
                  </Button>
                </div>
              </section>
            </div>
          ) : null}

          {/* D28 通知 */}
          {section === 'notifications' ? (
            <div className="space-y-4">
              <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <h2 className="type-h2 text-ink">{t.notifyHeading}</h2>
                    <p className="type-body text-ink-muted">{t.notifySubtitle}</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={() => setSection('audit')}>
                    {t.viewDeliveryBtn}
                  </Button>
                </div>

                <h3 className="type-h3 text-ink">{t.notifyMatrixTitle}</h3>
                <section aria-label={t.notifyRegionAria} className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
                  <table className="w-full min-w-[620px] border-collapse text-left">
                    <caption className="sr-only">{t.notifyCaption}</caption>
                    <thead>
                      <tr className="border-b border-line bg-surface-muted">
                        <th scope="col" className="px-3 py-2.5 type-caption text-ink-muted">
                          {t.colEvent}
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-center type-caption text-ink-muted">
                          {t.colInApp}
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-center type-caption text-ink-muted">
                          {t.colEmail}
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-center type-caption text-ink-muted">
                          {t.colSms}
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-center type-caption text-ink-muted">
                          {t.colSocialMsg}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {NOTIFICATION_EVENTS.map((evt) => (
                        <tr key={evt.id}>
                          <th scope="row" className="px-3 py-3 type-body-strong text-ink">
                            <span>{pickText(evt.label, locale)}</span>
                            {evt.urgent ? (
                              <span className="ml-2 inline-flex rounded-[var(--radius-pill)] bg-danger-soft px-2 py-0.5 type-caption text-danger">
                                {t.urgentTag}
                              </span>
                            ) : null}
                          </th>
                          <td className="px-3 py-3 text-center type-caption text-ink-subtle">{t.unconfigured}</td>
                          <td className="px-3 py-3 text-center type-caption text-ink-subtle">{t.unconfigured}</td>
                          <td className="px-3 py-3 text-center type-caption text-ink-subtle">{t.unconfigured}</td>
                          <td className="px-3 py-3 text-center type-caption text-ink-subtle">{t.unconfigured}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              </section>

              <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="type-h3 text-ink">{t.quietCardTitle}</h3>
                  <Button type="button" variant="outline" size="sm" onClick={() => setDrawer('quietHours')}>
                    {t.quietConfigBtn}
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <DataRow label={t.quietStart} value={t.quietUnset} />
                  <DataRow label={t.quietEnd} value={t.quietUnset} />
                  <DataRow label={t.quietZone} value={t.quietUnset} />
                </div>
                <p className="type-caption text-ink-muted">{t.quietUrgentNote}</p>
              </section>
            </div>
          ) : null}

          {/* D20 审计日志 */}
          {section === 'audit' ? (
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="type-h3 text-ink">{t.auditHeading}</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <DatePicker
                    value={auditDate}
                    onChange={setAuditDate}
                    aria-label={t.auditDateAria}
                    placeholder={t.auditDatePlaceholder}
                    className="w-40"
                    weekdays={locale === 'en' ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['一', '二', '三', '四', '五', '六', '日']}
                    formatMonthTitle={locale === 'en' ? (y, m) => `${y}-${String(m).padStart(2, '0')}` : (y, m) => `${y} 年 ${m} 月`}
                    prevMonthLabel={locale === 'en' ? 'Previous month' : '上个月'}
                    nextMonthLabel={locale === 'en' ? 'Next month' : '下个月'}
                  />
                  <Button type="button" variant="outline" size="sm" onClick={() => setDrawer('export')}>
                    {t.auditExportBtn}
                  </Button>
                </div>
              </div>

              <section aria-label={t.auditRegionAria} className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
                <table className="w-full min-w-[640px] border-collapse text-left">
                  <caption className="sr-only">{t.auditCaption}</caption>
                  <thead>
                    <tr className="border-b border-line">
                      <SortableHeader sort={getColumnSort(auditSort, 'time')} onSort={() => toggleAuditSort('time')}>
                        {t.colTime}
                      </SortableHeader>
                      <SortableHeader sort={getColumnSort(auditSort, 'actor')} onSort={() => toggleAuditSort('actor')}>
                        {t.colActor}
                      </SortableHeader>
                      <SortableHeader sort={getColumnSort(auditSort, 'action')} onSort={() => toggleAuditSort('action')}>
                        {t.colAuditAction}
                      </SortableHeader>
                      <SortableHeader sort={getColumnSort(auditSort, 'target')} onSort={() => toggleAuditSort('target')}>
                        {t.colTarget}
                      </SortableHeader>
                      <SortableHeader sort={getColumnSort(auditSort, 'ip')} onSort={() => toggleAuditSort('ip')}>
                        {t.colIp}
                      </SortableHeader>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center type-body text-ink-muted">
                        {t.auditEmpty}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </section>
            </section>
          ) : null}

          {/* 数据导出 */}
          {section === 'export' ? (
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="space-y-1">
                <h2 className="type-h2 text-ink">{t.exportHeading}</h2>
                <p className="type-body text-ink-muted">{t.exportSubtitle}</p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <DataRow label={t.exportFormatLabel} value={t.exportFormatValue} />
                <DataRow label={t.exportJobsLabel} value={t.exportJobsValue} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" onClick={() => setDrawer('export')}>
                  {t.exportAllBtn}
                </Button>
                <Button type="button" variant="danger" onClick={() => setDrawer('deleteAccount')}>
                  {t.deleteAccountBtn}
                </Button>
              </div>
              <p className="type-caption text-ink-muted">{t.deleteAccountHint}</p>
            </section>
          ) : null}

          {/* 安全（两步验证） */}
          {section === 'security' ? (
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="space-y-1">
                <h2 className="type-h2 text-ink">{t.securityHeading}</h2>
                <p className="type-body text-ink-muted">{t.securitySubtitle}</p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <DataRow label={t.secTwoFactorLabel} value={t.secTwoFactorValue} />
                <DataRow label={t.secAlertLabel} value={t.secAlertValue} />
              </div>
              <Accordion type="multiple">
                <AccordionItem value="reconfirm-policy">
                  <AccordionTrigger>{t.secPolicyQ}</AccordionTrigger>
                  <AccordionContent>{t.secPolicyA}</AccordionContent>
                </AccordionItem>
              </Accordion>
            </section>
          ) : null}

          {/* 原样保留挂载既有 Changelog（内部复用会话边界并包含 InquiryPreferences），切分区时不卸载重发请求 */}
          <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">{changelogSlot}</div>
        </div>
      </div>

      <Sheet open={drawer !== null} onOpenChange={(open) => !open && setDrawer(null)}>
        <SheetContent side="right" closeLabel={t.closeDrawer}>
          {drawerMeta ? (
            <>
              <SheetHeader>
                <SheetTitle>{drawerMeta.title}</SheetTitle>
                <SheetDescription>{drawerMeta.desc}</SheetDescription>
              </SheetHeader>
              <div className="mt-2 space-y-3">
                <DataRow label={t.drawerFieldStatus} value={t.drawerFieldStatusVal} />
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  )
}
