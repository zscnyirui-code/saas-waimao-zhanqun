import { inquiryAlertTitle } from '@platform/core/inquiry-alert-title'
import { z } from 'zod'
import { certificateCheckText, certificateExpiredText, type ExpiredCertificate } from '../../lib/certificate-form'
import { lowBalanceText, topupCreditedText } from '../../lib/format-micros'

export const NOTIFICATION_CATEGORIES = ['all', 'inquiries', 'site', 'system'] as const
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]

export type NotificationDestinationHref =
  | '/inquiries'
  | '/quotes'
  | '/site/releases'
  | '/site/pages'
  | '/site/domains'
  | '/facts'
  | '/marketing'
  | '/wallet'
  | '/wallet/refund-dispute'
  | '/wallet/refund-invoice-sample'
  | '/customers'
  | '/settings'
  | '/settings/enforcement'
  | '/settings/tickets'
  | '/settings/verification'
  | '/settings/privacy-dsar'

export interface RawNotificationItem {
  id: string
  quoteApproval?: { quoteId: string; reason: string | null }
  quoteMessage?: { quoteId: string }
  publishFailure?: { reason: string }
  inquiryRef?: { id: string; unread: boolean }
  handover?: { count: number }
  budgetWarning?: boolean
  certificateCheck?: { name: string; passed: boolean; reason: string | null }
  certificateExpired?: ExpiredCertificate
  eventType: string | null
  createdAt: string
  paymentRequestId?: string
  readAt: string | null
  inquiry?: { id: string; country: string | null; product: string | null; quantity: number | null }
  bankAccount?: { event: 'added' | 'activated'; bankName: string; accountLast4: string; currency: string }
  topup?: { currency: string; amountMicros: string; balanceMicros: string; sandbox?: boolean }
  lowBalance?: { currency: string; availableMicros: string }
  notice?: { title: Record<string, string>; body: Record<string, string> }
}

export interface NotificationViewItem {
  id: string
  category: Exclude<NotificationCategory, 'all'>
  title: string
  body?: string
  createdAt: string
  formattedTime: string
  read: boolean
  readAt: string | null
  targetHref:
    | NotificationDestinationHref
    | '/settings#changelog-heading'
    | `/inquiries/${string}`
    | `/quotes/payments/${string}`
    | '/settings/payments'
    | '/automation/approvals'
    | `/quotes/editor/${string}`
  destinationLabel: string
}

export interface NotificationDrawerMessages {
  publishFailed: Record<string, string>
  refundFailed: { title: string; body: string }
  bellAriaUnloaded: string
  bellAriaWithUnread: string
  drawerTitle: string
  drawerSubtitle: string
  closeLabel: string
  tabListLabel: string
  listAriaLabel: string
  markAllRead: string
  markOneRead: string
  markOneReadAria: string
  readBadge: string
  unreadBadge: string
  fallbackEventTitle: string
  unreadInquiry: string
  approvedQuoteLinkHint: string
  handoverAssigned: string
  changelogDestinationLabel: string
  budgetWarning: string
  certificateChecked: string
  certificateRefused: string
  certificateExpired: string
  certificateExpiredShown: string
  certificateExpiredUnchecked: string
  certificateExpiredMore: string
  approvalsDestinationLabel: string
  topupCreditedTitle: string
  topupSandboxTitle: string
  lowBalanceTitle: string
  bankAccountAddedTitle: string
  bankAccountActivatedTitle: string
  loading: string
  emptyAllTitle: string
  emptyAllHint: string
  emptyCategoryTitle: string
  emptyCategoryHint: string
  showAllCategoryAction: string
  openSettingsAction: string
  errorUnavailable: string
  errorUnauthenticated: string
  errorForbidden: string
  retryAction: string
  signInAction: string
  markOneConfirmed: string
  markAllConfirmed: string
  markReadUnconnected: string
  markReadFailed: string
  tabs: Record<NotificationCategory, string>
  destinations: Record<NotificationDestinationHref, string>
  events: Record<string, string>
}

export interface ParsedNotificationsSnapshot {
  items: RawNotificationItem[]
  serverUnreadCount: number | null
}

export type MarkReadServerOutcome =
  | { status: 'confirmed'; ids: readonly string[]; readAt: string }
  | { status: 'unconnected' }
  | { status: 'unauthenticated' }
  | { status: 'forbidden' }
  | { status: 'failed' }

const isoTimestampSchema = z.iso.datetime()

