'use client'

import { detectMessageLanguage, type InquiryInsight } from '@platform/crm-inquiries/inquiry-insight'
// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D02 询盘收件箱（6:113）+ D33 询盘详情与双语回复工作台（46:4288）+ 三态（2288:111476/111736/111985）。
// 复用 SegmentedControl、DataRow、SkeletonCard、Breadcrumb、Sheet、Textarea、Button 共用原语，全部走 Tokens v2 与 7 档字号。
// 严格兼容既有的 ReplyTemplates 与 D33 抽屉焦点锁测边界：
//   - 主视图（main#main）零原生表单元素、零 button[aria-expanded]、链接仅限 /inquiries/escalation 与 /site、按钮文案避开禁用词；
//   - D33 Sheet Portal 内仅保留唯一的内置关闭按钮（closeLabel），selected 为空打开时不发请求。
import Link from 'next/link'
import { type MouseEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { readAssignedAction } from '@/app/inquiries/assigned-action'
import type { readMessageAction } from '@/app/inquiries/message-action'
import { AiCheckTick } from '@/components/ai/ai-check-tick'
import { Icon } from '@/components/icons'
import {
  forgetUnanswered,
  type InboxNarrow,
  InboxSearch,
  type InboxTotals,
  inboxUrl,
  rememberedInbox,
  rememberInbox,
  UnansweredFilter,
} from '@/components/inbox-search'
import { InquiryInsightPanel } from '@/components/inquiry-insight/inquiry-insight-panel'
import { regionName } from '@/components/inquiry-insight/region-name'
import { LIST_PAGE_SIZE } from '@/components/list-cap'
import { LocalTime } from '@/components/local-time'
import { SellerNameNotice } from '@/components/seller-name-notice'
import { type OpenQuote, SentQuoteStillOpen } from '@/components/sent-quote-still-open'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonCard } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { assignedWord, CLAIM_ONLY_IF_FREE, claimRefusal } from '@/lib/claim-only-if-free'
import { inquiryChannelLabel } from '@/lib/inquiry-channel-label'
import type { InquiryThreadEntry } from '@/lib/inquiry-thread-entry'
import { refusedSendText } from '@/lib/refused-send-text'
import { rightsRefusal } from '@/lib/rights-changed'
import { forgetAiAnswer } from '../ai/metered-text-box'
import { AiReplyBox, type AiReplyText, aiReplyKey } from '../inquiries/ai-reply-box'
import { AssignColleague } from '../inquiries/assign-colleague'
import { InquiryThread } from '../inquiries/inquiry-thread'
import { LiveInquiryThread } from '../inquiries/live-inquiry-thread'
import { changedMeanwhile, lastReplyHeader, newerReply, newestReplyId, replySaveWords, type SeenReply, seenHeader, seenReply } from '../inquiries/saved-reply'
import { AssignedInquiries, useAssignedInquiries } from './assigned-inquiries'
import { getInquiryNotificationCopy, INQUIRY_NOTIFICATION_STATES, type InquiryNotificationState } from './inquiries-notification-messages'
import { type InquiryNotificationRecoveryData, InquiryNotificationRecoveryPanel } from './inquiries-notification-recovery'
import { ManualInquiryForm } from './manual-inquiry-form'
import { getSalesDesktopCopy } from './sales-messages'
import { type DesktopInquiryRow, type DesktopViewState, filterInquiryRows, type InquiryStatusFilter } from './sales-view-state'

type InfoDrawerMode = 'export' | 'manual' | 'sources' | null
type ConcreteInquiryStatus = Exclude<InquiryStatusFilter, 'all'>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const F04_MOUNT_COPY = {
  'zh-CN': {
    summaryTitle: '询盘通知失败与同号恢复状态',
    summaryHint: '按需展开查看邮件退回、站内排队、售前接手与同号重试恢复边界，不触发额外网络请求。',
    expandLabel: '展开查看',
    collapseLabel: '收起',
    stateGroupLabel: '通知与恢复状态切换',
    pendingCode: '待选择询盘',
    pendingBuyer: '未选择买家',
    pendingChannel: '站内收件箱',
    switchedToInApp: '已切换为站内通知队列视图；实际投递结果以服务端回执为准。',
    openedFollowup: '已切换至售前接手待回复视图；核对认证与交期前不会自动对外投递。',
    viewedOriginal: '已切换至原询盘与通知核对视图；保持原询盘编号与首响记录不变。',
    retryPending: '已进入重试结果核对态；请等待通知服务返回，勿重复提交。',
    viewedLog: '已切换至通知服务已接收记录视图；是否已读与回复状态仍分开追踪。',
  },
  en: {
    summaryTitle: 'Inquiry Notification Failure & Recovery Status',
    summaryHint: 'Expand on demand to inspect bounced email, in-app queue, presales handoff, and same-ID retry boundaries without extra network requests.',
    expandLabel: 'Expand',
    collapseLabel: 'Collapse',
    stateGroupLabel: 'Notification recovery states',
    pendingCode: 'No inquiry selected',
    pendingBuyer: 'No buyer selected',
    pendingChannel: 'Inbox',
    switchedToInApp: 'Switched to the in-app notification queue view; delivery follows server verification.',
    openedFollowup: 'Switched to presales handoff view; verify certifications and lead time before replying.',
    viewedOriginal: 'Switched to original inquiry with notification view; inquiry ID and first-response record remain intact.',
    retryPending: 'Switched to retry verification status; wait for notification service confirmation before retrying.',
    viewedLog: 'Switched to notification accepted log view; read state and buyer reply remain tracked separately.',
  },
} as const

// Sample rows already carry words, live rows carry the stored code.
function channelText(channel: string, locale: string): string {
  const label = inquiryChannelLabel(channel, locale)
  return label === '—' ? channel : label
}

function buildNotificationRecoveryData(selected: DesktopInquiryRow | null, state: InquiryNotificationState, locale: string): InquiryNotificationRecoveryData {
  const c = F04_MOUNT_COPY[locale === 'en' ? 'en' : 'zh-CN']
  return {
    inquiryCode: selected?.id ?? c.pendingCode,
    state,
    buyerName: selected?.buyerName ?? c.pendingBuyer,
    buyerEmail: selected?.email ?? '—',
    channelLabel: selected ? channelText(selected.channel, locale) : c.pendingChannel,
    assignedTeam: selected?.owner,
    buyerNote: selected?.summary ?? null,
    attachments: [],
  }
}

const STATUS_KEYS: readonly InquiryStatusFilter[] = ['all', 'new', 'processing', 'quoted', 'negotiating', 'won', 'spam']

