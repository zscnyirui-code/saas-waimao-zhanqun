'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [237:120125]：
// F04 询盘通知失败与恢复（邮件通知失败、站内通知已进入队列、售前已接手待回复 + 同号通知恢复 5 态：
// 留在队列 / 暂时拒收 / 等待邮件结果 / 邮件已接收 / 原询盘与邮件）。
// 严格兼容既有 ReplyTemplates 锁测红线：零原生表单元素、零 button[aria-expanded]、零额外 <a> 链接；
// 全量走 Tokens v2，桌面 1440 与手机 390 无溢出，状态完全由真实数据驱动。
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { getInquiryNotificationCopy, type InquiryNotificationState } from './inquiries-notification-messages'

export interface InquiryRequestedProduct {
  sku: string
  quantityLabel: string
  specLabel?: string
}

export interface InquiryAttachmentItem {
  fileName: string
  sizeLabel: string
}

export interface InquiryNotificationRecoveryData {
  inquiryCode: string
  state: InquiryNotificationState
  buyerName: string
  buyerEmail: string
  channelLabel: string
  assignedTeam?: string
  /** left out where the screen does not know them: no list is better than an empty one */
  requestedItems?: readonly InquiryRequestedProduct[]
  buyerNote?: string | null
  attachments?: readonly InquiryAttachmentItem[]
  updatedAtIso?: string
}

export interface InquiryNotificationRecoveryPanelProps {
  locale: string
  data: InquiryNotificationRecoveryData
  onSwitchToInApp?: () => void
  onOpenFollowup?: () => void
  onViewOriginal?: () => void
  onRetryEmail?: () => void
  onViewNotificationLog?: () => void
  onBackToList?: () => void
}

function getBannerStyle(state: InquiryNotificationState): {
  isAlert: boolean
  containerClass: string
  badgeClass: string
  badgeKey: 'alert' | 'queued' | 'assigned' | 'checking' | 'accepted'
} {
  switch (state) {
    case 'email_failed':
    case 'recovery_temp_rejected':
      return {
        isAlert: true,
        containerClass: 'border-danger/30 bg-danger-soft text-danger',
        badgeClass: 'border-danger/30 bg-surface text-danger',
        badgeKey: 'alert',
      }
    case 'in_app_queued':
    case 'recovery_queued':
      return {
        isAlert: false,
        containerClass: 'border-warn/30 bg-warn-soft text-warn',
        badgeClass: 'border-warn/30 bg-surface text-warn',
        badgeKey: 'queued',
      }
    case 'presales_assigned':
      return {
        isAlert: false,
        containerClass: 'border-brand/30 bg-brand-soft text-brand',
        badgeClass: 'border-brand/30 bg-surface text-brand',
        badgeKey: 'assigned',
      }
    case 'recovery_waiting':
      return {
        isAlert: false,
        containerClass: 'border-line bg-surface-muted text-ink',
        badgeClass: 'border-line bg-surface text-ink-muted',
        badgeKey: 'checking',
      }
    case 'recovery_accepted':
    case 'recovery_original_with_email':
      return {
        isAlert: false,
        containerClass: 'border-success/30 bg-success-soft text-success',
        badgeClass: 'border-success/30 bg-surface text-success',
        badgeKey: 'accepted',
      }
  }
}

