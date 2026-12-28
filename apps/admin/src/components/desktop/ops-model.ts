// 纯逻辑与元数据模型（严禁添加 'use client'，供 RSC 服务端与客户端切片共用，防止 RSC 红屏）。
// 严格对齐 Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] D12–D15 / D17 / D30 / D18–D20 / D27 / D28 与共用规范 5.2。

import type { EnabledAdminLocale } from '@platform/i18n'
import type { SortDirection } from '@/components/ui/sortable-header'
import { ROLE_NAMES } from '@/lib/role-names'

export type LocalizedText = {
  readonly 'zh-CN': string
  readonly en: string
}

export function pickText(text: LocalizedText, locale: EnabledAdminLocale): string {
  return locale === 'en' ? text.en : text['zh-CN']
}

export interface SortState<K extends string = string> {
  readonly key: K | null
  readonly direction: SortDirection
}

export function nextSortState<K extends string>(current: SortState<K>, key: K): SortState<K> {
  if (current.key !== key) return { key, direction: 'asc' }
  return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}

export function getColumnSort<K extends string>(state: SortState<K>, key: K): SortDirection {
  return state.key === key ? state.direction : 'none'
}

const textCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function sortByAccessor<T>(rows: readonly T[], direction: SortDirection, getValue: (row: T) => string | number): T[] {
  if (direction === 'none') return [...rows]
  const factor = direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const va = getValue(a)
    const vb = getValue(b)
    if (typeof va === 'number' && typeof vb === 'number') return factor * (va - vb)
    return factor * textCollator.compare(String(va), String(vb))
  })
}