function useDrawerFocus() {
  const opener = useRef<HTMLButtonElement | null>(null)
  const openFrom = (open: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
    opener.current = event.currentTarget
    open()
  }

  function restoreFocus(event: Event) {
    const button = opener.current
    opener.current = null
    if (!button?.isConnected || button.disabled || button.closest('[hidden], [inert], [aria-disabled="true"], [aria-hidden="true"]')) return
    if (button.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return
    button.focus()
    if (button.ownerDocument.activeElement === button) event.preventDefault()
  }

  return { openFrom, restoreFocus }
}

interface LivePendingField {
  readonly key: string
  readonly kind: 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'
  readonly label: string
}

export interface LiveInquiryListItem {
  readonly id: string
  readonly reference?: string | null
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly buyerCountry: string | null
  readonly buyerEmail: string | null
  readonly buyerPhone: string | null
  readonly shippingAddress?: string | null
  readonly hasShippingAddress?: boolean
  readonly preferredCallTime?: string | null
  readonly channel: string
  readonly status: string
  readonly assigneeId: string | null
  readonly isMine: boolean
  readonly assigneeName?: string
  readonly messagePreview: string
  readonly receivedAtIso: string
  readonly piiRedacted: boolean
  readonly buyerErased?: boolean
  readonly hasCustomer?: boolean
  readonly insight?: InquiryInsight
  readonly newBuyerMessage?: boolean
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
}

export interface InitialSalesInboxPayload {
  readonly items: readonly LiveInquiryListItem[]
  readonly total?: number
  readonly matched?: number
  readonly statusCounts?: InboxTotals['statusCounts']
}

function mapDbStatusToFilter(dbStatus: string): ConcreteInquiryStatus {
  if (dbStatus === 'NEW') return 'new'
  if (dbStatus === 'QUOTED') return 'quoted'
  if (dbStatus === 'NEGOTIATING') return 'negotiating'
  if (dbStatus === 'WON') return 'won'
  if (dbStatus === 'SPAM') return 'spam'
  return 'processing'
}

function inboxCounts({ total, statusCounts }: InboxTotals): Record<InquiryStatusFilter, number> {
  const { NEW, QUOTED, NEGOTIATING, WON, SPAM } = statusCounts
  return { all: total, new: NEW, processing: total - NEW - QUOTED - NEGOTIATING - WON - SPAM, quoted: QUOTED, negotiating: NEGOTIATING, won: WON, spam: SPAM }
}

function toDesktopRow(item: LiveInquiryListItem, locale: string): DesktopInquiryRow {
  const en = locale === 'en'
  const redactedLabel = en ? 'Redacted (read-only role)' : '只读角色已脱敏'
  return {
    id: item.id,
    ...(item.reference ? { reference: item.reference } : {}),
    buyerName: item.buyerName ?? (en ? 'Website Buyer' : '网站询盘买家'),
    company: item.buyerCompany ?? '—',
    country: item.buyerCountry ? regionName(locale, item.buyerCountry) : '—',
    ...(item.buyerErased ? { buyerErased: true } : {}),
    ...(item.sellerNameMissing ? { sellerNameMissing: true } : {}),
    ...(item.sellerNameSeen ? { sellerNameSeen: item.sellerNameSeen } : {}),
    email: item.piiRedacted ? redactedLabel : (item.buyerEmail ?? '—'),
    phone: item.piiRedacted ? redactedLabel : (item.buyerPhone ?? '—'),
    ...(item.piiRedacted && item.hasShippingAddress
      ? { shippingAddress: redactedLabel }
      : item.shippingAddress
        ? { shippingAddress: item.shippingAddress }
        : {}),
    ...(item.preferredCallTime ? { preferredCallTime: item.preferredCallTime } : {}),
    channel: item.channel,
    source: channelText(item.channel, locale),
    history: en ? 'Direct intake' : '站点直达进件',
    owner: item.isMine ? (en ? 'Assigned to you' : '本人接单') : item.assigneeId ? (en ? 'Assigned' : '已指派') : en ? 'Unassigned' : '待认领',
    receivedLabel: <LocalTime iso={item.receivedAtIso} />,
    summary: item.messagePreview,
    status: mapDbStatusToFilter(item.status),
    ...(item.status === 'QUARANTINED' ? { quarantined: true } : {}),
    ...(item.status === 'LOST' ? { lost: true } : {}),
    ...(item.hasCustomer ? { hasCustomer: true } : {}),
    mine: item.isMine,
    assigned: Boolean(item.assigneeId),
    ...(item.assigneeName ? { assigneeName: item.assigneeName } : {}),
    insight: item.insight,
    newBuyerMessage: item.newBuyerMessage,
  }
}

function buildQuoteHandoffHref(inquiry: DesktopInquiryRow, quoteDraftId: string | null): string {
  const parts: string[] = []
  if (quoteDraftId) {
    parts.push(`quoteId=${encodeURIComponent(quoteDraftId)}`)
  }
  parts.push(`fromInquiry=${encodeURIComponent(inquiry.id)}`)
  if (inquiry.buyerName && inquiry.buyerName !== '—') {
    parts.push(`buyer=${encodeURIComponent(inquiry.buyerName)}`)
  }
  if (inquiry.company && inquiry.company !== '—') {
    parts.push(`company=${encodeURIComponent(inquiry.company)}`)
  }
  // a new draft opens in its editor; without one the workbench takes over the inquiry
  const page = quoteDraftId ? `/quotes/editor/${encodeURIComponent(quoteDraftId)}` : '/quotes'
  return `${page}?${parts.join('&')}`
}

const LIVE_INQ_COPY = {
  'zh-CN': {
    // 注意：主区按钮文案严禁包含 发送/套用/起草/使用模板/编辑 等锁测敏感词
    loadInbox: '读取收件箱',
    claimInquiry: '认领接单',
    assignedToYou: '负责人：您',
    assignedTo: '负责人：{name}',
    aColleague: '同事',
    claimFirstNotice: '请先认领：认领后才能回复这条询盘。',
    otherAssignee: '这条询盘已分配给同事，只有负责人可以回复。',
    erasedNotice: '买家的数据已删除，无法再回复这条询盘。',
    signedOut: '登录已失效，请重新登录。',
    signInAction: '重新登录',
    subjectLabel: '邮件主题（买家语言）',
    bodyLabel: '回复正文（买家语言）',
    translationLabel: '商户中文对照',
    defaultTranslation: '感谢您的询盘，以下为技术确认信息。单价：[待确认]。',
    pendingHeading: '待人工确认商业承诺项（未清零前不可排入代发队列）',
    clearPendingAction: '我已核实并填清全部价格与交期承诺',
    saveDraftAction: '保存回复草稿',
    sendBlockedPending: '请先确认上方的待确认项，才能发送。',
    sendBlockedTick: '请先勾选“我已逐句读过”，才能发送。',
    approveQueueAction: '批准并排入平台代发队列',
    noBuyerEmail: '未发送：这条询盘没有可用的买家邮箱。',
    templateStart: '框里的起始文字是固定模板，不是 AI 写的。',
    writeReply: '写回复（可用 AI 起草）',
    sandboxReceipt: '已排入平台代发队列（状态：等待发送 · 沙盒队列，未连接外部真实邮件通道，不虚报已送达）。',
    sentReceipt: '邮件服务已接收，回复已发给买家。',
    failedReceipt: '回复没有发出：邮件服务未接收，可到通知恢复页重发。',
    errorGeneric: '操作暂未完成，请确认询盘认领状态或待填商业条款。',
    followupTitle: '询盘跟进状态流转与转报价交接',
    currentStatusLabel: '当前跟进状态：',
    markProcessing: '标记跟进中',
    markNegotiating: '标记洽谈中',
    markQuoted: '标记已报价',
    markWon: '标记已成交',
    markLost: '标记流失',
    reopen: '重新打开',
    reopened: '已重新打开并保存。',
    lostReason: '流失原因（选填，存为内部备注）',
    lostSaved: '已标记流失并保存。',
    lostLabel: '已流失',
    markSpam: '归档垃圾询盘',
    notSpam: '不是垃圾询盘',
    notSpamDone: '已恢复，不再标记为垃圾询盘。',
    quarantine: '隔离待复核',
    quarantined: '已隔离，等待复核。隔离期间不会给买家发信；点“标记跟进中”可取消隔离。',
    restoreFailed: '未恢复，请核对当前成员权限或稍后再试。',
    openQuoteWorkbench: '带上下文跳转报价工作台',
    persistedProcessing: '已认领接单并流转为「处理中」（服务端已落库）。',
    statusKept: {
      QUOTED: '已分给你。状态未改变，仍是「已报价」。',
      NEGOTIATING: '已分给你。状态未改变，仍是「洽谈中」。',
      WON: '已分给你。状态未改变，仍是「已成交」。',
      LOST: '已分给你。状态未改变，仍是「已流失」。',
    },
    localStagePrefix: '已在当前工作台视图标记为「',
    localStageSuffix: '」（本地会话阶段，未发起远端写库请求）。',
    unsavedStageSuffix: '」，但无法连接服务器，尚未确认保存。请刷新后再试。',
    assignFailed: '认领并更新跟进状态失败，请核对当前成员权限或稍后再试。',
    statusSaved: '跟进状态已保存。',
    statusConflict: '状态未保存：当前阶段不能直接改为该状态。请重新载入收件箱核对。',
    statusFailed: '状态未保存，请核对当前成员权限或稍后再试。',
    exportNote: '导出需要导出权限和两步验证码，每次导出都会记入审计日志。',
    openExport: '前往安全导出',
    quoteDraftCreated: '已为当前询盘创建关联私有报价草稿（状态：草稿），可前往报价工作台补齐已确认单价。',
    quoteContextReady: '已准备买家与询盘上下文交接参数，点击下方链接前往报价工作台建单。',
    quoteDraftFailed: '未能自动创建关联报价草稿（需先认领该询盘并具备报价权限）；你仍可直接跳转报价工作台手动建单。',
    teamNotesLink: '打开团队备注与标签',
  },
  en: {
    loadInbox: 'Load inbox',
    claimInquiry: 'Claim inquiry',
    assignedToYou: 'Assigned to you',
    assignedTo: 'Assigned to {name}',
    aColleague: 'a colleague',
    claimFirstNotice: 'Claim it first: only its assignee replies to this inquiry.',
    otherAssignee: 'Only the assignee replies to this inquiry, and it is assigned to a colleague.',
    erasedNotice: "The buyer's data has been erased, so this inquiry cannot be replied to.",
    signedOut: 'Your session has expired. Please sign in again.',
    signInAction: 'Sign in',
    subjectLabel: 'Reply Subject (Buyer Language)',
    bodyLabel: 'Reply Body (Buyer Language)',
    translationLabel: 'Merchant Language Reference',
    defaultTranslation: 'Merchant reference: technical confirmation prepared; unit price pending verification [TBD].',
    pendingHeading: 'Pending Commercial Commitments (must be resolved before queuing)',
    clearPendingAction: 'Mark commercial fields verified & completed',
    saveDraftAction: 'Save reply draft',
    sendBlockedPending: 'Confirm the pending items above before sending.',
    sendBlockedTick: 'Tick “I have read every sentence” before sending.',
    approveQueueAction: 'Approve & queue reply',
    noBuyerEmail: 'Not sent: this inquiry has no buyer email address.',
    templateStart: 'The starting text in the box is a fixed template, not written by AI.',
    writeReply: 'Write the reply (AI draft available)',
    sandboxReceipt: 'Queued in platform outbound queue (Status: QUEUED · Sandbox queue; external mail transport not connected).',
    sentReceipt: 'The mail service accepted your reply to the buyer.',
    failedReceipt: 'The reply was not sent: the mail service did not accept it. Resend it from notification recovery.',
    errorGeneric: 'Could not complete inquiry action. Check assignment or pending commercial fields.',
    followupTitle: 'Follow-up Status Transitions & Quote Handoff',
    currentStatusLabel: 'Current status:',
    markProcessing: 'Mark in progress',
    markNegotiating: 'Mark negotiating',
    markQuoted: 'Mark quoted',
    markWon: 'Mark won',
    markLost: 'Mark lost',
    reopen: 'Reopen',
    reopened: 'Reopened and saved.',
    lostReason: 'Why it was lost (optional, kept as an internal note)',
    lostSaved: 'Marked lost and saved.',
    lostLabel: 'Lost',
    markSpam: 'Archive as spam',
    notSpam: 'Not spam',
    notSpamDone: 'Restored. It is no longer marked as spam.',
    quarantine: 'Quarantine',
    quarantined: 'Quarantined for review. Nothing is sent to the buyer meanwhile; Mark in progress takes it out again.',
    restoreFailed: 'Not restored. Check your permission or try again.',
    openQuoteWorkbench: 'Open Quote Workbench with context',
    persistedProcessing: 'Inquiry claimed and moved to In progress (persisted on server).',
    statusKept: {
      QUOTED: 'Assigned to you. The status was not changed: it stays Quoted.',
      NEGOTIATING: 'Assigned to you. The status was not changed: it stays Negotiating.',
      WON: 'Assigned to you. The status was not changed: it stays Won.',
      LOST: 'Assigned to you. The status was not changed: it stays Lost.',
    },
    localStagePrefix: 'Marked as "',
    localStageSuffix: '" in the current workbench view (local session stage; no server mutation sent).',
    unsavedStageSuffix: '" in this view only: the server could not be reached, so it is not confirmed as saved. Refresh and try again.',
    assignFailed: 'Could not claim or update inquiry status. Verify your assignment permissions.',
    statusSaved: 'Status saved.',
    statusConflict: 'Not saved: this stage cannot change to that status. Load the inbox again to check.',
    statusFailed: 'Status not saved. Check your permissions or try again later.',
    exportNote: 'Exporting needs the export permission and your two-factor code. Every export is recorded in the audit log.',
    openExport: 'Go to secure export',
    quoteDraftCreated: 'Created a private linked quote draft (Status: DRAFT). Continue in Quote Workbench to fill approved pricing.',
    quoteContextReady: 'Prepared inquiry and buyer handoff context. Open Quote Workbench via the link below.',
    quoteDraftFailed: 'Could not create linked quote draft (claim the inquiry first and verify quote permissions). Direct handoff link remains available.',
    teamNotesLink: 'Open team notes and tags',
  },
} as const

interface FollowupOverride {
  readonly status: ConcreteInquiryStatus
  readonly lost?: boolean
  readonly quarantined?: boolean
  readonly mine?: boolean
  readonly owner?: string
}

export interface SalesInquiriesDesktopProps {
  /** false hides the matching buttons; the server refuses the same */
  readonly canReply?: boolean
  /** a sales member claims an inquiry before answering it, as on the phone and in the studio */
  readonly claimFirst?: boolean
  /** false hides "create quote", which needs quote.create besides canReply */
  readonly canCreateQuote?: boolean
  readonly canExport?: boolean
  /** false: the member may not assign an inquiry to a colleague */
  readonly mayAssign?: boolean
  locale: string
  initialState?: DesktopViewState
  escalationHref: string
  escalationLabel: string
  items?: readonly DesktopInquiryRow[]
  initialInbox?: InitialSalesInboxPayload | null
  readAssignedAction?: typeof readAssignedAction
  readMessageAction?: typeof readMessageAction
  liveEnabled?: boolean
  /** Read the inbox as soon as the page opens. */
  readonly autoLoad?: boolean
  /** The address asks for the unanswered ones only; `initialInbox` was read that way */
  readonly initialUnanswered?: InboxNarrow
  onInquiryStatusChange?: (payload: { inquiryId: string; status: ConcreteInquiryStatus; source: 'api_assign' | 'api_patch' | 'local_stage' }) => void
  onConvertToQuote?: (payload: { inquiryId: string; buyerName: string; company: string; email: string; quoteDraftId: string | null; href: string }) => void
}

export function SalesInquiriesDesktop({
  locale,
  initialState = 'empty',
  escalationHref,
  escalationLabel,
  items,
  initialInbox,
  readAssignedAction,
  readMessageAction,
  liveEnabled = false,
  autoLoad = false,
  initialUnanswered = false,
  onInquiryStatusChange,
  onConvertToQuote,
  canReply = true,
  claimFirst = false,
  canExport = true,
  canCreateQuote = true,
  mayAssign = true,
}: SalesInquiriesDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.inquiries
  const lt = LIVE_INQ_COPY[locale === 'en' ? 'en' : 'zh-CN']

  const [viewState, setViewState] = useState<DesktopViewState>(initialState)
  const [statusFilter, setStatusFilter] = useState<InquiryStatusFilter>('all')
  const [localMineOnly, setLocalMineOnly] = useState(false)
  const assigned = useAssignedInquiries(readAssignedAction)
  const mineOnly = readAssignedAction ? assigned.view !== null : localMineOnly

  const initialMapped = useMemo(() => (initialInbox ? initialInbox.items.map((row) => toDesktopRow(row, locale)) : null), [initialInbox, locale])
  const [liveItems, setLiveItems] = useState<readonly DesktopInquiryRow[] | null>(initialMapped)
  const [statusOverrides, setStatusOverrides] = useState<Record<string, FollowupOverride>>({})
  const baseItems = liveItems ?? items
  const [inboxTotals, setInboxTotals] = useState<InboxTotals | null>(() =>
    initialInbox?.statusCounts && initialInbox.total !== undefined
      ? { total: initialInbox.total, matched: initialInbox.matched ?? initialInbox.total, statusCounts: initialInbox.statusCounts }
      : null,
  )
  const [inboxQuery, setInboxQuery] = useState('')
  const [unanswered, setUnanswered] = useState<InboxNarrow>(initialUnanswered)
  // kept over refresh, pages, tabs and searches: every read takes it
  const unansweredRef = useRef<InboxNarrow>(initialUnanswered)
  const [inboxPage, setInboxPage] = useState(1)
  // Contact details are hidden only from the read-only role, which also gets no claim button
  const [readOnlyRole, setReadOnlyRole] = useState(() => Boolean(initialInbox?.items.some((item) => item.piiRedacted)))
  const [signedOut, setSignedOut] = useState(false)

  useEffect(() => {
    if (!items) {
      setStatusOverrides({})
    }
  }, [items])

  const effectiveItems = useMemo(() => {
    if (!baseItems) return undefined
    const keys = Object.keys(statusOverrides)
    if (keys.length === 0) return baseItems
    return baseItems.map((row) => {
      const ov = statusOverrides[row.id]
      return ov ? { ...row, ...ov } : row
    })
  }, [baseItems, statusOverrides])

  function toggleMine() {
    if (!readAssignedAction) setLocalMineOnly((v) => !v)
    else if (assigned.view) assigned.close()
    else void assigned.load()
  }

  const [selectedId, setSelectedId] = useState<string | null>(items?.[0]?.id ?? null)
  // the row the member clicked; the list also selects one by itself
  const [openedId, setOpenedId] = useState<string | null>(null)
  const studioFocus = useDrawerFocus()
  const infoFocus = useDrawerFocus()
  const [studioOpen, setStudioOpen] = useState(false)
  // SSR inbox (D-55): select its first inquiry once mounted
  useEffect(() => {
    if (initialMapped?.[0]) setSelectedId(initialMapped[0].id)
  }, [initialMapped])
  const [infoMode, setInfoMode] = useState<InfoDrawerMode>(null)
  const [internalNote, setInternalNote] = useState('')

  const [studioBusy, setStudioBusy] = useState(false)
  const [followupBusy, setFollowupBusy] = useState(false)
  const [lostReason, setLostReason] = useState<{ readonly id: string; readonly text: string } | null>(null)
  const [fullMessage, setFullMessage] = useState<string | null>(null)
  const [studioThread, setStudioThread] = useState<{ id: string; entries: readonly InquiryThreadEntry[] } | null>(null)
  const [draftId, setDraftId] = useState<string | null>(null)
  const seen = useRef<SeenReply>(null)
  const seenLanguage = useRef<string | null>(null)
  /** the newest reply this screen has shown, or sent itself */
  const lastReply = useRef<string | null>(null)
  /** the saved draft was written by this screen, not only read */
  const wroteDraft = useRef(false)
  const [draftSubject, setDraftSubject] = useState('')
  const [draftBody, setDraftBody] = useState('')
  const [draftTranslation, setDraftTranslation] = useState('')
  /** the box differs from the saved draft */
  const unsaved = useRef(false)
  const [pendingFields, setPendingFields] = useState<readonly LivePendingField[]>([])
  // the member's tick on a model-written reply; ai_check is the one pending item only that tick clears
  const [aiChecked, setAiChecked] = useState(false)
  /** the box started from the template, whose price reads [TBD]: its open item goes with the placeholder */
  const templatePrice = useRef(false)
  const shownPending = templatePrice.current && !draftBody.includes('[TBD]') ? pendingFields.filter((f) => f.key !== 'unit_price') : pendingFields
  const openItems = shownPending.filter((f) => f.key !== 'ai_check')
  const needsTick = openItems.length < shownPending.length
  const sendBlocked = openItems.length > 0 || (needsTick && !aiChecked)
  const [deliveryEnv, setDeliveryEnv] = useState<string | null>(null)
  const [deliveryStatus, setDeliveryStatus] = useState<string | null>(null)
  const [studioError, setStudioError] = useState<string | null>(null)
  const [followupReceipt, setFollowupReceipt] = useState<{
    readonly kind: 'persisted' | 'local'
    readonly text: string
    readonly openQuotes?: readonly OpenQuote[]
  } | null>(null)
  const [followupError, setFollowupError] = useState<string | null>(null)
  const [taken, setTaken] = useState<{ readonly id: string; readonly text: string } | null>(null)
  const [quoteHandoff, setQuoteHandoff] = useState<{ readonly mode: string; readonly text: string; readonly quoteDraftId: string | null } | null>(null)
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  const [recoveryState, setRecoveryState] = useState<InquiryNotificationState>('email_failed')
  const [recoveryFeedback, setRecoveryFeedback] = useState<string | null>(null)
  const nt = F04_MOUNT_COPY[locale === 'en' ? 'en' : 'zh-CN']
  const notificationCopy = getInquiryNotificationCopy(locale)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const counts = useMemo(() => {
    if (!effectiveItems) return null
    // When the list holds only the newest inquiries, the figures come from the database
    if (inboxTotals && inboxTotals.total > effectiveItems.length) return inboxCounts(inboxTotals)
    const map: Record<InquiryStatusFilter, number> = {
      all: effectiveItems.length,
      new: 0,
      processing: 0,
      quoted: 0,
      negotiating: 0,
      won: 0,
      spam: 0,
    }
    for (const item of effectiveItems) {
      map[item.status] += 1
    }
    return map
  }, [effectiveItems, inboxTotals])

  const filtered = useMemo(() => filterInquiryRows(effectiveItems ?? [], statusFilter, mineOnly), [effectiveItems, statusFilter, mineOnly])
  const selected = assigned.view
    ? null
    : (filtered.find((r) => r.id === selectedId) ?? (studioOpen ? effectiveItems?.find((r) => r.id === selectedId) : undefined) ?? filtered[0] ?? null)

  const unclaimed = Boolean(claimFirst && liveEnabled && selected && !selected.mine)
  /** writing, drafting and sending a reply to the selected inquiry */
  const mayWrite = canReply && !unclaimed

  function clearFollowupFeedback() {
    setFollowupReceipt(null)
    setFollowupError(null)
    setQuoteHandoff(null)
  }

  // With more than one page, a tab is filtered in the database, so it reaches older inquiries too
  function handleStatusFilter(next: InquiryStatusFilter) {
    setStatusFilter(next)
    if (liveItems && inboxTotals && inboxTotals.total > LIST_PAGE_SIZE) void handleLoadInbox(inboxQuery, next === 'all' ? '' : next, 1)
  }

  function removeUnanswered() {
    unansweredRef.current = false
    setUnanswered(false)
    forgetUnanswered()
    void handleLoadInbox(inboxQuery, statusFilter === 'all' ? '' : statusFilter, 1)
  }

  /** Reads the list again and keeps the same inquiry selected. */
  async function refreshInbox(keepId: string) {
    await handleLoadInbox(inboxQuery, statusFilter === 'all' ? '' : statusFilter, inboxPage)
    setSelectedId(keepId)
  }

  // One read on arrival: after a reload or back, the search and page in the address; otherwise the real page
  // reads the first page when not already hydrated on SSR (phones use the mobile list instead)
  const loadOnArrival = useRef(handleLoadInbox)
  useEffect(() => {
    const last = rememberedInbox()
    if (last && (!initialInbox || last.query !== '' || last.page > 1)) void loadOnArrival.current(last.query, '', last.page)
    else if (autoLoad && !initialInbox) void loadOnArrival.current()
  }, [autoLoad, initialInbox])

  async function handleLoadInbox(query = inboxQuery, status: string = statusFilter === 'all' ? '' : statusFilter, page = inboxPage) {
    if (!liveEnabled || studioBusy) return
    setStudioBusy(true)
    try {
      const res = await fetch(inboxUrl(query, status, page, unansweredRef.current), { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      // the session ended: the list on screen is no longer this member's to read
      if (res.status === 401) {
        setSignedOut(true)
        setLiveItems(null)
        setInboxTotals(null)
        return
      }
      if (!res.ok) return
      setSignedOut(false)
      const data = (await res.json()) as { items: LiveInquiryListItem[] } & Partial<InboxTotals>
      setInboxQuery(query)
      setInboxPage(page)
      setReadOnlyRole(data.items.some((item) => item.piiRedacted))
      rememberInbox(query, page, undefined, unansweredRef.current)
      setInboxTotals(
        data.statusCounts && data.total !== undefined ? { total: data.total, matched: data.matched ?? data.total, statusCounts: data.statusCounts } : null,
      )
      const mapped = data.items.map((row) => toDesktopRow(row, locale))
      setStatusOverrides({})
      setLiveItems(mapped)
      if (mapped[0]) setSelectedId(mapped[0].id)
    } finally {
      setStudioBusy(false)
    }
  }

  async function handleClaimSelected() {
    if (!liveEnabled || !selected || studioBusy) return
    setStudioBusy(true)
    try {
      const res = await fetch(`/api/merchant/inquiries/${selected.id}/assign`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(CLAIM_ONLY_IF_FREE),
      })
      setTaken(null)
      if (!res.ok) {
        const refused = (await rightsRefusal(res, locale)) ?? (await refusedClaim(res, selected))
        // said next to the list button too, which works with the dialog closed
        if (refused) setTaken({ id: selected.id, text: refused })
        setStudioError(refused ?? lt.assignFailed)
      }
      if (res.ok) {
        setStudioError(null)
        markClaimed(selected)
      }
    } finally {
      setStudioBusy(false)
    }
  }

  function markClaimed(claimed: DesktopInquiryRow) {
    const assignedOwner = locale === 'en' ? 'Assigned to you' : '本人接单'
    const nextStatus: ConcreteInquiryStatus = claimed.status === 'new' ? 'processing' : claimed.status
    setStatusOverrides((prev) => ({
      ...prev,
      [claimed.id]: { status: nextStatus, mine: true, owner: assignedOwner },
    }))
    setLiveItems((prev) =>
      prev
        ? prev.map((r) => (r.id === claimed.id ? { ...r, mine: true, status: r.status === 'new' ? 'processing' : r.status, owner: assignedOwner } : r))
        : prev,
    )
  }

  function clearReplyBox() {
    unsaved.current = false
    seen.current = null
    seenLanguage.current = null
    wroteDraft.current = false
    setDraftId(null)
    setDraftSubject('')
    setDraftBody('')
    setDraftTranslation('')
    setPendingFields([])
    setAiChecked(false)
  }

  async function loadStudioDetail(inquiryId: string) {
    if (!liveEnabled) return
    setStudioBusy(true)
    setStudioError(null)
    setDeliveryEnv(null)
    setAiChecked(false)
    try {
      const res = await fetch(`/api/merchant/inquiries/${inquiryId}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!res.ok) return
      const data = (await res.json()) as {
        inquiry: { message: string; buyerName: string | null }
        draft: {
          id: string
          status?: string
          language?: string
          subject: string | null
          body: string
          translation: string | null
          pendingFields: LivePendingField[]
        } | null
        outboundMessages: Array<{ id?: string; kind?: string; deliveryEnvironment: string; status?: string }>
        thread?: readonly InquiryThreadEntry[]
      }
      setFullMessage(data.inquiry.message)
      lastReply.current = newestReplyId(data.outboundMessages)
      setStudioThread(data.thread ? { id: inquiryId, entries: data.thread } : null)
      // a sent (or discarded) draft is history: it never comes back as text to edit
      if (data.draft?.status === 'SENT' || data.draft?.status === 'DISCARDED') {
        clearReplyBox()
      } else if (data.draft) {
        unsaved.current = false
        seen.current = seenReply(data.draft)
        seenLanguage.current = data.draft.language ?? null
        wroteDraft.current = false
        setDraftId(data.draft.id)
        setDraftSubject(data.draft.subject ?? '')
        templatePrice.current = false
        setDraftBody(data.draft.body)
        setDraftTranslation(data.draft.translation ?? '')
        setPendingFields(data.draft.pendingFields ?? [])
      } else {
        seen.current = null
        seenLanguage.current = null
        setDraftId(null)
        setDraftSubject(`Re: Inquiry from ${data.inquiry.buyerName ?? 'Buyer'}`)
        templatePrice.current = true
        setDraftBody('Thank you for your inquiry. Please find our technical confirmation below. Unit price: [TBD].')
        setDraftTranslation(lt.defaultTranslation)
        setPendingFields([{ key: 'unit_price', kind: 'PRICE', label: locale === 'en' ? 'Unit Price' : '单价' }])
      }
      // the automatic receipt mail is not a reply from the merchant
      const reply = data.outboundMessages.find((mail) => mail.kind !== 'RECEIPT')
      if (reply) {
        setDeliveryEnv(reply.deliveryEnvironment)
        setDeliveryStatus(reply.status ?? null)
      }
    } finally {
      setStudioBusy(false)
    }
  }

  function handleOpenStudio() {
    clearFollowupFeedback()
    if (selected) {
      setSelectedId(selected.id)
    }
    setStudioOpen(true)
    if (liveEnabled && selected) {
      void loadStudioDetail(selected.id)
    }
  }

  function applyAiDraft(draft: AiReplyText) {
    templatePrice.current = false
    unsaved.current = true
    setDraftSubject(draft.subject)
    setDraftBody(draft.body)
    setDraftTranslation(draft.translation)
    setPendingFields(draft.pendingFields)
    // the tick was given to the text that was there before
    setAiChecked(false)
  }

  async function handleSaveStudioDraft(): Promise<{ id: string; pendingFields: LivePendingField[] } | undefined> {
    if (!liveEnabled || !selected || studioBusy) return
    setStudioBusy(true)
    setStudioError(null)
    // what goes to the buyer is what the box shows, so a filled-in default is shown too
    const subject = draftSubject.trim() || 'Re: Export Inquiry'
    const body = draftBody.trim() || 'Thank you for your inquiry.'
    setDraftSubject((typed) => (typed.trim() ? typed : subject))
    try {
      const res = await fetch(`/api/merchant/inquiries/${selected.id}/reply-draft`, {
        method: 'PUT',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', ...seenHeader(seen.current) },
        body: JSON.stringify({
          // the language of what was typed, not of the dashboard
          language: (detectMessageLanguage(draftBody) ?? seenLanguage.current ?? 'en').replace(/^zh$/, 'zh-CN'),
          tone: 'DETAILED',
          subject,
          body,
          translation: draftTranslation.trim() || null,
          translationLocale: draftTranslation.trim() ? (locale === 'en' ? 'en' : 'zh-CN') : null,
          pendingFields: aiChecked ? openItems : shownPending,
          ...(aiChecked ? { aiChecked: true } : {}),
        }),
      })
      if (!res.ok) {
        const words = replySaveWords(locale)
        setStudioError((await rightsRefusal(res, locale)) ?? ((await changedMeanwhile(res)) ? words.changed : words.notSaved))
        return
      }
      const saved = (await res.json()) as { draft: { id: string; pendingFields: LivePendingField[] } }
      setDraftId(saved.draft.id)
      setPendingFields(saved.draft.pendingFields)
      unsaved.current = false
      seen.current = seenReply({ subject, body })
      forgetAiAnswer(aiReplyKey(selected.id))
      wroteDraft.current = true
      return saved.draft
    } catch {
      setStudioError(replySaveWords(locale).notSaved)
    } finally {
      setStudioBusy(false)
    }
  }

  async function handleApproveAndQueueReply() {
    if (!liveEnabled || !selected || sendBlocked || studioBusy || !draftBody.trim()) return
    // What is on screen is what goes out: a new or changed reply is saved first
    let sendId = draftId
    // one that was only read is saved too: a change somebody else made meanwhile is told instead of sent
    if (!sendId || unsaved.current || !wroteDraft.current) {
      const saved = await handleSaveStudioDraft()
      if (!saved || saved.pendingFields?.length) return
      sendId = saved.id
    }
    setStudioBusy(true)
    setStudioError(null)
    try {
      const res = await fetch(`/api/merchant/inquiries/${selected.id}/reply-send`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', ...seenHeader(seen.current), ...lastReplyHeader(lastReply.current) },
        body: JSON.stringify({
          draftId: sendId,
          idempotencyKey: `ui-reply-${sendId.slice(0, 18)}`,
        }),
      })
      const other = await newerReply(res, locale)
      if (other) {
        // they have read it now: the next press is on purpose
        lastReply.current = other.id
        setStudioError(other.text)
        return
      }
      if (!res.ok) {
        // 412: there is no buyer email address to send to
        setStudioError((await rightsRefusal(res, locale)) ?? (res.status === 412 ? lt.noBuyerEmail : ((await refusedSendText(res, locale)) ?? lt.errorGeneric)))
        return
      }
      const sent = (await res.json()) as { outboundMessage: { id?: string; deliveryEnvironment: string; status?: string } }
      lastReply.current = sent.outboundMessage.id ?? lastReply.current
      setDeliveryEnv(sent.outboundMessage.deliveryEnvironment)
      setDeliveryStatus(sent.outboundMessage.status ?? null)
      if (sent.outboundMessage.status === 'FAILED') {
        // that draft is spent: the next try saves the text as a new one
        setDraftId(null)
        seen.current = null
        wroteDraft.current = false
      } else clearReplyBox()
    } catch {
      setStudioError(lt.errorGeneric)
    } finally {
      setStudioBusy(false)
    }
  }

  const statusLabel = (row: DesktopInquiryRow) =>
    row.quarantined && row.status === 'processing'
      ? locale === 'en'
        ? 'Quarantined'
        : '待复核（已隔离）'
      : row.lost && row.status === 'processing'
        ? lt.lostLabel
        : t.filters[row.status]

  /** Out of spam or the review box, back to the status it had; nobody is assigned. */
  async function handleNotSpam() {
    if (!selected || followupBusy) return
    const id = selected.id
    const quarantined = selected.quarantined === true
    setFollowupError(null)
    setFollowupReceipt(null)
    setFollowupBusy(true)
    try {
      const res = await fetch(`/api/merchant/inquiries/${id}/${quarantined ? 'release' : 'spam/undo'}`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(quarantined ? { sourceBox: 'quarantine', targetBox: 'inbox', restore: true } : { restore: true }),
      })
      if (!res.ok) {
        setFollowupError(lt.restoreFailed)
        return
      }
      const body = (await res.json().catch(() => null)) as { status?: string } | null
      const status = mapDbStatusToFilter(body?.status ?? 'NEW')
      setStatusOverrides((prev) => ({ ...prev, [id]: { ...prev[id], status, lost: body?.status === 'LOST', quarantined: false } }))
      setLiveItems((prev) => (prev ? prev.map((r) => (r.id === id ? { ...r, status, lost: body?.status === 'LOST', quarantined: false } : r)) : prev))
      setFollowupReceipt({ kind: 'persisted', text: lt.notSpamDone })
      onInquiryStatusChange?.({ inquiryId: id, status, source: 'api_patch' })
    } catch {
      setFollowupError(lt.restoreFailed)
    } finally {
      setFollowupBusy(false)
    }
  }

  /** Closes it as lost; the reason, when given, is stored with it as an internal note. */
  async function handleMarkLost() {
    if (!selected || followupBusy) return
    const id = selected.id
    const reason = lostReason?.id === id ? lostReason.text.trim() : ''
    setFollowupError(null)
    setFollowupReceipt(null)
    setFollowupBusy(true)
    try {
      const res = await fetch(`/api/merchant/inquiries/${id}`, {
        method: 'PATCH',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'LOST', ...(reason ? { note: reason } : {}) }),
      })
      if (!res.ok) {
        setFollowupError(res.status === 409 ? lt.statusConflict : lt.statusFailed)
        return
      }
      const body = (await res.json().catch(() => null)) as { openQuotes?: readonly OpenQuote[] } | null
      const change = { status: 'processing', lost: true, quarantined: false } as const
      setStatusOverrides((prev) => ({ ...prev, [id]: { ...prev[id], ...change } }))
      setLiveItems((prev) => (prev ? prev.map((r) => (r.id === id ? { ...r, ...change } : r)) : prev))
      setFollowupReceipt({ kind: 'persisted', text: lt.lostSaved, openQuotes: body?.openQuotes ?? [] })
      setLostReason(null)
      onInquiryStatusChange?.({ inquiryId: id, status: 'processing', source: 'api_patch' })
    } catch {
      setFollowupError(lt.statusFailed)
    } finally {
      setFollowupBusy(false)
    }
  }

  /** A lost inquiry goes back to the status it had. */
  async function handleReopen() {
    if (!selected || followupBusy) return
    const id = selected.id
    setFollowupError(null)
    setFollowupReceipt(null)
    setFollowupBusy(true)
    try {
      const res = await fetch(`/api/merchant/inquiries/${id}`, {
        method: 'PATCH',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reopen: true }),
      })
      if (!res.ok) {
        setFollowupError(res.status === 409 ? lt.statusConflict : lt.statusFailed)
        return
      }
      const stored = ((await res.json().catch(() => null)) as { inquiry?: { status?: string } } | null)?.inquiry?.status
      const change = { status: mapDbStatusToFilter(stored ?? 'IN_PROGRESS'), lost: false, quarantined: false }
      setStatusOverrides((prev) => ({ ...prev, [id]: { ...prev[id], ...change } }))
      setLiveItems((prev) => (prev ? prev.map((r) => (r.id === id ? { ...r, ...change } : r)) : prev))
      setFollowupReceipt({ kind: 'persisted', text: lt.reopened })
      onInquiryStatusChange?.({ inquiryId: id, status: change.status, source: 'api_patch' })
    } catch {
      setFollowupError(lt.statusFailed)
    } finally {
      setFollowupBusy(false)
    }
  }

  async function handleFollowupStatusTransition(target: ConcreteInquiryStatus | 'quarantine') {
    // held for review: stored apart from spam, shown among the open inquiries
    const quarantined = target === 'quarantine'
    const targetStatus = quarantined ? 'processing' : target
    if (!selected || followupBusy) return
    setFollowupError(null)
    setFollowupReceipt(null)

    if (!quarantined && targetStatus === 'processing' && liveEnabled && UUID_RE.test(selected.id)) {
      setFollowupBusy(true)
      try {
        // claiming alone leaves a spam or quarantined inquiry where it is
        if (selected.status === 'spam' || selected.quarantined) {
          const released = await fetch(`/api/merchant/inquiries/${selected.id}/release`, {
            method: 'POST',
            mode: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sourceBox: 'quarantine', targetBox: 'inbox' }),
          })
          if (!released.ok) {
            setFollowupError(lt.restoreFailed)
            return
          }
        }
        const res = await fetch(`/api/merchant/inquiries/${selected.id}/assign`, {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(CLAIM_ONLY_IF_FREE),
        })
        if (!res.ok) {
          const rights = await rightsRefusal(res, locale)
          if (rights) setTaken({ id: selected.id, text: rights })
          setFollowupError(rights ?? (await refusedClaim(res, selected)) ?? lt.assignFailed)
          return
        }
        const assignedOwner = locale === 'en' ? 'Assigned to you' : '本人接单'
        // claiming moves only a new inquiry: show the status the server holds, not the one the button names
        const stored = ((await res.json().catch(() => null)) as { inquiry?: { status?: string } } | null)?.inquiry?.status
        const kept = stored === 'QUOTED' || stored === 'NEGOTIATING' || stored === 'WON' || stored === 'LOST' ? stored : null
        // LOST sits under the In progress tab of this list
        const status: ConcreteInquiryStatus = kept === 'QUOTED' ? 'quoted' : kept === 'NEGOTIATING' ? 'negotiating' : kept === 'WON' ? 'won' : 'processing'
        setStatusOverrides((prev) => ({
          ...prev,
          [selected.id]: { status, lost: kept === 'LOST', quarantined: false, mine: true, owner: assignedOwner },
        }))
        setLiveItems((prev) =>
          prev
            ? prev.map((r) => (r.id === selected.id ? { ...r, status, lost: kept === 'LOST', quarantined: false, mine: true, owner: assignedOwner } : r))
            : prev,
        )
        setFollowupReceipt({ kind: 'persisted', text: kept ? lt.statusKept[kept] : lt.persistedProcessing })
        onInquiryStatusChange?.({ inquiryId: selected.id, status, source: 'api_assign' })
      } catch {
        setFollowupError(lt.assignFailed)
      } finally {
        setFollowupBusy(false)
      }
      return
    }

    const markLocally = (suffix: string) => {
      setStatusOverrides((prev) => ({ ...prev, [selected.id]: { ...prev[selected.id], status: targetStatus } }))
      setLiveItems((prev) => (prev ? prev.map((r) => (r.id === selected.id ? { ...r, status: targetStatus } : r)) : prev))
      setFollowupReceipt({ kind: 'local', text: `${lt.localStagePrefix}${t.filters[targetStatus]}${suffix}` })
      onInquiryStatusChange?.({ inquiryId: selected.id, status: targetStatus, source: 'local_stage' })
    }

    const stored = quarantined
      ? 'quarantine'
      : ({ spam: 'SPAM', quoted: 'QUOTED', negotiating: 'NEGOTIATING', won: 'WON' } as Partial<Record<ConcreteInquiryStatus, string>>)[targetStatus]
    if (stored && liveEnabled && UUID_RE.test(selected.id)) {
      setFollowupBusy(true)
      try {
        const res = await fetch(`/api/merchant/inquiries/${selected.id}`, {
          method: 'PATCH',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: stored }),
        })
        if (!res.ok) {
          setFollowupError(res.status === 409 ? lt.statusConflict : lt.statusFailed)
          return
        }
        setStatusOverrides((prev) => ({ ...prev, [selected.id]: { ...prev[selected.id], status: targetStatus, lost: false, quarantined } }))
        setLiveItems((prev) => (prev ? prev.map((r) => (r.id === selected.id ? { ...r, status: targetStatus, lost: false, quarantined } : r)) : prev))
        setFollowupReceipt({ kind: 'persisted', text: quarantined ? lt.quarantined : lt.statusSaved })
        onInquiryStatusChange?.({ inquiryId: selected.id, status: targetStatus, source: 'api_patch' })
      } catch {
        // 连不上服务器：洽谈中只留本次会话标记，回执写明尚未确认保存；其余状态报错
        if (targetStatus === 'negotiating') markLocally(lt.unsavedStageSuffix)
        else setFollowupError(lt.statusFailed)
      } finally {
        setFollowupBusy(false)
      }
      return
    }

    markLocally(lt.localStageSuffix)
  }

  /** A refused claim in words; a row a colleague took since the list was read is shown as theirs. */
  async function refusedClaim(res: Response, row: DesktopInquiryRow): Promise<string | null> {
    const refusal = await claimRefusal(res, row.id, locale)
    if (refusal?.reason === 'assigned_elsewhere') {
      const change = {
        assigned: true,
        mine: false,
        owner: refusal.assigneeName ?? assignedWord(locale),
        ...(refusal.assigneeName ? { assigneeName: refusal.assigneeName } : {}),
      } as const
      setStatusOverrides((prev) => ({ ...prev, [row.id]: { ...prev[row.id], status: row.status, ...change } }))
      setLiveItems((prev) => (prev ? prev.map((r) => (r.id === row.id ? { ...r, ...change } : r)) : prev))
    }
    return refusal?.message ?? null
  }

  async function handleConvertToQuote() {
    if (!selected || followupBusy) return
    setFollowupError(null)
    setQuoteHandoff(null)

    if (liveEnabled && UUID_RE.test(selected.id)) {
      setFollowupBusy(true)
      try {
        const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' }
        if (typeof window !== 'undefined' && window.location?.origin) {
          reqHeaders.Origin = window.location.origin
        }
        // the draft needs the inquiry to be the member's own: claim one that nobody holds, never a colleague's
        if (selected.mine === false && selected.assigned === false && selected.status !== 'spam' && !selected.quarantined) {
          const claimed = await fetch(`/api/merchant/inquiries/${selected.id}/assign`, {
            method: 'POST',
            mode: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...CLAIM_ONLY_IF_FREE, forQuote: true }),
          })
          if (!claimed.ok) {
            setFollowupError((await refusedClaim(claimed, selected)) ?? lt.assignFailed)
            return
          }
          markClaimed(selected)
        }
        const res = await fetch(`/api/merchant/inquiries/${selected.id}/quote-drafts`, {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: reqHeaders,
          body: JSON.stringify({
            currency: 'USD',
            idempotencyKey: `ui-inq-quote-${selected.id}`,
          }),
        })
        if (!res.ok) {
          setFollowupError(lt.quoteDraftFailed)
          return
        }
        const created = (await res.json()) as { id: string; status: string }
        const href = buildQuoteHandoffHref(selected, created.id)
        setStatusOverrides((prev) => ({
          ...prev,
          [selected.id]: { ...prev[selected.id], status: 'quoted' },
        }))
        setLiveItems((prev) => (prev ? prev.map((r) => (r.id === selected.id ? { ...r, status: 'quoted' } : r)) : prev))
        setQuoteHandoff({ mode: created.id, text: lt.quoteDraftCreated, quoteDraftId: created.id })
        onConvertToQuote?.({
          inquiryId: selected.id,
          buyerName: selected.buyerName,
          company: selected.company,
          email: selected.email,
          quoteDraftId: created.id,
          href,
        })
      } catch {
        setFollowupError(lt.quoteDraftFailed)
      } finally {
        setFollowupBusy(false)
      }
      return
    }

    const href = buildQuoteHandoffHref(selected, null)
    setStatusOverrides((prev) => ({
      ...prev,
      [selected.id]: { ...prev[selected.id], status: 'quoted' },
    }))
    setQuoteHandoff({ mode: 'context-ready', text: lt.quoteContextReady, quoteDraftId: null })
    onConvertToQuote?.({
      inquiryId: selected.id,
      buyerName: selected.buyerName,
      company: selected.company,
      email: selected.email,
      quoteDraftId: null,
      href,
    })
  }

  const buyerInfo = (
    <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <h2 className="type-h3 border-b border-line pb-3 text-ink">{t.panes.buyerInfoTitle}</h2>
      <div className="space-y-2">
        {selected?.reference ? <DataRow label={locale === 'en' ? 'Reference' : '编号'} value={selected.reference} /> : null}
        <DataRow label={t.panes.buyerFields.company} value={selected?.company ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.email} value={selected?.email ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.phone} value={selected?.phone ?? copy.common.dash} />
        {selected?.shippingAddress ? (
          <DataRow
            label={locale === 'en' ? 'Shipping address' : '收货地址'}
            value={<span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{selected.shippingAddress}</span>}
          />
        ) : null}
        {selected?.preferredCallTime ? <DataRow label={locale === 'en' ? 'Preferred call time' : '预约通话时间'} value={selected.preferredCallTime} /> : null}
        <DataRow label={t.panes.buyerFields.source} value={selected?.source ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.history} value={selected?.history ?? copy.common.dash} />
        <DataRow label={t.panes.buyerFields.owner} value={selected?.owner ?? copy.common.dash} />
      </div>
      {liveItems && selected ? (
        <AssignColleague
          key={selected.id}
          inquiryId={selected.id}
          locale={locale}
          mayAssign={mayAssign}
          customer={selected.hasCustomer ? { company: selected.company === '—' ? null : selected.company } : null}
          onAssigned={() => void refreshInbox(selected.id)}
        />
      ) : null}
      <div className="mt-auto rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
        <p className="type-body-strong text-ink">{t.panes.internalNoteTitle}</p>
        <p className="type-caption mt-1 text-ink-muted">{t.panes.internalNoteHint}</p>
      </div>
    </div>
  )

  const infoContent =
    infoMode === 'export'
      ? { title: t.infoSheet.exportTitle, body: liveEnabled ? lt.exportNote : effectiveItems ? t.infoSheet.exportBody : t.infoSheet.exportNotLoaded }
      : infoMode === 'manual'
        ? { title: t.infoSheet.manualTitle, body: t.infoSheet.manualBody }
        : infoMode === 'sources'
          ? { title: t.infoSheet.sourcesTitle, body: t.infoSheet.sourcesBody }
          : null

  return (
    <div data-desktop-section="inquiries" className="mx-auto max-w-[1128px] space-y-5">
      {/* PageHeader — D02 (6:113) */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{t.title}</h1>
          <p className="type-body text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {liveEnabled ? (
            <Button
              type="button"
              variant="outline"
              data-action="load-inquiry-inbox"
              disabled={studioBusy || !!assigned.view}
              onClick={() => {
                setStatusFilter('all')
                void handleLoadInbox('', '', 1)
              }}
            >
              {lt.loadInbox}
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link href={escalationHref}>{escalationLabel}</Link>
          </Button>
          {canExport ? (
            <Button type="button" variant="outline" disabled={!!assigned.view} onClick={infoFocus.openFrom(() => setInfoMode('export'))}>
              {t.actions.exportCsv}
            </Button>
          ) : null}
          {canReply ? (
            <Button type="button" variant="default" onClick={infoFocus.openFrom(() => setInfoMode('manual'))}>
              {t.actions.manualEntry}
            </Button>
          ) : null}
          {canReply ? (
            <Button type="button" variant="default" onClick={infoFocus.openFrom(() => setInfoMode('sources'))}>
              {t.actions.connectSources}
            </Button>
          ) : null}
        </div>
      </header>

      {/* Filters — 7 态 SegmentedControl + 仅看我的勾选按钮 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!assigned.view ? (
          <SegmentedControl
            aria-label={t.filtersLabel}
            value={statusFilter}
            onValueChange={(next) => handleStatusFilter(next as InquiryStatusFilter)}
            className="max-w-full overflow-x-auto"
          >
            {STATUS_KEYS.map((key) => (
              <SegmentedControlItem key={key} value={key} className="flex-none gap-1.5 whitespace-nowrap">
                <span>{t.filters[key]}</span>
                <span aria-hidden={!counts} className="type-caption rounded-[var(--radius-pill)] bg-canvas px-1.5 py-0.5 tabular-nums text-ink-muted">
                  {counts?.[key] ?? copy.common.dash}
                </span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : null}

        <div className="flex items-center gap-2">
          {/* biome-ignore lint/a11y/useSemanticElements: 兼容既有 ReplyTemplates 锁测（main 内禁止原生 input），使用原生 button + role="checkbox" 与 aria-checked */}
          <button
            type="button"
            role="checkbox"
            aria-checked={mineOnly}
            onClick={toggleMine}
            className="ui-interactive inline-flex min-h-9 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-sm text-ink hover:bg-surface-hover"
          >
            <span
              aria-hidden="true"
              className={`inline-flex size-4 items-center justify-center rounded-[4px] border ${
                mineOnly ? 'border-brand bg-brand text-on-brand' : 'border-line-strong bg-surface text-transparent'
              }`}
            >
              <Icon name="check" size={12} />
            </span>
            <span className="type-body">{t.mineOnly}</span>
          </button>

          {selected && (selected.mine || selected.assigned) ? (
            // somebody has it: say who, and offer no claim
            <span data-claim-holder="" className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {selected.mine ? lt.assignedToYou : lt.assignedTo.replace('{name}', () => selected.assigneeName ?? lt.aColleague)}
            </span>
          ) : canReply && liveEnabled && selected && !readOnlyRole ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-action="claim-inquiry"
              disabled={studioBusy || !!assigned.view}
              onClick={() => void handleClaimSelected()}
            >
              {lt.claimInquiry}
            </Button>
          ) : null}

          <Button
            type="button"
            variant="outline"
            size="sm"
            data-action="open-inquiry-studio"
            disabled={!!assigned.view}
            onClick={studioFocus.openFrom(handleOpenStudio)}
          >
            {t.actions.openStudio}
          </Button>
        </div>
      </div>

      {taken && taken.id === selected?.id ? (
        <p role="alert" data-claim-refused="" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-ink">
          {taken.text}
        </p>
      ) : null}

      {unanswered && !assigned.view ? <UnansweredFilter locale={locale} only={unanswered} onRemove={removeUnanswered} /> : null}

      {liveItems && !assigned.view ? (
        <InboxSearch
          locale={locale}
          shown={liveItems.length}
          total={inboxTotals?.total ?? liveItems.length}
          matched={inboxTotals?.matched ?? liveItems.length}
          page={inboxPage}
          onPage={(next) => void handleLoadInbox(inboxQuery, statusFilter === 'all' ? '' : statusFilter, next)}
          query={inboxQuery}
          onSearch={(next) => {
            setStatusFilter('all')
            void handleLoadInbox(next, '', 1)
          }}
        />
      ) : null}

      {/* 三态渲染：Loading / Error / Empty-or-Data */}
      {signedOut ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft px-4 py-3 text-danger"
        >
          <p className="type-body">{lt.signedOut}</p>
          <a href="/login" className="inline-flex min-h-11 items-center font-medium underline">
            {lt.signInAction}
          </a>
        </div>
      ) : null}

      {assigned.view ? (
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-[340px_minmax(0,1fr)_300px]">
          <AssignedInquiries locale={locale} view={assigned.view} load={assigned.load} readMessageAction={readMessageAction} />
          {buyerInfo}
        </section>
      ) : null}

      {!assigned.view && viewState === 'loading' ? (
        <section data-desktop-view-state="loading" aria-busy="true" className="grid grid-cols-1 gap-4 lg:grid-cols-[340px_minmax(0,1fr)_300px]">
          <SkeletonCard lines={4} label={copy.common.loadingLabel} />
          <SkeletonCard lines={5} label={copy.common.loadingLabel} />
          <SkeletonCard lines={4} label={copy.common.loadingLabel} />
        </section>
      ) : null}

      {!assigned.view && viewState === 'error' ? (
        <section data-desktop-view-state="error" className="space-y-4">
          <div role="alert" className="flex items-start gap-2.5 rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft px-4 py-3 text-danger">
            <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0" />
            <p className="type-body">{t.errorMessage}</p>
          </div>
          <Button type="button" variant="outline" className="ui-press-outline" data-action="desktop-retry" onClick={() => setViewState('empty')}>
            {copy.common.reload}
          </Button>
        </section>
      ) : null}

      {!signedOut && !assigned.view && viewState === 'empty' ? (
        <section data-desktop-view-state="empty" className="grid grid-cols-1 gap-4 xl:grid-cols-[340px_minmax(0,1fr)_300px]">
          {/* 左栏 340px：询盘收件箱列表卡 */}
          <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
              <h2 className="type-h3 text-ink">{t.panes.inboxTitle}</h2>
              <span
                aria-hidden={!effectiveItems}
                className="type-caption rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 tabular-nums text-ink-muted"
              >
                {effectiveItems ? filtered.length : copy.common.dash}
              </span>
            </div>

            {filtered.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center">
                <span className="inline-flex size-10 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
                  <Icon name="mail" size={18} />
                </span>
                <h3 className="type-h3 text-ink">{effectiveItems ? (inboxQuery ? t.panes.noMatchTitle : t.panes.emptyTitle) : t.panes.notLoadedTitle}</h3>
                <p className="type-body max-w-xs text-ink-muted">
                  {effectiveItems ? (inboxQuery ? t.panes.noMatchBody : t.panes.emptyBody) : t.panes.notLoadedBody}
                </p>
                <Button asChild variant="default" className="mt-1">
                  <Link href="/site">{effectiveItems ? t.panes.emptyCta : t.panes.siteCta}</Link>
                </Button>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {filtered.map((row) => {
                  const active = selected?.id === row.id
                  return (
                    <li key={row.id} className="py-2 first:pt-0 last:pb-0">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(row.id)
                          setOpenedId(row.id)
                          clearFollowupFeedback()
                        }}
                        className={`ui-interactive flex w-full flex-col gap-1 rounded-[var(--radius-control)] px-3 py-2.5 text-left ${
                          active ? 'bg-brand-soft' : 'hover:bg-surface-hover'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="type-body-strong truncate text-ink">{row.buyerName}</span>
                          <span className="type-caption shrink-0 text-ink-muted">{row.receivedLabel}</span>
                        </div>
                        <span className="type-caption truncate text-ink-muted">
                          {row.company} · {row.country}
                        </span>
                        <span className="type-body line-clamp-2 text-ink">{row.summary}</span>
                        <span className="type-caption mt-1 inline-flex w-fit rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-ink-muted">
                          {statusLabel(row)}
                        </span>
                        {row.newBuyerMessage ? (
                          <span className="type-caption inline-flex w-fit rounded-[var(--radius-pill)] bg-danger-soft px-2 py-0.5 text-danger">
                            {locale === 'en' ? 'New buyer message' : '买家有新来信'}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* 中栏 1fr：对话与双语对照工作台卡 */}
          <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
              <h2 className="type-h3 text-ink">{selected ? `${selected.buyerName} · ${selected.company}` : t.panes.conversationTitle}</h2>
              {selected?.buyerErased ? null : (
                <span className="type-caption rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-brand">{t.panes.aiRuleBadge}</span>
              )}
            </div>

            {selected ? (
              <div className="space-y-4">
                {(() => {
                  const card = (
                    <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                      <p className="type-caption text-ink-muted">
                        {selected.buyerName} · {selected.receivedLabel} · {channelText(selected.channel, locale)}
                      </p>
                      <p className="type-body mt-2 whitespace-pre-wrap text-ink">{selected.summary}</p>
                    </div>
                  )
                  // only rows read from the server have a thread
                  return liveItems ? (
                    <LiveInquiryThread inquiryId={selected.id} locale={locale} editorOpen={studioOpen} preview={openedId !== selected.id} fallback={card} />
                  ) : (
                    card
                  )
                })()}
                {selected.insight ? <InquiryInsightPanel insight={selected.insight} locale={locale} /> : null}
                {selected.buyerErased ? (
                  <p data-buyer-erased="" role="status" className="type-body rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 text-ink">
                    {lt.erasedNotice}
                  </p>
                ) : (
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
                    <p className="type-body-strong text-ink">{t.studio.draftHeading}</p>
                    <p className="type-caption mt-1 text-warn">{t.studio.draftNotice}</p>
                    {liveEnabled && canReply && !readOnlyRole ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="mt-2 min-h-11"
                        data-action="write-reply"
                        disabled={!!assigned.view}
                        onClick={studioFocus.openFrom(handleOpenStudio)}
                      >
                        {lt.writeReply}
                      </Button>
                    ) : null}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-6 py-12 text-center">
                <h3 className="type-h3 text-ink">{t.panes.conversationEmptyTitle}</h3>
                <p className="type-body max-w-md text-ink-muted">{t.panes.conversationEmptyBody}</p>
              </div>
            )}
          </div>

          {buyerInfo}
        </section>
      ) : null}

      {/* 按需折叠挂载 F04 询盘通知失败与同号恢复 8 态面板（mwg: accordion / content-first-noise-reduction） */}
      <details
        data-f04-notification-disclosure=""
        open={recoveryOpen}
        onToggle={(event) => setRecoveryOpen(event.currentTarget.open)}
        className="rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
      >
        <summary className="ui-interactive flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-ink hover:bg-surface-hover sm:px-5">
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="type-body-strong block text-ink [overflow-wrap:anywhere]">{nt.summaryTitle}</span>
            <span className="type-caption block text-ink-muted [overflow-wrap:anywhere]">{nt.summaryHint}</span>
          </span>
          <span className="type-caption shrink-0 rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-1 font-medium text-ink-muted">
            {recoveryOpen ? nt.collapseLabel : nt.expandLabel}
          </span>
        </summary>
        {recoveryOpen ? (
          <div data-f04-notification-body="" className="space-y-4 border-t border-line p-4 sm:p-5">
            <fieldset className="flex flex-wrap items-center gap-2 border-0 p-0">
              <legend className="sr-only">{nt.stateGroupLabel}</legend>
              {INQUIRY_NOTIFICATION_STATES.map((st) => {
                const active = recoveryState === st
                return (
                  <button
                    key={st}
                    type="button"
                    data-f04-state-option={st}
                    aria-pressed={active}
                    onClick={() => {
                      setRecoveryState(st)
                      setRecoveryFeedback(null)
                    }}
                    className={`ui-interactive inline-flex min-h-11 max-w-full items-center rounded-[var(--radius-pill)] border px-3 py-1.5 text-left type-caption font-medium whitespace-normal ${
                      active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    {notificationCopy.states[st].title}
                  </button>
                )
              })}
            </fieldset>

            <InquiryNotificationRecoveryPanel
              locale={locale}
              data={buildNotificationRecoveryData(selected, recoveryState, locale)}
              onSwitchToInApp={() => {
                setRecoveryState('in_app_queued')
                setRecoveryFeedback(nt.switchedToInApp)
              }}
              onOpenFollowup={() => {
                setRecoveryState('presales_assigned')
                setRecoveryFeedback(nt.openedFollowup)
              }}
              onViewOriginal={() => {
                setRecoveryState('recovery_original_with_email')
                setRecoveryFeedback(nt.viewedOriginal)
              }}
              onRetryEmail={() => {
                setRecoveryState('recovery_waiting')
                setRecoveryFeedback(nt.retryPending)
              }}
              onViewNotificationLog={() => {
                setRecoveryState('recovery_accepted')
                setRecoveryFeedback(nt.viewedLog)
              }}
              onBackToList={() => {
                setRecoveryOpen(false)
                setRecoveryFeedback(null)
              }}
            />

            {recoveryFeedback ? (
              <p
                role="status"
                aria-live="polite"
                data-f04-feedback=""
                className="type-caption rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-ink-muted"
              >
                {recoveryFeedback}
              </p>
            ) : null}
          </div>
        ) : null}
      </details>

      {/* D33 询盘详情与双语回复工作台抽屉（通过 Portal 挂载到 document.body，不污染主区 DOM） */}
      <Sheet open={studioOpen} onOpenChange={setStudioOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={studioFocus.restoreFocus} className="w-full max-w-4xl gap-5 p-6">
          <SheetHeader>
            <Breadcrumb aria-label={t.studio.title}>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <span className="text-ink-muted">{t.studio.crumbRoot}</span>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>{selected ? selected.company : t.studio.crumbCurrent}</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            <SheetTitle className="type-h2 mt-1 text-ink">{t.studio.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{t.studio.description}</SheetDescription>
          </SheetHeader>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* 左：原文与中文对照 */}
            <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <h3 className="type-h3 text-ink">{t.studio.originalHeading}</h3>
              <p className="type-body text-ink whitespace-pre-wrap">{selected ? (fullMessage ?? selected.summary) : t.studio.originalEmpty}</p>
            </section>

            {/* 中：邮件回流与内部协作 */}
            <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <h3 className="type-h3 text-ink">{t.studio.threadHeading}</h3>
              {selected && studioThread?.id === selected.id ? (
                <InquiryThread entries={studioThread.entries} locale={locale} />
              ) : (
                <p className="type-body text-ink-muted">{t.studio.threadEmpty}</p>
              )}
              {liveEnabled && selected ? (
                <Button asChild variant="outline" size="sm" className="min-h-11 w-fit">
                  <Link href={`/inquiries/${selected.id}`}>{lt.teamNotesLink}</Link>
                </Button>
              ) : (
                <Textarea
                  id="d33-internal-note"
                  label={t.studio.internalNoteLabel}
                  placeholder={t.studio.internalNotePlaceholder}
                  hint={t.panes.internalNoteHint}
                  value={internalNote}
                  onChange={(e) => setInternalNote(e.target.value)}
                  rows={3}
                />
              )}
            </section>

            {/* 右：受控双语回复起草器 */}
            <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <h3 className="type-h3 text-ink">{t.studio.draftHeading}</h3>
              {selected?.buyerErased ? null : (
                <div className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-warn">
                  <p className="type-caption">{t.studio.draftNotice}</p>
                </div>
              )}

              {selected?.buyerErased ? (
                <p data-buyer-erased="" role="status" className="type-body text-ink">
                  {lt.erasedNotice}
                </p>
              ) : liveEnabled && selected ? (
                <div className="space-y-2.5">
                  {canReply && unclaimed ? (
                    <div data-claim-first="" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 text-sm text-ink">
                      <p>{selected.assigned ? lt.otherAssignee : lt.claimFirstNotice}</p>
                      {selected.assigned ? null : (
                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          className="mt-2 min-h-11"
                          data-inquiry-studio-action="claim"
                          disabled={studioBusy}
                          onClick={() => void handleClaimSelected()}
                        >
                          {lt.claimInquiry}
                        </Button>
                      )}
                    </div>
                  ) : null}
                  {mayWrite ? (
                    <>
                      {selected.sellerNameMissing ? <SellerNameNotice locale={locale} name={selected.sellerNameSeen} /> : null}
                      <AiReplyBox
                        key={selected.id}
                        locale={locale}
                        inquiryId={selected.id}
                        language={(detectMessageLanguage(fullMessage ?? selected.summary) ?? 'en').replace(/^zh$/, 'zh-CN')}
                        tone="DETAILED"
                        disabled={studioBusy}
                        hasText={() => draftId !== null || unsaved.current}
                        onApply={applyAiDraft}
                      />
                      {draftId === null && !unsaved.current && draftBody ? (
                        <p data-template-start="" className="text-xs text-ink-muted">
                          {lt.templateStart}
                        </p>
                      ) : null}
                    </>
                  ) : null}
                  <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                    <span>{lt.subjectLabel}</span>
                    <input
                      type="text"
                      data-inquiry-draft-field="subject"
                      value={draftSubject}
                      readOnly={!mayWrite}
                      onChange={(e) => {
                        unsaved.current = true
                        setDraftSubject(e.target.value)
                      }}
                      className="min-h-9 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs text-ink"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                    <span>{lt.bodyLabel}</span>
                    <textarea
                      rows={3}
                      data-inquiry-draft-field="body"
                      value={draftBody}
                      readOnly={!mayWrite}
                      onChange={(e) => {
                        unsaved.current = true
                        setDraftBody(e.target.value)
                      }}
                      className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5 text-xs text-ink"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                    <span>{lt.translationLabel}</span>
                    <textarea
                      rows={2}
                      data-inquiry-draft-field="translation"
                      value={draftTranslation}
                      readOnly={!mayWrite}
                      onChange={(e) => {
                        unsaved.current = true
                        setDraftTranslation(e.target.value)
                      }}
                      className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5 text-xs text-ink"
                    />
                  </label>

                  {openItems.length > 0 ? (
                    <div className="space-y-1.5 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-2.5 text-xs text-warn">
                      <p className="font-medium">{lt.pendingHeading}</p>
                      <ul className="list-disc pl-4">
                        {openItems.map((pf) => (
                          <li key={pf.key}>
                            {locale === 'en' ? `[${pf.kind}] ` : ''}
                            {pf.label}
                          </li>
                        ))}
                      </ul>
                      {mayWrite ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-auto max-w-full shrink whitespace-normal"
                          data-inquiry-studio-action="clear-pending-fields"
                          onClick={() => {
                            unsaved.current = true
                            setPendingFields(pendingFields.filter((f) => f.key === 'ai_check'))
                          }}
                        >
                          {lt.clearPendingAction}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}

                  {deliveryEnv ? (
                    <p
                      role="status"
                      data-inquiry-delivery-receipt={deliveryEnv}
                      className="rounded-[var(--radius-control)] border border-ok bg-ok-soft px-3 py-2 text-xs font-medium text-ok"
                    >
                      {deliveryEnv !== 'LIVE' ? lt.sandboxReceipt : deliveryStatus === 'FAILED' ? lt.failedReceipt : lt.sentReceipt}
                    </p>
                  ) : null}

                  {studioError ? (
                    <p role="alert" className="rounded-[var(--radius-control)] border border-danger px-2.5 py-1.5 text-xs text-danger">
                      {studioError}
                    </p>
                  ) : null}

                  {mayWrite && (needsTick || aiChecked) ? (
                    <AiCheckTick
                      locale={locale}
                      checked={aiChecked}
                      onChange={(checked) => {
                        unsaved.current = true
                        setAiChecked(checked)
                      }}
                    />
                  ) : null}

                  {mayWrite ? (
                    <div className="mt-auto flex flex-wrap gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-inquiry-studio-action="save-draft"
                        disabled={studioBusy}
                        onClick={() => void handleSaveStudioDraft()}
                      >
                        {lt.saveDraftAction}
                      </Button>
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        data-inquiry-studio-action="approve-send"
                        disabled={studioBusy || sendBlocked || !draftBody.trim()}
                        aria-describedby={sendBlocked ? 'studio-send-blocked' : undefined}
                        onClick={() => void handleApproveAndQueueReply()}
                      >
                        {lt.approveQueueAction}
                      </Button>
                      {sendBlocked ? (
                        <p id="studio-send-blocked" className="w-full text-xs text-warn">
                          {openItems.length > 0 ? lt.sendBlockedPending : lt.sendBlockedTick}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : selected ? (
                <div className="flex flex-1 flex-col gap-3">
                  <p className="type-body text-ink-muted">{t.studio.draftEmpty}</p>
                </div>
              ) : (
                <p className="type-body text-ink-muted">{t.studio.draftEmpty}</p>
              )}
            </section>
          </div>

          {/* D33 询盘详情底部跟进状态流转与一键转报价交接栏 */}
          {selected ? (
            <footer data-inquiry-followup-footer="" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="type-body-strong text-ink">{lt.followupTitle}</span>
                  <span className="type-caption text-ink-muted">{lt.currentStatusLabel}</span>
                  <span
                    data-inquiry-current-status={selected.status}
                    className="type-caption inline-flex rounded-[var(--radius-pill)] border border-brand/30 bg-brand-soft px-2.5 py-0.5 font-medium text-brand"
                  >
                    {statusLabel(selected)}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canReply ? (
                  <>
                    <Button
                      type="button"
                      variant={selected.status === 'processing' ? 'default' : 'outline'}
                      size="sm"
                      className="min-h-11"
                      aria-pressed={selected.status === 'processing'}
                      data-inquiry-followup-action="status-processing"
                      onClick={() => void handleFollowupStatusTransition('processing')}
                    >
                      {lt.markProcessing}
                    </Button>
                    {liveEnabled && UUID_RE.test(selected.id) && (selected.status === 'spam' || selected.quarantined) ? (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        className="min-h-11"
                        data-inquiry-followup-action="not-spam"
                        onClick={() => void handleNotSpam()}
                      >
                        {lt.notSpam}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant={selected.status === 'negotiating' ? 'default' : 'outline'}
                      size="sm"
                      className="min-h-11"
                      aria-pressed={selected.status === 'negotiating'}
                      data-inquiry-followup-action="status-negotiating"
                      onClick={() => void handleFollowupStatusTransition('negotiating')}
                    >
                      {lt.markNegotiating}
                    </Button>
                    <Button
                      type="button"
                      variant={selected.status === 'quoted' ? 'default' : 'outline'}
                      size="sm"
                      className="min-h-11"
                      aria-pressed={selected.status === 'quoted'}
                      data-inquiry-followup-action="status-quoted"
                      onClick={() => void handleFollowupStatusTransition('quoted')}
                    >
                      {lt.markQuoted}
                    </Button>
                    <Button
                      type="button"
                      variant={selected.status === 'won' ? 'default' : 'outline'}
                      size="sm"
                      className="min-h-11"
                      aria-pressed={selected.status === 'won'}
                      data-inquiry-followup-action="status-won"
                      onClick={() => void handleFollowupStatusTransition('won')}
                    >
                      {lt.markWon}
                    </Button>
                    <Button
                      type="button"
                      variant={selected.quarantined && selected.status === 'processing' ? 'default' : 'outline'}
                      size="sm"
                      className="min-h-11"
                      aria-pressed={selected.quarantined === true && selected.status === 'processing'}
                      data-inquiry-followup-action="status-quarantine"
                      onClick={() => void handleFollowupStatusTransition('quarantine')}
                    >
                      {lt.quarantine}
                    </Button>
                    <Button
                      type="button"
                      variant={selected.status === 'spam' ? 'default' : 'outline'}
                      size="sm"
                      className="min-h-11"
                      aria-pressed={selected.status === 'spam'}
                      data-inquiry-followup-action="status-spam"
                      onClick={() => void handleFollowupStatusTransition('spam')}
                    >
                      {lt.markSpam}
                    </Button>
                  </>
                ) : null}

                {canReply && liveEnabled && UUID_RE.test(selected.id) && !selected.lost && !['won', 'spam'].includes(selected.status) ? (
                  <div className="flex w-full flex-wrap items-end gap-2">
                    <label className="min-w-0 flex-1 space-y-1 type-caption text-ink-muted">
                      <span>{lt.lostReason}</span>
                      <input
                        type="text"
                        maxLength={500}
                        data-inquiry-lost-reason=""
                        value={lostReason?.id === selected.id ? lostReason.text : ''}
                        onChange={(e) => setLostReason({ id: selected.id, text: e.target.value })}
                        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      />
                    </label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-11"
                      data-inquiry-followup-action="status-lost"
                      onClick={() => void handleMarkLost()}
                    >
                      {lt.markLost}
                    </Button>
                  </div>
                ) : null}

                {canReply && liveEnabled && UUID_RE.test(selected.id) && selected.lost ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    data-inquiry-followup-action="reopen"
                    disabled={followupBusy}
                    onClick={() => void handleReopen()}
                  >
                    {lt.reopen}
                  </Button>
                ) : null}

                {canReply && canCreateQuote && !selected.buyerErased ? (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    className="min-h-11"
                    data-inquiry-followup-action="create-quote"
                    onClick={() => void handleConvertToQuote()}
                  >
                    {t.studio.generateQuote}
                  </Button>
                ) : null}

                {selected.buyerErased ? null : (
                  <Link
                    href={buildQuoteHandoffHref(selected, quoteHandoff?.quoteDraftId ?? null)}
                    data-inquiry-quote-link=""
                    className="ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs font-medium text-brand hover:bg-surface-hover"
                  >
                    <span>{lt.openQuoteWorkbench}</span>
                  </Link>
                )}
              </div>

              {followupReceipt ? (
                <p
                  role="status"
                  aria-live="polite"
                  data-inquiry-followup-receipt={followupReceipt.kind}
                  className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 py-2 text-xs text-ok"
                >
                  {followupReceipt.text}
                </p>
              ) : null}
              <SentQuoteStillOpen quotes={followupReceipt?.openQuotes ?? []} locale={locale} />

              {quoteHandoff ? (
                <p
                  role="status"
                  aria-live="polite"
                  data-inquiry-quote-handoff={quoteHandoff.mode}
                  className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 py-2 text-xs text-ok"
                >
                  {quoteHandoff.text}
                </p>
              ) : null}

              {followupError ? (
                <p
                  role="alert"
                  data-inquiry-followup-error=""
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
                >
                  {followupError}
                </p>
              ) : null}
            </footer>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* 导出 / 手动录入 / 接入来源 说明抽屉 */}
      <Sheet open={infoMode !== null} onOpenChange={(open) => !open && setInfoMode(null)}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={infoFocus.restoreFocus} className="max-w-md overflow-y-auto p-6">
          {infoContent ? (
            <>
              <SheetHeader>
                <SheetTitle className="type-h2 text-ink">{infoContent.title}</SheetTitle>
                <SheetDescription className="type-body text-ink-muted">{infoContent.body}</SheetDescription>
              </SheetHeader>
              {infoMode === 'manual' && liveEnabled ? (
                <ManualInquiryForm
                  locale={locale}
                  onSaved={() => {
                    setInfoMode(null)
                    void handleLoadInbox()
                  }}
                />
              ) : null}
              <div className="mt-2 flex flex-wrap justify-end gap-2">
                {infoMode === 'sources' ? (
                  <Button asChild>
                    <Link href="/site">{t.panes.siteCta}</Link>
                  </Button>
                ) : null}
                {infoMode === 'export' && liveEnabled ? (
                  <Button asChild>
                    <Link href="/dialogs/export-spam-product?scope=INQUIRIES_LEADS">{lt.openExport}</Link>
                  </Button>
                ) : null}
                <Button type="button" variant="outline" onClick={() => setInfoMode(null)}>
                  {copy.common.close}
                </Button>
              </div>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  )
}
