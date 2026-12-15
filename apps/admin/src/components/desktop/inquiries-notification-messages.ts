// 纯文案与类型模块（无 'use client'，供 RSC 与客户端组件共用）。
// 对应 Figma 7mr9fvY1SlHWP3QUu2ndvK [237:120125] F04 询盘通知失败与同号恢复 8 态画框。
import en from '@/app/inquiries/messages/notification-recovery-en.json'
import zhCN from '@/app/inquiries/messages/notification-recovery-zh-CN.json'

export const INQUIRY_NOTIFICATION_STATES = [
  'email_failed',
  'in_app_queued',
  'presales_assigned',
  'recovery_queued',
  'recovery_temp_rejected',
  'recovery_waiting',
  'recovery_accepted',
  'recovery_original_with_email',
] as const

export type InquiryNotificationState = (typeof INQUIRY_NOTIFICATION_STATES)[number]
export type InquiryNotificationCopy = typeof zhCN

export function getInquiryNotificationCopy(locale: string): InquiryNotificationCopy {
  return locale === 'en' ? en : zhCN
}