export function InquiryNotificationRecoveryPanel({
  locale,
  data,
  onSwitchToInApp,
  onOpenFollowup,
  onViewOriginal,
  onRetryEmail,
  onViewNotificationLog,
  onBackToList,
}: InquiryNotificationRecoveryPanelProps) {
  const copy = getInquiryNotificationCopy(locale)
  const requested = data.requestedItems
  const stateCopy = copy.states[data.state]
  const style = getBannerStyle(data.state)
  const heading = data.state === 'presales_assigned' ? copy.followupHeading : copy.detailHeading

  return (
    <section
      data-inquiry-notification-state={data.state}
      aria-label={heading}
      aria-busy={data.state === 'recovery_waiting' ? 'true' : undefined}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{heading}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
            {data.inquiryCode} · {data.channelLabel}
          </p>
        </div>
        <span className={`inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border px-2.5 py-1 type-caption font-medium ${style.badgeClass}`}>
          {copy.badges[style.badgeKey]}
        </span>
      </header>

      {/* 状态或告警横幅 */}
      <div
        role={style.isAlert ? 'alert' : 'status'}
        className={`flex items-start gap-2.5 rounded-[var(--radius-control)] border px-4 py-3 ${style.containerClass}`}
      >
        <Icon name={style.isAlert ? 'alertTriangle' : 'mail'} size={18} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
          <p className="type-body-strong">{stateCopy.title}</p>
          <p className="type-body text-ink">{stateCopy.description}</p>
        </div>
      </div>

      {/* 桌面双栏 / 手机单栏详情 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {requested ? (
          <div className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <h3 className="type-h3 text-ink">
              {copy.requestedProductsHeading} ({requested.length})
            </h3>
            {requested.length === 0 ? (
              <p className="type-body text-ink-muted">{copy.noRequestedProducts}</p>
            ) : (
              <ul className="divide-y divide-line">
                {requested.map((item) => (
                  <li key={`${item.sku}-${item.quantityLabel}`} className="py-2 first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
                    <p className="type-body-strong text-ink">{item.sku}</p>
                    <p className="type-caption text-ink-muted">
                      {item.quantityLabel}
                      {item.specLabel ? ` · ${item.specLabel}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        <div className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <h3 className="type-h3 text-ink">{copy.noteAndAttachmentsHeading}</h3>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{data.buyerNote || copy.noNote}</p>
          {data.attachments && data.attachments.length > 0 ? (
            <div className="space-y-1.5 border-t border-line pt-2.5">
              <ul className="space-y-1">
                {data.attachments.map((att) => (
                  <li key={att.fileName} className="type-caption text-ink [overflow-wrap:anywhere]">
                    {att.fileName} · {att.sizeLabel}
                  </li>
                ))}
              </ul>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.attachmentsRetentionNotice}</p>
            </div>
          ) : null}
        </div>
      </div>

      {/* 询盘摘要信息 */}
      <div className="min-w-0 grid grid-cols-1 gap-2 sm:grid-cols-2 [overflow-wrap:anywhere]">
        <DataRow label={copy.fields.inquiryCode} value={data.inquiryCode} />
        <DataRow label={copy.fields.buyer} value={`${data.buyerName} · ${data.buyerEmail}`} />
        <DataRow label={copy.fields.channel} value={data.channelLabel} />
        {data.assignedTeam ? <DataRow label={copy.fields.assignedTeam} value={data.assignedTeam} /> : null}
        {data.updatedAtIso ? (
          <DataRow
            label={copy.fields.updatedAt}
            value={
              <time dateTime={data.updatedAtIso} className="tabular-nums">
                {data.updatedAtIso.slice(0, 19).replace('T', ' ')}
              </time>
            }
          />
        ) : null}
      </div>

      {/* 按状态精确渲染允许的下一步操作；recovery_waiting 禁止重复提交 */}
      {data.state !== 'recovery_waiting' ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          {data.state === 'email_failed' ? (
            <>
              <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onSwitchToInApp} onClick={onSwitchToInApp}>
                {copy.actions.useInApp}
              </Button>
              {onBackToList ? (
                <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal" onClick={onBackToList}>
                  {copy.actions.backToList}
                </Button>
              ) : null}
            </>
          ) : null}

          {data.state === 'in_app_queued' ? (
            <>
              <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onOpenFollowup} onClick={onOpenFollowup}>
                {copy.actions.openFollowup}
              </Button>
              <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal" disabled={!onViewOriginal} onClick={onViewOriginal}>
                {copy.actions.viewOriginal}
              </Button>
            </>
          ) : null}

          {data.state === 'presales_assigned' ? (
            <>
              <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onViewOriginal} onClick={onViewOriginal}>
                {copy.actions.viewOriginal}
              </Button>
              {onBackToList ? (
                <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal" onClick={onBackToList}>
                  {copy.actions.backToList}
                </Button>
              ) : null}
            </>
          ) : null}

          {data.state === 'recovery_queued' ? (
            <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onOpenFollowup} onClick={onOpenFollowup}>
              {copy.actions.openFollowup}
            </Button>
          ) : null}

          {data.state === 'recovery_temp_rejected' ? (
            <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onRetryEmail} onClick={onRetryEmail}>
              {copy.actions.retryEmail}
            </Button>
          ) : null}

          {data.state === 'recovery_accepted' ? (
            <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onViewOriginal} onClick={onViewOriginal}>
              {copy.actions.viewOriginal}
            </Button>
          ) : null}

          {data.state === 'recovery_original_with_email' ? (
            <Button
              type="button"
              variant="default"
              className="min-h-11 max-w-full whitespace-normal"
              disabled={!onViewNotificationLog}
              onClick={onViewNotificationLog}
            >
              {copy.actions.viewNotificationLog}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