export function formatCnyAmount(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0
  return `¥ ${safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// ---------- 营销 D12–D15 ----------

export type MarketingTab = 'accounts' | 'plans' | 'posts' | 'grants'

export const MARKETING_TABS: readonly {
  readonly id: MarketingTab
  readonly href: string
  readonly label: LocalizedText
}[] = [
  { id: 'accounts', href: '/marketing/accounts', label: { 'zh-CN': '社媒账号', en: 'Social Accounts' } },
  { id: 'plans', href: '/marketing/plans', label: { 'zh-CN': '内容计划', en: 'Content Plan' } },
  { id: 'posts', href: '/marketing/posts', label: { 'zh-CN': '帖子', en: 'Posts' } },
  { id: 'grants', href: '/marketing/grants', label: { 'zh-CN': '自动化授权', en: 'Automation Grants' } },
]

export function resolveMarketingTab(raw?: string): MarketingTab {
  if (raw === 'accounts' || raw === 'plans' || raw === 'posts' || raw === 'grants') return raw
  return 'accounts'
}

export interface MarketingPlatformSlot {
  readonly id: string
  readonly name: LocalizedText
  readonly purpose: LocalizedText
}

export const MARKETING_PLATFORMS: readonly MarketingPlatformSlot[] = [
  {
    id: 'tiktok',
    name: { 'zh-CN': 'TikTok', en: 'TikTok' },
    purpose: { 'zh-CN': '用于发布短视频与产品安装演示', en: 'Short product demo & installation videos' },
  },
  {
    id: 'facebook',
    name: { 'zh-CN': 'Facebook 主页', en: 'Facebook Page' },
    purpose: { 'zh-CN': '用于发布品牌动态、客户案例与图文帖', en: 'Brand updates, buyer stories & posts' },
  },
  {
    id: 'instagram',
    name: { 'zh-CN': 'Instagram', en: 'Instagram' },
    purpose: { 'zh-CN': '用于发布产品场景图与多图轮播', en: 'Product lifestyle imagery & carousels' },
  },
  {
    id: 'linkedin',
    name: { 'zh-CN': 'LinkedIn 公司页', en: 'LinkedIn Company Page' },
    purpose: { 'zh-CN': '用于面向 B2B 买家的工厂实力与认证说明', en: 'B2B factory capabilities & certifications' },
  },
  {
    id: 'youtube',
    name: { 'zh-CN': 'YouTube', en: 'YouTube' },
    purpose: { 'zh-CN': '用于发布产品介绍与产线长视频', en: 'Product showcases & factory tour videos' },
  },
  {
    id: 'whatsapp',
    name: { 'zh-CN': 'WhatsApp Business', en: 'WhatsApp Business' },
    purpose: { 'zh-CN': '询盘沟通通道 · 遵循 24 小时会话窗口规则', en: 'Inquiry messaging · 24h window policy' },
  },
]

export const PLAN_CHANNELS = ['all', 'TikTok', 'Facebook', 'Instagram', 'LinkedIn'] as const
export type PlanChannelFilter = (typeof PLAN_CHANNELS)[number]

export const WEEKDAY_HEADERS: readonly LocalizedText[] = [
  { 'zh-CN': '周一', en: 'Mon' },
  { 'zh-CN': '周二', en: 'Tue' },
  { 'zh-CN': '周三', en: 'Wed' },
  { 'zh-CN': '周四', en: 'Thu' },
  { 'zh-CN': '周五', en: 'Fri' },
  { 'zh-CN': '周六', en: 'Sat' },
  { 'zh-CN': '周日', en: 'Sun' },
]

export type PostStatusKey = 'pending' | 'scheduled' | 'published' | 'blocked' | 'failed'

export const MARKETING_POST_STATUSES: readonly {
  readonly id: PostStatusKey
  readonly label: LocalizedText
}[] = [
  { id: 'pending', label: { 'zh-CN': '待确认', en: 'Pending Approval' } },
  { id: 'scheduled', label: { 'zh-CN': '已排期', en: 'Scheduled' } },
  { id: 'published', label: { 'zh-CN': '已发布', en: 'Published' } },
  { id: 'blocked', label: { 'zh-CN': '被拦截', en: 'Blocked' } },
  { id: 'failed', label: { 'zh-CN': '失败', en: 'Failed' } },
]

export const MARKETING_GATES: readonly {
  readonly id: string
  readonly title: LocalizedText
  readonly detail: LocalizedText
}[] = [
  {
    id: 'facts',
    title: { 'zh-CN': '事实引用核验', en: 'Verified Fact Citations' },
    detail: {
      'zh-CN': '规格、认证与起订量必须关联已确认事实账本，未确认内容禁止自动发出。',
      en: 'Specs, certifications, and MOQs must link to confirmed facts before publishing.',
    },
  },
  {
    id: 'sensitive',
    title: { 'zh-CN': '敏感词与夸大宣称', en: 'Sensitive Terms & Claims' },
    detail: {
      'zh-CN': '拦截未经证实的绝对化、医疗或合规宣称，须人工修订后再提交。',
      en: 'Blocks unverified absolute, medical, or compliance claims until edited by a human.',
    },
  },
  {
    id: 'music',
    title: { 'zh-CN': '版权音乐检查', en: 'Licensed Audio Check' },
    detail: {
      'zh-CN': '仅允许使用商用授权曲库或企业自有音轨，避免跨平台下架风险。',
      en: 'Only commercially licensed tracks or company-owned audio are permitted.',
    },
  },
  {
    id: 'platform',
    title: { 'zh-CN': 'AI 标注与平台规则', en: 'AI Labeling & Platform Policy' },
    detail: {
      'zh-CN': 'AI 生成图与合成素材自动附加标注，绝不冒充工厂实拍，并符合各平台频控。',
      en: 'AI-generated visuals carry clear disclosure and never impersonate real factory footage.',
    },
  },
]

export interface AutonomyLevelSpec {
  readonly code: 'L0' | 'L1' | 'L2' | 'L3'
  readonly title: LocalizedText
  readonly description: LocalizedText
  readonly stepState: 'done' | 'current' | 'upcoming'
}

export const AUTONOMY_LEVELS: readonly AutonomyLevelSpec[] = [
  {
    code: 'L0',
    title: { 'zh-CN': 'L0 仅限人工', en: 'L0 Manual Only' },
    description: { 'zh-CN': '确认事实、退款等只能由人执行', en: 'Fact confirmations, refunds, and critical approvals stay human-only' },
    stepState: 'done',
  },
  {
    code: 'L1',
    title: { 'zh-CN': 'L1 人确认', en: 'L1 Human Approval' },
    description: { 'zh-CN': 'AI 生成草稿，每条由人确认后执行', en: 'AI prepares drafts; every action requires human sign-off' },
    stepState: 'current',
  },
  {
    code: 'L2',
    title: { 'zh-CN': 'L2 授权内自动', en: 'L2 Scoped Auto' },
    description: { 'zh-CN': '在授权范围内自动执行，异常时停下问人', en: 'Runs within signed scope and pauses for human review on exceptions' },
    stepState: 'upcoming',
  },
  {
    code: 'L3',
    title: { 'zh-CN': 'L3 本期不提供', en: 'L3 Not Available' },
    description: { 'zh-CN': '不接受申请；L2 也必须有授权', en: 'Unavailable in this release; L2 always requires a written grant' },
    stepState: 'upcoming',
  },
]

// ---------- 钱包与用量 D17 / D30 ----------

export type WalletTab = 'overview' | 'billing'

export function resolveWalletTab(raw?: string): WalletTab {
  return raw === 'billing' ? 'billing' : 'overview'
}

export const WALLET_USAGE_CATEGORIES: readonly {
  readonly id: string
  readonly label: LocalizedText
  readonly note: LocalizedText
}[] = [
  {
    id: 'copy',
    label: { 'zh-CN': 'AI 文案与回复', en: 'AI Copy & Replies' },
    note: { 'zh-CN': '按实际消耗的推理 Token 计费', en: 'Billed by actual model token usage' },
  },
  {
    id: 'translation',
    label: { 'zh-CN': '翻译（多语言）', en: 'Multilingual Translation' },
    note: { 'zh-CN': '按站点与询盘翻译字数实耗结算', en: 'Billed by actual translated volume' },
  },
  {
    id: 'media',
    label: { 'zh-CN': '图片与视频生成', en: 'Image & Video Generation' },
    note: { 'zh-CN': '按每次生成任务实耗结算', en: 'Billed per media generation task' },
  },
  {
    id: 'publish',
    label: { 'zh-CN': '第三方发布按次费', en: 'Third-Party Publishing Fees' },
    note: { 'zh-CN': '社媒聚合发布通道按次列支', en: 'Pass-through social aggregator fees' },
  },
  {
    id: 'messaging',
    label: { 'zh-CN': '短信与消息按次费', en: 'SMS & Messaging Fees' },
    note: { 'zh-CN': '短信验证码与消息通道按次列支', en: 'Pass-through SMS & messaging charges' },
  },
]

export const WALLET_BILLING_PRINCIPLES: readonly {
  readonly id: string
  readonly category: LocalizedText
  readonly badge?: LocalizedText
  readonly headline: LocalizedText
  readonly cta: LocalizedText
  readonly explanation: LocalizedText
  readonly highlighted?: boolean
}[] = [
  {
    id: 'platform',
    category: { 'zh-CN': '平台功能', en: 'Platform Features' },
    headline: { 'zh-CN': '免费使用', en: 'Free to Use' },
    cta: { 'zh-CN': '计费说明', en: 'Pricing Guide' },
    explanation: {
      'zh-CN': '建站、托管、产品目录、事实账本、询盘收件箱与基础统计永久免费，不设月租套餐。',
      en: 'Site builder, hosting, catalog, facts ledger, inquiry inbox, and core analytics are free with no subscription tiers.',
    },
  },
  {
    id: 'model',
    category: { 'zh-CN': '模型用量', en: 'Model Usage' },
    badge: { 'zh-CN': '按量', en: 'Metered' },
    headline: { 'zh-CN': '按实耗结算', en: 'Pay as You Go' },
    cta: { 'zh-CN': '查看用量', en: 'View Usage' },
    highlighted: true,
    explanation: {
      'zh-CN': '仅在触发 AI 文案、翻译、质检或音视频生成时按当时公开价目表实耗扣费；余额为零不影响收询盘。',
      en: 'Charged only when running AI drafting, translation, QA checks, or media generation; zero balance never blocks incoming inquiries.',
    },
  },
  {
    id: 'thirdParty',
    category: { 'zh-CN': '第三方费用', en: 'Third-Party Fees' },
    headline: { 'zh-CN': '按次列支', en: 'Pass-Through' },
    cta: { 'zh-CN': '查看按次费用', en: 'View Per-Use Fees' },
    explanation: {
      'zh-CN': '短信、WhatsApp 模板消息与社媒聚合发布等外部网关费用逐笔透明列支，可随时导出对账。',
      en: 'External gateway costs such as SMS, WhatsApp templates, and social publishing are itemized per call.',
    },
  },
]

// ---------- 设置 D18–D20 / D27 / D28 ----------

export type SettingsSection = 'company' | 'brand' | 'members' | 'verification' | 'notifications' | 'audit' | 'export' | 'security'

export const SETTINGS_NAV_SECTIONS: readonly {
  readonly id: SettingsSection
  readonly label: LocalizedText
}[] = [
  { id: 'company', label: { 'zh-CN': '公司资料', en: 'Company Profile' } },
  { id: 'brand', label: { 'zh-CN': '品牌', en: 'Brand' } },
  { id: 'members', label: { 'zh-CN': '成员与权限', en: 'Members & Roles' } },
  { id: 'verification', label: { 'zh-CN': '企业验证', en: 'Verification' } },
  { id: 'notifications', label: { 'zh-CN': '通知', en: 'Notifications' } },
  { id: 'audit', label: { 'zh-CN': '审计日志', en: 'Audit Log' } },
  { id: 'export', label: { 'zh-CN': '数据导出', en: 'Data Export' } },
  { id: 'security', label: { 'zh-CN': '安全（两步验证）', en: 'Security (2FA)' } },
]

export function resolveSettingsSection(raw?: string): SettingsSection {
  if (
    raw === 'company' ||
    raw === 'brand' ||
    raw === 'members' ||
    raw === 'verification' ||
    raw === 'notifications' ||
    raw === 'audit' ||
    raw === 'export' ||
    raw === 'security'
  ) {
    return raw
  }
  return 'company'
}

export type PermissionCell = 'allow' | 'readonly' | 'grantable' | 'none'

export const RBAC_ROLES: readonly { readonly id: string; readonly label: LocalizedText }[] = [
  { id: 'owner', label: { 'zh-CN': ROLE_NAMES['zh-CN'].OWNER, en: ROLE_NAMES.en.OWNER } },
  { id: 'admin', label: { 'zh-CN': ROLE_NAMES['zh-CN'].ADMIN, en: ROLE_NAMES.en.ADMIN } },
  { id: 'editor', label: { 'zh-CN': ROLE_NAMES['zh-CN'].EDITOR, en: ROLE_NAMES.en.EDITOR } },
  { id: 'sales', label: { 'zh-CN': ROLE_NAMES['zh-CN'].SALES, en: ROLE_NAMES.en.SALES } },
  { id: 'finance', label: { 'zh-CN': ROLE_NAMES['zh-CN'].FINANCE, en: ROLE_NAMES.en.FINANCE } },
  { id: 'readonly', label: { 'zh-CN': ROLE_NAMES['zh-CN'].VIEWER, en: ROLE_NAMES.en.VIEWER } },
]

export const RBAC_MATRIX: readonly {
  readonly id: string
  readonly action: LocalizedText
  readonly cells: readonly [PermissionCell, PermissionCell, PermissionCell, PermissionCell, PermissionCell, PermissionCell]
}[] = [
  {
    id: 'members',
    action: { 'zh-CN': '成员与角色', en: 'Members & Roles' },
    cells: ['allow', 'allow', 'none', 'none', 'none', 'none'],
  },
  {
    id: 'wallet',
    action: { 'zh-CN': '钱包、充值与预算', en: 'Wallet, Top-up & Budget' },
    cells: ['allow', 'readonly', 'none', 'none', 'allow', 'none'],
  },
  {
    id: 'editPages',
    action: { 'zh-CN': '编辑页面', en: 'Edit Site Pages' },
    cells: ['allow', 'allow', 'allow', 'none', 'none', 'readonly'],
  },
  {
    id: 'publish',
    action: { 'zh-CN': '发布与回滚', en: 'Publish & Rollback' },
    cells: ['allow', 'allow', 'grantable', 'none', 'none', 'none'],
  },
  {
    id: 'reply',
    action: { 'zh-CN': '回复询盘', en: 'Reply to Inquiries' },
    cells: ['allow', 'allow', 'none', 'allow', 'none', 'none'],
  },
  {
    id: 'quote',
    action: { 'zh-CN': '批准并发送报价', en: 'Approve & Send Quotes' },
    cells: ['allow', 'allow', 'none', 'grantable', 'none', 'none'],
  },
  {
    id: 'refund',
    action: { 'zh-CN': '退款', en: 'Issue Refunds' },
    cells: ['allow', 'none', 'none', 'none', 'allow', 'none'],
  },
  {
    id: 'grants',
    action: { 'zh-CN': '签署与撤销常设授权', en: 'Sign & Revoke Grants' },
    cells: ['allow', 'allow', 'none', 'none', 'none', 'none'],
  },
]

export const VERIFICATION_STEPS: readonly {
  readonly id: string
  readonly label: LocalizedText
  readonly state: 'done' | 'current' | 'upcoming' | 'error'
}[] = [
  { id: 'pending', label: { 'zh-CN': '待提交', en: 'Pending Submission' }, state: 'current' },
  { id: 'reviewing', label: { 'zh-CN': '审核中', en: 'Under Review' }, state: 'upcoming' },
  { id: 'supplement', label: { 'zh-CN': '需补件', en: 'Action Required' }, state: 'upcoming' },
  { id: 'verified', label: { 'zh-CN': '通过', en: 'Verified' }, state: 'upcoming' },
]

export const NOTIFICATION_EVENTS: readonly {
  readonly id: string
  readonly label: LocalizedText
  readonly urgent?: boolean
}[] = [
  { id: 'inquiry_new', label: { 'zh-CN': '新询盘', en: 'New inquiry' } },
  { id: 'inquiry_overdue', label: { 'zh-CN': '询盘超过 4 小时未回复', en: 'Inquiry unreplied > 4h' } },
  { id: 'quote_viewed', label: { 'zh-CN': '报价被查看 / 接受', en: 'Quote viewed / accepted' } },
  { id: 'payment_event', label: { 'zh-CN': '收款到账 / 失败', en: 'Payment received / failed' } },
  { id: 'post_pending', label: { 'zh-CN': '待确认的帖子', en: 'Posts pending approval' } },
  { id: 'qa_failed', label: { 'zh-CN': '发布质检未通过', en: 'Publish QA check failed' } },
  { id: 'balance_low', label: { 'zh-CN': '余额不足 / 预算到达', en: 'Low balance / budget reached' }, urgent: true },
  { id: 'cert_expiry', label: { 'zh-CN': '证书与价格到期', en: 'Certificate & price expiring' } },
  { id: 'security_login', label: { 'zh-CN': '异地登录与安全', en: 'Unusual login & security' }, urgent: true },
]
