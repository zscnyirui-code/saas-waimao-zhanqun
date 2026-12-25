'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] 设置桌面工作台：D27（26:2329）/ D18（10:1580）/ D19（10:1956）/ D28（27:2080）/ D20（10:2114）。
// 严格保留既有 <Changelog>（内含 <InquiryPreferences>）与 <LogoPreflight> 契约，不触碰其源码，空库诚实空态。

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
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
import { LIVE_COPY, LiveAudit, LiveLink, LiveMembers } from '@/components/desktop/settings-live-sections'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { DatePicker } from '@/components/ui/date-picker'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SortableHeader } from '@/components/ui/sortable-header'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { InfoPopover } from '@/components/ui/tooltip'
import type { LiveSettingsHydrationSummary } from '@/server/kyb-submission'
import type { SettingsOverview } from '@/server/settings-overview'

type MemberSortKey = 'name' | 'mail' | 'role' | 'twoFactor' | 'lastLogin'
type AuditSortKey = 'time' | 'actor' | 'action' | 'target' | 'ip'
type SettingsDrawerKind = 'company' | 'export' | 'deleteAccount' | 'invite' | 'quietHours' | 'twoFactorSetup' | 'recoveryCodes' | null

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
    teamSizeReadBtn: '读取已确认',
    teamSizeReadAria: '读取已确认员工人数',
    teamSizeLoadingBtn: '读取中…',
    teamSizeReloadBtn: '重新读取',
    teamSizeReloadAria: '重新读取员工人数',
    teamSizeSignIn: '重新登录',
    teamSizeState: {
      loading: '正在读取员工人数…',
      empty: '未设置',
      login: '登录已过期，请重新登录后查看。',
      forbidden: '你无权查看已确认的员工人数。',
      unavailable: '暂时无法读取员工人数，请稍后重试。',
    },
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
    verificationNotice: 'T1 通过后可配置自定义域名并按授权自动发帖；在线收款须支付机构另行审核至 T2。',
    verificationState: {
      loading: '正在读取企业验证进度…',
      empty: '暂无企业验证记录。',
      login: '登录已过期，请重新登录后查看。',
      forbidden: '你无权查看企业验证进度。',
      unavailable: '暂时无法读取企业验证进度，请稍后重试。',
      NOT_SUBMITTED: '企业验证待提交。',
      IN_REVIEW: '企业验证审核中。',
      NEEDS_INFO: '企业验证需补件。请查看验证通知中的具体要求。',
      APPROVED: '企业验证已通过。',
      REJECTED: '企业验证未通过。请查看验证结果通知。',
    },
    retryStatus: '重试',
    verificationMaterialsTitle: '提交材料',
    matCompany: '公司名称（与执照一致）',
    matCreditCode: '统一社会信用代码',
    matLicense: '营业执照',
    matLegalId: '法定代表人身份证明',
    matLegalIdNote: '加密存储，仅审核员可见',
    matUnknown: '未提供单项进度',
    resubmitBtn: '提交审核材料',
    saveDraftBtn: '保存草稿',
    openVerificationBtn: '打开企业验证工作台',
    openKybBtn: '打开企业资质专页',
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
    secRecoveryLabel: '一次性恢复码',
    secRecoveryValue: '未生成（需先开启两步验证）',
    secEnableBtn: '开启两步验证',
    secRecoveryBtn: '查看恢复码说明',
    secPolicyQ: '哪些操作强制二次确认？',
    secPolicyA: '签署常设自动化授权、修改收款信息、发起退款及删除企业账户均要求明确二次确认并记录审计日志。',
    // 两步验证与恢复码抽屉
    drawerTwoFactorTitle: '开启两步验证（TOTP）',
    drawerTwoFactorDesc: '通过支持 TOTP 的身份验证器应用生成 6 位动态验证码，为登录与高敏操作提供双重保护。',
    drawerTwoFactorPending: '后端 TOTP 绑定与校验服务待接入。当前仅展示开启步骤与 6 位验证码格式校验预览，提交后不会伪造“已开启”状态。',
    totpStepperAria: '两步验证开启步骤',
    totpStep1: '安装验证器应用',
    totpStep2: '扫描绑定二维码',
    totpStep3: '输入 6 位动态验证码',
    totpQrLabel: '二维码与手动绑定密钥',
    totpQrValue: '待后端 TOTP 服务接入后动态下发（当前不生成假密钥）',
    totpInputLabel: '6 位动态验证码',
    totpInputHint: '请输入验证器生成的 6 位数字验证码（允许前导零）。',
    totpInputPlaceholder: '例如 012345',
    totpInputError: '请输入完整的 6 位数字验证码。',
    totpPendingResult: '验证码格式校验通过，但后端 TOTP 校验服务尚未接入，两步验证仍保持“未开启”状态。',
    totpSubmitBtn: '校验并开启两步验证',
    drawerRecoveryTitle: '恢复码管理',
    drawerRecoveryDesc: '当手机遗失或无法访问验证器应用时，可使用一次性恢复码完成身份核验。',
    drawerRecoveryPending: '后端 TOTP 与恢复码签发服务待接入。需接入服务端并完成两步验证绑定后，方可签发、下载或重置恢复码。',
    recoveryStatusLabel: '当前恢复码状态',
    recoveryStatusValue: '未生成（后端服务待接入）',
    recoveryPolicyLabel: '签发与作废规则',
    recoveryPolicyValue: '每次签发 10 组一次性恢复码，每组仅可使用一次；重新生成将立即作废旧恢复码。',
    recoveryRegenBtn: '重新生成恢复码',
    recoveryDisabledHint: '两步验证未开启且后端服务待接入，暂不可签发或重置恢复码。',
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
    teamSizeReadBtn: 'Read confirmed',
    teamSizeReadAria: 'Read confirmed team size',
    teamSizeLoadingBtn: 'Loading…',
    teamSizeReloadBtn: 'Reload',
    teamSizeReloadAria: 'Reload team size',
    teamSizeSignIn: 'Sign in',
    teamSizeState: {
      loading: 'Loading team size…',
      empty: 'Not set',
      login: 'Your session has expired. Sign in again to view this figure.',
      forbidden: 'You do not have permission to view confirmed team size.',
      unavailable: 'Could not load team size right now. Try again later.',
    },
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
    verificationNotice: 'T1 unlocks custom domains and granted auto-posting; online collections require T2 review by payment providers.',
    verificationState: {
      loading: 'Loading business verification status…',
      empty: 'No business verification record.',
      login: 'Your session has expired. Sign in again to check your status.',
      forbidden: 'You do not have permission to view business verification status.',
      unavailable: 'Could not load business verification status. Try again later.',
      NOT_SUBMITTED: 'Business verification is pending submission.',
      IN_REVIEW: 'Business verification is under review.',
      NEEDS_INFO: 'More information is needed. Check the verification notice for details.',
      APPROVED: 'Business verification approved.',
      REJECTED: 'Business verification was not approved. Check the decision notice for details.',
    },
    retryStatus: 'Retry',
    verificationMaterialsTitle: 'Verification Documents',
    matCompany: 'Legal Company Name',
    matCreditCode: 'Business Registration ID',
    matLicense: 'Business License',
    matLegalId: 'Legal Representative ID',
    matLegalIdNote: 'Encrypted at rest; reviewers only',
    matUnknown: 'Individual status unavailable',
    resubmitBtn: 'Submit Documents',
    saveDraftBtn: 'Save Draft',
    openVerificationBtn: 'Open Verification Workspace',
    openKybBtn: 'Open KYB Portal',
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
    secRecoveryLabel: 'One-Time Recovery Codes',
    secRecoveryValue: 'Not generated (enable 2FA first)',
    secEnableBtn: 'Set Up Two-Factor Auth',
    secRecoveryBtn: 'Recovery Codes',
    secPolicyQ: 'Which operations require explicit re-confirmation?',
    secPolicyA:
      'Signing automation grants, modifying payout details, issuing refunds, and deleting the company account all require confirmation and audit logging.',
    drawerTwoFactorTitle: 'Set Up Two-Factor Auth (TOTP)',
    drawerTwoFactorDesc: 'Generate 6-digit one-time codes with a TOTP authenticator app to protect sign-ins and sensitive actions.',
    drawerTwoFactorPending:
      'Backend TOTP enrollment and verification service is not connected yet. You can preview the setup steps and 6-digit code format validation below; submitting will not fabricate an enabled state.',
    totpStepperAria: 'Two-factor authentication setup steps',
    totpStep1: 'Install authenticator app',
    totpStep2: 'Scan enrollment QR code',
    totpStep3: 'Enter 6-digit code',
    totpQrLabel: 'QR Code & Manual Setup Key',
    totpQrValue: 'Issued dynamically once the backend TOTP service connects (no fake secret generated)',
    totpInputLabel: '6-digit verification code',
    totpInputHint: 'Enter the 6-digit numeric code from your authenticator app (leading zeros allowed).',
    totpInputPlaceholder: 'e.g. 012345',
    totpInputError: 'Please enter a complete 6-digit numeric verification code.',
    totpPendingResult: 'Code format is valid, but the backend TOTP verification service is not connected yet. Two-factor authentication remains Off.',
    totpSubmitBtn: 'Verify & Enable 2FA',
    drawerRecoveryTitle: 'Recovery Codes',
    drawerRecoveryDesc: 'Use one-time recovery codes to verify your identity if you lose access to your authenticator app.',
    drawerRecoveryPending:
      'Backend TOTP and recovery code issuance service is not connected yet. Recovery codes can only be issued, downloaded, or rotated after 2FA enrollment connects.',
    recoveryStatusLabel: 'Recovery Code Status',
    recoveryStatusValue: 'Not generated (backend service pending)',
    recoveryPolicyLabel: 'Issuance & Rotation Policy',
    recoveryPolicyValue: '10 single-use recovery codes are issued per batch; regenerating immediately invalidates all previous codes.',
    recoveryRegenBtn: 'Regenerate Recovery Codes',
    recoveryDisabledHint: 'Unavailable while 2FA is Off and the backend service is pending connection.',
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
  verificationScope: string
  /** Stored values read on the server. Without them each tab keeps its empty view. */
  overview?: SettingsOverview
  /** Optional server-hydrated tenant / company_profile / kyb_case summary when PostgreSQL is configured. */
  liveHydration?: LiveSettingsHydrationSummary | null
}

