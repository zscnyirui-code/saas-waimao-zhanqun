// A6-07: R1 商户通知文案。事件编码仍由分发器传递，标题与摘要面向收件人。
import { type AdminLocale, DEFAULT_ADMIN_LOCALE } from '@platform/core'
import type { NotificationEventCode } from './notifications-and-crm-pro.ts'

const titles = {
  INQUIRY_NEW_RECEIVED: { 'zh-CN': '新询盘', en: 'New inquiry' },
  INQUIRY_SLA_OVERDUE: { 'zh-CN': '询盘仍待处理', en: 'Inquiry needs a response' },
  QUOTE_BUYER_VIEWED: { 'zh-CN': '买家已查看报价', en: 'Buyer viewed your quote' },
  PAYMENT_MILESTONE_SUCCEEDED: { 'zh-CN': '阶段款项已到账', en: 'Milestone payment received' },
  PAYMENT_DISPUTE_OPENED: { 'zh-CN': '收到付款争议', en: 'Payment dispute opened' },
  WALLET_BALANCE_LOW: { 'zh-CN': '钱包余额不足', en: 'Wallet balance is low' },
  WALLET_DEPLETED: { 'zh-CN': '钱包余额已用尽', en: 'Wallet balance depleted' },
  CERT_EXPIRING_SOON: { 'zh-CN': '证书即将到期', en: 'Certificate expires soon' },
  SITE_PUBLISH_COMPLETED: { 'zh-CN': '网站已发布', en: 'Site published' },
  SITE_SMOKE_ROLLBACK_ALERT: { 'zh-CN': '网站发布后已回滚', en: 'Site release rolled back' },
  DOMAIN_SSL_ISSUE: { 'zh-CN': '域名或证书异常', en: 'Domain or certificate issue' },
  SOCIAL_TOKEN_EXPIRED: { 'zh-CN': '社交账号授权已过期', en: 'Social account authorization expired' },
  SECURITY_NEW_DEVICE_LOGIN: { 'zh-CN': '检测到新设备登录', en: 'Sign-in from a new device' },
  SECURITY_OWNERSHIP_TRANSFER: { 'zh-CN': '账号所有权转让提醒', en: 'Account ownership transfer alert' },
} satisfies Record<NotificationEventCode, Record<'zh-CN' | 'en', string>>

// R1 只启用中文和英文；尚未启用的后台语言与无偏好走平台默认语言。
export function renderNotificationCopy(
  eventCode: NotificationEventCode,
  locale: AdminLocale = DEFAULT_ADMIN_LOCALE,
  details: { safeSubject: string } | { count: number },
) {
  const lang = locale === 'en' ? 'en' : 'zh-CN'
  const heading = titles[eventCode][lang]
  let title = heading
  if ('count' in details) {
    title = lang === 'en' ? `${heading} (${details.count} ${details.count === 1 ? 'notification' : 'notifications'})` : `${heading}（${details.count} 条通知）`
  } else if (details.safeSubject) {
    title = lang === 'en' ? `${heading}: ${details.safeSubject}` : `${heading}：${details.safeSubject}`
  }
  const summary = lang === 'en' ? `${title} — open the merchant console for details.` : `${title}。请到商户后台查看详情。`
  return { title, summary }
}