const rawNotificationItemSchema = z.object({
  id: z.guid(),
  paymentRequestId: z.guid().optional(),
  quoteApproval: z.object({ quoteId: z.guid(), reason: z.string().nullable() }).optional(),
  quoteMessage: z.object({ quoteId: z.guid() }).optional(),
  publishFailure: z.object({ reason: z.string() }).optional(),
  inquiryRef: z.object({ id: z.guid(), unread: z.boolean() }).optional(),
  handover: z.object({ count: z.number().int().positive() }).optional(),
  budgetWarning: z.boolean().optional(),
  certificateCheck: z.object({ name: z.string(), passed: z.boolean(), reason: z.string().nullable() }).optional(),
  certificateExpired: z.object({ name: z.string(), pages: z.array(z.string()), more: z.number().optional(), checked: z.boolean() }).optional(),
  eventType: z.string().nullable(),
  createdAt: isoTimestampSchema,
  readAt: isoTimestampSchema.nullable(),
  inquiry: z.object({ id: z.guid(), country: z.string().length(2).nullable(), product: z.string().nullable(), quantity: z.number().nullable() }).optional(),
  bankAccount: z
    .object({ event: z.enum(['added', 'activated']), bankName: z.string(), accountLast4: z.string().length(4), currency: z.string().length(3) })
    .optional(),
  topup: z
    .object({
      currency: z.string().length(3),
      amountMicros: z.string().regex(/^\d+$/),
      balanceMicros: z.string().regex(/^-?\d+$/),
      sandbox: z.boolean().optional(),
    })
    .optional(),
  lowBalance: z.object({ currency: z.string().length(3), availableMicros: z.string().regex(/^-?\d+$/) }).optional(),
  notice: z.object({ title: z.record(z.string(), z.string()), body: z.record(z.string(), z.string()) }).optional(),
})

const notificationsResponseSchema = z.object({
  items: z
    .array(rawNotificationItemSchema)
    .max(50)
    .refine((items) => new Set(items.map(({ id }) => id.toLowerCase())).size === items.length),
  unreadCount: z.number().int().nonnegative().optional(),
})

/**
 * 格式化顶栏铃铛未读角标：
 * - 未读取/未知（null/undefined/NaN）或 0 条均返回 null（不渲染虚假红点或假 0）；
 * - 1..99 返回精确整数字符串；
 * - > 99 收敛为 '99+'。
 */
export function formatUnreadBadge(unreadCount: number | null | undefined): string | null {
  if (unreadCount === null || unreadCount === undefined || !Number.isFinite(unreadCount)) return null
  const normalized = Math.floor(unreadCount)
  if (normalized <= 0) return null
  if (normalized > 99) return '99+'
  return String(normalized)
}

/**
 * 构建顶栏铃铛按钮动态 aria-label：
 * - 未读取前绝不伪造 0（仅返回基础标题）；
 * - 读取确认后包含真实未读数（0、1..99 或 99+）。
 */
export function buildBellAriaLabel(
  unreadCount: number | null | undefined,
  copy: Pick<NotificationDrawerMessages, 'bellAriaUnloaded' | 'bellAriaWithUnread'>,
): string {
  if (unreadCount === null || unreadCount === undefined || !Number.isFinite(unreadCount) || unreadCount < 0) {
    return copy.bellAriaUnloaded
  }
  const normalized = Math.floor(unreadCount)
  const countText = normalized > 99 ? '99+' : String(normalized)
  return copy.bellAriaWithUnread.replace('{count}', countText)
}

/**
 * 将站内通知事件类型映射至通知分类与真实可达后台业务路由。
 */