export function OpsSettingsWorkbench({
  locale,
  title,
  changelogSlot,
  logoPreflightSlot,
  verificationScope,
  overview,
  liveHydration,
}: OpsSettingsWorkbenchProps) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const live = LIVE_COPY[locale]
  const companyFallback = liveHydration?.companyFallback
  const company = overview?.company
    ? {
        ...overview.company,
        nameZh: overview.company.nameZh || companyFallback?.nameZh || '',
        nameEn: overview.company.nameEn || companyFallback?.nameEn || liveHydration?.kyb?.legalName || '',
        address: overview.company.address || companyFallback?.address || '',
        timeZone: overview.company.timeZone || companyFallback?.timeZone || 'UTC',
      }
    : companyFallback
      ? {
          nameZh: companyFallback.nameZh,
          nameEn: companyFallback.nameEn || liveHydration?.kyb?.legalName || '',
          address: companyFallback.address,
          email: '',
          phone: '',
          founded: '',
          timeZone: companyFallback.timeZone,
          products: '',
          markets: [] as string[],
        }
      : null
  const twoFactor = overview?.twoFactor
  const stored = (value: string | undefined) => (company ? value || live.notSet : '—')
  const [section, setSection] = useState<SettingsSection>('company')
  const [memberSort, setMemberSort] = useState<SortState<MemberSortKey>>({ key: null, direction: 'none' })
  const [auditSort, setAuditSort] = useState<SortState<AuditSortKey>>({ key: null, direction: 'none' })
  const [auditDate, setAuditDate] = useState<string>('')
  const [drawer, setDrawer] = useState<SettingsDrawerKind>(null)
  const [totpCode, setTotpCode] = useState<string>('')
  const [totpTouched, setTotpTouched] = useState<boolean>(false)
  const [totpPendingNotice, setTotpPendingNotice] = useState<boolean>(false)
  const totpInputRef = useRef<HTMLInputElement>(null)
  const totpInputId = useId()
  const totpHintId = `${totpInputId}-hint`
  const totpErrorId = `${totpInputId}-error`

  const totpValidFormat = /^\d{6}$/.test(totpCode.trim())
  const totpInvalid = totpTouched && !totpValidFormat
  const totpDescribedBy = totpInvalid ? `${totpHintId} ${totpErrorId}` : totpHintId

  const openDrawer = (kind: SettingsDrawerKind) => {
    setTotpCode('')
    setTotpTouched(false)
    setTotpPendingNotice(false)
    setDrawer(kind)
  }

  const handleTotpSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setTotpTouched(true)
    if (!/^\d{6}$/.test(totpCode.trim())) {
      setTotpPendingNotice(false)
      totpInputRef.current?.focus()
      return
    }
    setTotpPendingNotice(true)
  }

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
      case 'quietHours':
        return { title: t.drawerQuietTitle, desc: t.drawerQuietDesc }
      case 'twoFactorSetup':
        return { title: t.drawerTwoFactorTitle, desc: t.drawerTwoFactorDesc }
      case 'recoveryCodes':
        return { title: t.drawerRecoveryTitle, desc: t.drawerRecoveryDesc }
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
                {company || overview ? (
                  <LiveLink href="/settings/profile-brand" variant="default">
                    {live.open.company}
                  </LiveLink>
                ) : (
                  <Button type="button" onClick={() => setDrawer('company')}>
                    {t.editProfileBtn}
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
                <div className="space-y-4">
                  <section className="space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                    <h3 className="type-h3 text-ink">{t.basicCardTitle}</h3>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <DataRow label={t.fieldCnName} value={stored(company?.nameZh)} />
                      <DataRow label={t.fieldAddress} value={stored(company?.address)} />
                      <DataRow label={t.fieldEnName} value={stored(company?.nameEn)} />
                      <DataRow label={t.fieldContact} value={stored(company?.email)} />
                      <DataRow label={t.fieldFounded} value={stored(company?.founded)} />
                      <DataRow label={t.fieldPhone} value={stored(company?.phone)} />
                      <CompanyEmployeeCountRow key={`${verificationScope}:${locale}`} locale={locale} />
                      <DataRow label={t.fieldTimezone} value={stored(company?.timeZone)} />
                    </div>
                  </section>

                  <section className="space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                    <h3 className="type-h3 text-ink">{t.marketCardTitle}</h3>
                    <div className="space-y-3">
                      <DataRow label={t.fieldMainProducts} value={stored(company?.products)} />
                      <DataRow label={t.fieldTargetMarkets} value={stored(company?.markets.join(', '))} />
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
                      {overview ? (
                        <>
                          <LiveLink href="/settings/data-api">{live.open.export}</LiveLink>
                          <LiveLink href="/settings/privacy-dsar" variant="danger">
                            {live.open.erase}
                          </LiveLink>
                        </>
                      ) : (
                        <>
                          <Button type="button" variant="outline" className="w-full" onClick={() => setDrawer('export')}>
                            {t.exportAllBtn}
                          </Button>
                          <Button type="button" variant="danger" className="w-full" onClick={() => setDrawer('deleteAccount')}>
                            {t.deleteAccountBtn}
                          </Button>
                        </>
                      )}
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
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="type-h2 text-ink">{t.brandHeading}</h2>
                  <p className="type-body text-ink-muted">{t.brandSubtitle}</p>
                </div>
                <LiveLink href="/settings/profile-brand" variant="outline">
                  {live.open.company}
                </LiveLink>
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
              {overview?.members ? (
                <LiveMembers
                  locale={locale}
                  timeZone={overview.timeZone}
                  members={overview.members}
                  head={[t.colMember, t.colMail, t.colRole, t.colLastLogin]}
                />
              ) : (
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
              )}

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

          {/* 仅重建 D19：取消旧视图的查询，不改变其他设置分区及更新日志的挂载。 */}
          {section === 'verification' ? (
            <VerificationPanel key={`${verificationScope}:${locale}`} locale={locale} liveKyb={liveHydration?.kyb ?? null} />
          ) : null}

          {/* D28 通知 */}
          {section === 'notifications' && overview ? (
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="type-h2 text-ink">{t.notifyHeading}</h2>
              <p className="type-body text-ink-muted">{live.notifyNote}</p>
              <LiveLink href="/settings/notify-preferences" variant="default">
                {live.open.notify}
              </LiveLink>
            </section>
          ) : null}
          {section === 'notifications' && !overview ? (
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
          {section === 'audit' && overview?.audit ? (
            <LiveAudit
              locale={locale}
              timeZone={overview.timeZone}
              events={overview.audit}
              heading={t.auditHeading}
              head={[t.colTime, t.colActor, t.colAuditAction, t.colTarget]}
            />
          ) : null}
          {section === 'audit' && !overview?.audit ? (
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
          {section === 'export' && overview ? (
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="type-h2 text-ink">{t.exportHeading}</h2>
              <p className="type-body text-ink-muted">{live.exportNote}</p>
              <div className="flex flex-wrap items-center gap-2">
                <LiveLink href="/settings/data-api" variant="default">
                  {live.open.export}
                </LiveLink>
                <LiveLink href="/settings/privacy-dsar" variant="danger">
                  {live.open.erase}
                </LiveLink>
              </div>
              <p className="type-caption text-ink-muted">{t.deleteAccountHint}</p>
            </section>
          ) : null}
          {section === 'export' && !overview ? (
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
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <h2 className="type-h2 text-ink">{t.securityHeading}</h2>
                  <p className="type-body text-ink-muted">{t.securitySubtitle}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {twoFactor ? (
                    <LiveLink href="/settings/two-factor" variant="default">
                      {live.open.twoFactor}
                    </LiveLink>
                  ) : (
                    <>
                      <Button type="button" onClick={() => openDrawer('twoFactorSetup')}>
                        {t.secEnableBtn}
                      </Button>
                      <Button type="button" variant="outline" onClick={() => openDrawer('recoveryCodes')}>
                        {t.secRecoveryBtn}
                      </Button>
                    </>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <DataRow label={t.secTwoFactorLabel} value={twoFactor ? (twoFactor.enabled ? live.on : live.off) : t.secTwoFactorValue} />
                <DataRow label={t.secAlertLabel} value={t.secAlertValue} />
                <DataRow
                  label={t.secRecoveryLabel}
                  value={twoFactor ? (twoFactor.codesLeft ? live.codes(twoFactor.codesLeft) : live.noCodes) : t.secRecoveryValue}
                />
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

      <Sheet open={drawer !== null} onOpenChange={(open) => !open && openDrawer(null)}>
        <SheetContent side="right" closeLabel={t.closeDrawer} className="w-full sm:w-3/4 max-w-md">
          {drawerMeta ? (
            <>
              <SheetHeader>
                <SheetTitle>{drawerMeta.title}</SheetTitle>
                <SheetDescription>{drawerMeta.desc}</SheetDescription>
              </SheetHeader>
              {drawer === 'twoFactorSetup' ? (
                <div className="mt-2 space-y-4">
                  <div className="rounded-[var(--radius-control)] bg-warn-soft px-3.5 py-3 type-caption text-warn">{t.drawerTwoFactorPending}</div>
                  <Stepper aria-label={t.totpStepperAria}>
                    <StepperItem step={1} label={t.totpStep1} state="current" />
                    <StepperItem step={2} label={t.totpStep2} state="upcoming" />
                    <StepperItem step={3} label={t.totpStep3} state="upcoming" />
                  </Stepper>
                  <DataRow label={t.totpQrLabel} value={t.totpQrValue} />
                  <form noValidate onSubmit={handleTotpSubmit} className="space-y-3">
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={totpInputId} className="type-body-strong text-ink">
                        {t.totpInputLabel}
                      </label>
                      <p id={totpHintId} className="type-caption text-ink-muted">
                        {t.totpInputHint}
                      </p>
                      <input
                        ref={totpInputRef}
                        id={totpInputId}
                        name="totpCode"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="\d{6}"
                        maxLength={6}
                        required
                        value={totpCode}
                        placeholder={t.totpInputPlaceholder}
                        aria-invalid={totpInvalid ? 'true' : 'false'}
                        aria-describedby={totpDescribedBy}
                        onChange={(event) => {
                          setTotpCode(event.target.value)
                          if (totpPendingNotice) setTotpPendingNotice(false)
                        }}
                        onBlur={() => {
                          if (totpCode.length > 0) setTotpTouched(true)
                        }}
                        className="ui-interactive min-h-12 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-base tracking-[0.3em] text-ink placeholder:tracking-normal placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-invalid:border-danger"
                      />
                      {totpInvalid ? (
                        <p id={totpErrorId} role="alert" className="type-caption text-danger">
                          {t.totpInputError}
                        </p>
                      ) : null}
                    </div>
                    {totpPendingNotice ? (
                      <div role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-3 type-caption text-ink">
                        {t.totpPendingResult}
                      </div>
                    ) : null}
                    <Button type="submit" className="w-full">
                      {t.totpSubmitBtn}
                    </Button>
                  </form>
                </div>
              ) : drawer === 'recoveryCodes' ? (
                <div className="mt-2 space-y-4">
                  <div className="rounded-[var(--radius-control)] bg-warn-soft px-3.5 py-3 type-caption text-warn">{t.drawerRecoveryPending}</div>
                  <div className="space-y-3">
                    <DataRow label={t.recoveryStatusLabel} value={t.recoveryStatusValue} />
                    <DataRow label={t.recoveryPolicyLabel} value={t.recoveryPolicyValue} />
                  </div>
                  <div className="space-y-2">
                    <Button type="button" variant="outline" className="w-full" disabled>
                      {t.recoveryRegenBtn}
                    </Button>
                    <p className="type-caption text-ink-muted">{t.recoveryDisabledHint}</p>
                  </div>
                </div>
              ) : (
                <div className="mt-2 space-y-3">
                  <DataRow label={t.drawerFieldStatus} value={t.drawerFieldStatusVal} />
                  {drawer === 'company' ? (
                    <LiveLink href="/settings/profile-brand" variant="default">
                      {live.open.company}
                    </LiveLink>
                  ) : null}
                </div>
              )}
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  )
}

// D19：仅保留案件阶段。是否有权读取、是否有案件一律由当前会话的只读接口判定。
const verificationCase = z.strictObject({
  status: z.enum(['NOT_SUBMITTED', 'IN_REVIEW', 'NEEDS_INFO', 'APPROVED', 'REJECTED']),
  reviewRound: z.int32().positive(),
  appealUsed: z.boolean(),
  nextReviewAt: z.iso.datetime({ precision: 3 }).nullable(),
})
const verificationResponse = z.strictObject({ case: verificationCase.nullable() })
type VerificationState = keyof (typeof COPY)['en']['verificationState']

async function readVerification(signal: AbortSignal): Promise<VerificationState> {
  const res = await fetch('/api/merchant/kyb/status', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (res.status === 401) return 'login'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'unavailable'
  const parsed = verificationResponse.safeParse(await res.json())
  return parsed.success ? (parsed.data.case?.status ?? 'empty') : 'unavailable'
}

// 补件不是每个案件的必经步骤。只标注回包明确指向的当前步骤，不推断历史或材料状态。
const currentStep: Partial<Record<VerificationState, string>> = {
  NOT_SUBMITTED: 'pending',
  IN_REVIEW: 'reviewing',
  NEEDS_INFO: 'supplement',
  APPROVED: 'verified',
}

function VerificationPanel({ locale, liveKyb = null }: { locale: EnabledAdminLocale; liveKyb?: LiveSettingsHydrationSummary['kyb'] }) {
  const t = COPY[locale]
  const [status, setStatus] = useState<VerificationState>('loading')
  const [showInfo, setShowInfo] = useState(false)
  const feedback = useRef<HTMLParagraphElement>(null)
  const loading = status === 'loading'
  const failed = status === 'login' || status === 'forbidden' || status === 'unavailable'
  const showMaterialActions = status === 'empty' || status === 'NOT_SUBMITTED' || status === 'NEEDS_INFO'

  useEffect(() => {
    if (!loading) return
    const controller = new AbortController()
    const { signal } = controller
    const timeout = window.setTimeout(() => {
      controller.abort()
      setStatus('unavailable')
    }, 30_000)
    // 同一轮已清理的挂载不发请求；超时包含回包解析，晚到结果不能覆盖新视图。
    queueMicrotask(async () => {
      if (signal.aborted) return
      const next = await readVerification(signal).catch(() => 'unavailable' as const)
      if (!signal.aborted) {
        window.clearTimeout(timeout)
        setStatus(next)
      }
    })
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [loading])

  return (
    <div className="space-y-4">
      <section className="@container space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="type-h3 text-ink">{t.verificationStatusTitle}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <LiveLink href="/settings/verification" variant="default">
              {t.openVerificationBtn}
            </LiveLink>
            <LiveLink href="/settings/kyb" variant="outline">
              {t.openKybBtn}
            </LiveLink>
          </div>
        </div>
        <Stepper
          aria-label={t.verificationStepperAria}
          className="@max-3xl:[&>ol]:grid @md:[&>ol]:grid-cols-2 @max-3xl:[&_[data-slot=stepper-connector]]:hidden"
        >
          {VERIFICATION_STEPS.map((step, idx) => (
            <StepperItem key={step.id} step={idx + 1} label={pickText(step.label, locale)} state={currentStep[status] === step.id ? 'current' : 'upcoming'} />
          ))}
        </Stepper>
        <p ref={feedback} tabIndex={-1} role={failed ? 'alert' : 'status'} className="type-body-strong text-ink">
          {t.verificationState[status]}
        </p>
        {status === 'unavailable' && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              feedback.current?.focus()
              setStatus('loading')
            }}
          >
            {t.retryStatus}
          </Button>
        )}
        <div className="rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 type-body text-warn">{t.verificationNotice}</div>
      </section>

      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h3 text-ink">{t.verificationMaterialsTitle}</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <DataRow label={t.matCompany} value={liveKyb?.legalName || t.matUnknown} />
          <DataRow label={t.matLicense} value={liveKyb?.licenseFileName || t.matUnknown} />
          <DataRow label={t.matCreditCode} value={liveKyb?.registrationNumber || t.matUnknown} />
          <DataRow
            label={t.matLegalId}
            value={liveKyb?.legalRepresentative || t.matUnknown}
            trailing={<InfoPopover triggerLabel={t.matLegalId} title={t.matLegalId} body={t.matLegalIdNote} />}
          />
        </div>
        {showMaterialActions && (
          <div className="flex flex-wrap items-center gap-2">
            <LiveLink href="/settings/verification" variant="default">
              {t.resubmitBtn}
            </LiveLink>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setShowInfo(true)}>
              {t.saveDraftBtn}
            </Button>
          </div>
        )}
      </section>
      <Sheet open={showInfo} onOpenChange={setShowInfo}>
        <SheetContent side="right" closeLabel={t.closeDrawer} className="w-full sm:w-3/4 max-w-md">
          <SheetHeader>
            <SheetTitle>{t.drawerVerifyTitle}</SheetTitle>
            <SheetDescription>{t.drawerVerifyDesc}</SheetDescription>
          </SheetHeader>
          <div className="mt-2 space-y-3">
            <DataRow label={t.drawerFieldStatus} value={t.verificationState[status]} />
            <div className="flex flex-col gap-2 pt-2">
              <LiveLink href="/settings/verification" variant="default">
                {t.openVerificationBtn}
              </LiveLink>
              <LiveLink href="/settings/kyb" variant="outline">
                {t.openKybBtn}
              </LiveLink>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

// B3-01 / D27：仅员工人数栏按需复用 GET /api/company/numeric-facts 的 employee_count。
// 未读取、加载中或任何失败态均显示“—”，绝不报零；区分无记录（未设置/Not set）与有效零（0）。
const numericFactEntry = z.strictObject({
  t: z.literal('number'),
  n: z.number().finite(),
  unit: z.string().min(1).max(32).optional(),
})
const employeeCountFact = z.strictObject({
  t: z.literal('number'),
  n: z.number().int().min(0),
  unit: z.string().min(1).max(32).optional(),
})
const numericFactsResponse = z.strictObject({
  numericFacts: z.strictObject({
    founded_year: numericFactEntry.optional(),
    employee_count: employeeCountFact.optional(),
    factory_area_sqm: numericFactEntry.optional(),
    production_lines: numericFactEntry.optional(),
    annual_capacity: numericFactEntry.optional(),
  }),
})

type EmployeeCountState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'empty' }
  | { kind: 'value'; n: number; unit?: string }
  | { kind: 'login' }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }

async function readEmployeeCount(signal: AbortSignal): Promise<EmployeeCountState> {
  const res = await fetch('/api/company/numeric-facts', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (res.status === 401) return { kind: 'login' }
  if (res.status === 403) return { kind: 'forbidden' }
  if (res.status !== 200) return { kind: 'unavailable' }
  const parsed = numericFactsResponse.safeParse(await res.json())
  if (!parsed.success) return { kind: 'unavailable' }
  const count = parsed.data.numericFacts.employee_count
  if (!count) return { kind: 'empty' }
  return { kind: 'value', n: count.n, unit: count.unit }
}

function CompanyEmployeeCountRow({ locale }: { locale: EnabledAdminLocale }) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [state, setState] = useState<EmployeeCountState>({ kind: 'idle' })
  const pending = useRef<AbortController | null>(null)
  const loading = state.kind === 'loading'
  const failed = state.kind === 'login' || state.kind === 'forbidden' || state.kind === 'unavailable'

  useEffect(() => () => pending.current?.abort(), [])

  async function load() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setState({ kind: 'loading' })
    const timeout = window.setTimeout(() => {
      controller.abort()
      pending.current = null
      setState({ kind: 'unavailable' })
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    const next = await readEmployeeCount(signal).catch((): EmployeeCountState => ({ kind: 'unavailable' }))
    if (signal.aborted) return
    window.clearTimeout(timeout)
    pending.current = null
    setState(next)
  }

  const displayValue =
    state.kind === 'value'
      ? `${new Intl.NumberFormat(locale).format(state.n)}${state.unit ? ` ${state.unit}` : ''}`
      : state.kind === 'empty'
        ? t.teamSizeState.empty
        : '—'

  const showAction = state.kind !== 'login' && state.kind !== 'forbidden'
  const actionLabel = loading ? t.teamSizeLoadingBtn : state.kind === 'idle' ? t.teamSizeReadBtn : t.teamSizeReloadBtn
  const actionAria = loading ? t.teamSizeLoadingBtn : state.kind === 'idle' ? t.teamSizeReadAria : t.teamSizeReloadAria

  return (
    <DataRow
      label={t.fieldTeamSize}
      value={
        <span className="flex flex-col gap-1">
          <span className="tabular-nums">{displayValue}</span>
          {loading ? (
            <span role="status" className="type-caption text-ink-muted">
              {t.teamSizeState.loading}
            </span>
          ) : null}
          {failed ? (
            <span role="alert" className="type-caption text-danger">
              {t.teamSizeState[state.kind]}
            </span>
          ) : null}
          {state.kind === 'login' ? (
            <Button asChild variant="outline" size="sm" className="mt-1 w-fit min-h-11">
              <a href="/login">{t.teamSizeSignIn}</a>
            </Button>
          ) : null}
        </span>
      }
      trailing={
        showAction ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11"
            aria-label={actionAria}
            aria-disabled={loading ? 'true' : undefined}
            aria-busy={loading ? 'true' : undefined}
            onClick={loading ? undefined : () => void load()}
          >
            {actionLabel}
          </Button>
        ) : null
      }
    />
  )
}