export function resolveEventRouteAndCategory(eventType: string | null): {
  category: Exclude<NotificationCategory, 'all'>
  targetHref: NotificationDestinationHref
} {
  if (!eventType) return { category: 'system', targetHref: '/settings' }

  if (eventType.startsWith('kyb.')) {
    return { category: 'system', targetHref: '/settings/verification' }
  }
  if (eventType.startsWith('enforcement.') || eventType.startsWith('appeal.')) {
    return { category: 'system', targetHref: '/settings/enforcement' }
  }
  if (eventType.startsWith('ticket.')) {
    return { category: 'system', targetHref: '/settings/tickets' }
  }
  if (eventType === 'wallet.dispute_answered') {
    return { category: 'system', targetHref: '/wallet/refund-dispute' }
  }
  if (eventType === 'contact.privacy_answered') {
    return { category: 'system', targetHref: '/customers' }
  }
  if (eventType.startsWith('privacy.')) {
    return { category: 'system', targetHref: '/settings/privacy-dsar' }
  }
  if (eventType.startsWith('inquiry.')) {
    return { category: 'inquiries', targetHref: '/inquiries' }
  }
  if (eventType.startsWith('quote.') || eventType.startsWith('payment.')) {
    return { category: 'inquiries', targetHref: '/quotes' }
  }
  if (eventType.startsWith('site.')) {
    return { category: 'site', targetHref: '/site/releases' }
  }
  if (eventType.startsWith('domain.')) {
    return { category: 'site', targetHref: '/site/domains' }
  }
  if (eventType.startsWith('certificate.') || eventType.startsWith('fact.') || eventType.startsWith('facts.')) {
    return { category: 'site', targetHref: '/facts' }
  }
  if (eventType.startsWith('social.') || eventType.startsWith('autopilot.') || eventType.startsWith('content_plan.') || eventType.startsWith('post.')) {
    return { category: 'site', targetHref: '/marketing' }
  }
  // the page that shows the request's state, the refusal reason and what happens next
  if (eventType.startsWith('refund_request.')) {
    return { category: 'system', targetHref: '/wallet/refund-invoice-sample' }
  }
  if (eventType.startsWith('wallet.') || eventType.startsWith('budget.')) {
    return { category: 'system', targetHref: '/wallet' }
  }
  return { category: 'system', targetHref: '/settings' }
}

/**
 * 严格校验 /api/notifications 响应结构，拒绝损坏载荷或重复 ID，避免误渲染半份数据或伪造空态。
 */
export function parseNotificationsPayload(payload: unknown): ParsedNotificationsSnapshot | null {
  const parsed = notificationsResponseSchema.safeParse(payload)
  if (!parsed.success) return null
  return {
    items: parsed.data.items,
    serverUnreadCount: parsed.data.unreadCount ?? null,
  }
}

export function pickNoticeText(text: Record<string, string> | undefined, locale: string): string | undefined {
  return text?.[locale === 'en' ? 'en' : 'zh-CN'] ?? Object.values(text ?? {})[0]
}

/**
 * 转换为安全的本地化通知视图项，剔除原始事件编码与无关扩展字段。
 */
export function toNotificationViewItems(rawItems: readonly RawNotificationItem[], copy: NotificationDrawerMessages, locale = 'en'): NotificationViewItem[] {
  const eventMap = new Map(Object.entries(copy.events))
  return rawItems.map((raw) => {
    const { category, targetHref } = resolveEventRouteAndCategory(raw.eventType)
    const eventTitle = (raw.eventType !== null ? eventMap.get(raw.eventType) : undefined) ?? copy.fallbackEventTitle
    const failureTitle = raw.publishFailure ? (copy.publishFailed[raw.publishFailure.reason] ?? copy.publishFailed.unknown) : undefined
    const localizedTitle =
      (raw.inquiryRef?.unread ? copy.unreadInquiry : failureTitle) ?? (raw.quoteApproval?.reason ? `${eventTitle}: ${raw.quoteApproval.reason}` : eventTitle)
    // Those who decide go to the queue; the author goes back to the quote.
    const decides = raw.eventType === 'quote.approval_requested' || raw.eventType === 'quote.approval_reminder'
    const approval = raw.quoteApproval
    // A platform announcement leads to the update log on the settings page, not to the settings themselves.
    const announced = raw.eventType === 'announcement.published'
    const approvalHref = approval ? (decides ? ('/automation/approvals' as const) : (`/quotes/editor/${approval.quoteId}` as const)) : null
    return {
      id: raw.id,
      category,
      title: raw.certificateExpired
        ? certificateExpiredText(copy, raw.certificateExpired)
        : raw.certificateCheck
          ? certificateCheckText(copy, raw.certificateCheck)
          : raw.handover
            ? copy.handoverAssigned.replace('{count}', String(raw.handover.count))
            : raw.budgetWarning
              ? copy.budgetWarning
              : raw.inquiry
                ? // the alert wording says "new inquiry": a later message of the same buyer keeps its own event name
                  raw.eventType === 'inquiry.buyer_replied'
                  ? eventTitle
                  : inquiryAlertTitle(locale, raw.inquiry)
                : raw.bankAccount
                  ? (raw.bankAccount.event === 'activated' ? copy.bankAccountActivatedTitle : copy.bankAccountAddedTitle)
                      .replace('{bank}', raw.bankAccount.bankName)
                      .replace('{tail}', raw.bankAccount.accountLast4)
                      .replace('{currency}', raw.bankAccount.currency)
                  : raw.topup
                    ? topupCreditedText(copy, raw.topup)
                    : raw.lowBalance
                      ? lowBalanceText(copy, raw.lowBalance)
                      : (pickNoticeText(raw.notice?.title, locale) ?? localizedTitle),
      // The buyer link is shown once, to the approver: tell the author who has it
      body: pickNoticeText(raw.notice?.body, locale) ?? (raw.eventType === 'quote.approval_approved' ? copy.approvedQuoteLinkHint : undefined),
      createdAt: raw.createdAt,
      formattedTime: `${raw.createdAt.slice(0, 19).replace('T', ' ')} UTC`,
      read: raw.readAt !== null,
      readAt: raw.readAt,
      targetHref:
        // an expired certificate still named on the site: the pages that are live
        (raw.certificateExpired?.pages.length ? '/site/pages' : null) ??
        approvalHref ??
        (raw.quoteMessage ? (`/quotes/editor/${raw.quoteMessage.quoteId}` as const) : null) ??
        (raw.inquiryRef
          ? (`/inquiries/${raw.inquiryRef.id}` as const)
          : raw.inquiry
            ? (`/inquiries/${raw.inquiry.id}` as const)
            : raw.bankAccount
              ? '/settings/payments'
              : raw.paymentRequestId
                ? (`/quotes/payments/${raw.paymentRequestId}` as const)
                : announced
                  ? '/settings#changelog-heading'
                  : targetHref),
      destinationLabel:
        approval && decides
          ? copy.approvalsDestinationLabel
          : announced
            ? copy.changelogDestinationLabel
            : copy.destinations[raw.certificateExpired?.pages.length ? '/site/pages' : targetHref],
    }
  })
}

export function countUnreadNotifications(items: readonly Pick<NotificationViewItem, 'read'>[]): number {
  let count = 0
  for (const item of items) {
    if (!item.read) count += 1
  }
  return count
}

export function filterNotificationsByCategory(items: readonly NotificationViewItem[], category: NotificationCategory): NotificationViewItem[] {
  if (category === 'all') return [...items]
  return items.filter((item) => item.category === category)
}

/**
 * 诚实区分服务端确认已读（200/204）、写入端点待接入（404/405/501）与鉴权/服务异常。
 */
export function classifyMarkReadResponse(httpStatus: number, targetIds: readonly string[], body: unknown, fallbackNowIso: string): MarkReadServerOutcome {
  if (httpStatus === 200 || httpStatus === 204) {
    const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
    const candidateReadAt = typeof obj?.readAt === 'string' && isoTimestampSchema.safeParse(obj.readAt).success ? obj.readAt : fallbackNowIso
    const candidateIds = Array.isArray(obj?.ids) && obj.ids.every((entry): entry is string => typeof entry === 'string') ? obj.ids : targetIds
    return {
      status: 'confirmed',
      ids: candidateIds,
      readAt: candidateReadAt,
    }
  }
  if (httpStatus === 404 || httpStatus === 405 || httpStatus === 501) {
    return { status: 'unconnected' }
  }
  if (httpStatus === 401) {
    return { status: 'unauthenticated' }
  }
  if (httpStatus === 403) {
    return { status: 'forbidden' }
  }
  return { status: 'failed' }
}

/**
 * 根据标记已读响应对账本地列表与未读计数：
 * - 仅在服务端明确确认（confirmed）时将目标项置为已读并扣减未读数；
 * - 未接入或失败时原样返回，绝不伪造已读状态。
 */
export function reconcileMarkReadOutcome(
  items: readonly NotificationViewItem[],
  outcome: MarkReadServerOutcome,
  previousUnreadCount?: number | null,
): { items: NotificationViewItem[]; unreadCount: number; changed: boolean } {
  const snapshotUnread = countUnreadNotifications(items)
  const baselineUnread =
    typeof previousUnreadCount === 'number' && Number.isFinite(previousUnreadCount) && previousUnreadCount >= snapshotUnread
      ? Math.floor(previousUnreadCount)
      : snapshotUnread

  if (outcome.status !== 'confirmed') {
    return {
      items: [...items],
      unreadCount: baselineUnread,
      changed: false,
    }
  }

  const targetSet = new Set(outcome.ids.map((id) => id.toLowerCase()))
  let newlyMarked = 0
  const nextItems = items.map((item) => {
    if (!item.read && targetSet.has(item.id.toLowerCase())) {
      newlyMarked += 1
      return {
        ...item,
        read: true,
        readAt: outcome.readAt,
      }
    }
    return item
  })

  const nextSnapshotUnread = countUnreadNotifications(nextItems)
  const nextUnread = Math.max(nextSnapshotUnread, baselineUnread - newlyMarked)
  return {
    items: nextItems,
    unreadCount: nextUnread,
    changed: newlyMarked > 0,
  }
}
