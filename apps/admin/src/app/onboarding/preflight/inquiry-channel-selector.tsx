'use client'

import Link from 'next/link'
import { type FormEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import type enMessages from './messages.en.json'
import type { PanelPhase } from './preflight-done-model'

type PreflightCopy = typeof enMessages

export type ChannelConfirmState = 'idle' | 'saving' | 'confirmed' | 'unconfirmed'
export type EmailDeliveryMode = 'instant' | 'digest'

export interface InquiryChannelSelectorProps {
  readonly copy: PreflightCopy
  readonly phase: PanelPhase
  readonly confirmState: ChannelConfirmState
  readonly channelsUnsaved: boolean
  /** True when this installation can send mail; the notice below is then left out */
  readonly mailConfigured?: boolean
  readonly emailSelected: boolean
  readonly emailMode: EmailDeliveryMode
  readonly webPushSelected: boolean
  readonly activePushDeviceCount: number
  readonly remindMinutes: number
  readonly escalateMinutes: number
  readonly onToggleEmail: (next: boolean) => void
  readonly onChangeEmailMode: (mode: EmailDeliveryMode) => void
  readonly onToggleWebPush: (next: boolean) => void
  readonly onChangeRemindMinutes: (minutes: number) => void
  readonly onChangeEscalateMinutes: (minutes: number) => void
  readonly onConfirm: () => Promise<void> | void
  readonly onRetryLoad: () => void
}

const BASE_REMIND_OPTIONS = [5, 10, 15, 30, 60] as const
const BASE_ESCALATE_OPTIONS = [15, 30, 45, 60, 120, 240] as const

function buildSortedMinuteOptions(defaults: readonly number[], current: number): readonly number[] {
  const set = new Set<number>(defaults)
  if (Number.isInteger(current) && current > 0) set.add(current)
  return Array.from(set).sort((a, b) => a - b)
}

export function InquiryChannelSelector({
  copy,
  phase,
  confirmState,
  channelsUnsaved,
  mailConfigured = false,
  emailSelected,
  emailMode,
  webPushSelected,
  activePushDeviceCount,
  remindMinutes,
  escalateMinutes,
  onToggleEmail,
  onChangeEmailMode,
  onToggleWebPush,
  onChangeRemindMinutes,
  onChangeEscalateMinutes,
  onConfirm,
  onRetryLoad,
}: InquiryChannelSelectorProps) {
  const headingId = useId()
  const inAppId = useId()
  const emailId = useId()
  const instantId = useId()
  const digestId = useId()
  const pushId = useId()
  const remindSelectId = useId()
  const escalateSelectId = useId()

  const [orderInvalid, setOrderInvalid] = useState(false)

  const remindOptions = buildSortedMinuteOptions(BASE_REMIND_OPTIONS, remindMinutes)
  const escalateOptions = buildSortedMinuteOptions(BASE_ESCALATE_OPTIONS, escalateMinutes)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (remindMinutes >= escalateMinutes) {
      setOrderInvalid(true)
      return
    }
    setOrderInvalid(false)
    void onConfirm()
  }

  return (
    <section
      data-preflight-card="w9"
      data-channel-phase={phase}
      data-channel-confirm-state={confirmState}
      aria-labelledby={headingId}
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1.5">
        <p className="type-caption font-medium text-brand">{copy.channels.stepBadge}</p>
        <h2 id={headingId} className="type-h2 text-ink">
          {copy.channels.title}
        </h2>
        <p className="type-body text-ink-muted">{copy.channels.description}</p>
      </div>

      {phase === 'loading' ? (
        <div aria-busy="true" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
          <div className="flex items-center gap-2.5 text-xs text-ink-muted">
            <progress aria-label={copy.channels.loadingLabel} className="h-2 w-28 accent-brand" />
            <span>{copy.channels.loadingLabel}</span>
          </div>
          <div aria-hidden="true" className="h-16 w-full rounded bg-surface motion-safe:animate-pulse motion-reduce:animate-none" />
        </div>
      ) : null}

      {phase === 'error' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-danger">{copy.channels.loadErrorTitle}</p>
            <p className="text-sm text-ink-muted">{copy.channels.loadErrorBody}</p>
          </div>
          <Button type="button" variant="outline" data-channel-action="retry" onClick={onRetryLoad} className="ui-press-outline min-h-11">
            {copy.channels.retryLoad}
          </Button>
        </div>
      ) : null}

      {phase === 'ready' ? (
        <form aria-labelledby={headingId} method="POST" action="/api/notifications/inquiry-escalation" onSubmit={handleSubmit} className="space-y-5">
          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-ink">{copy.channels.fieldsetLegend}</legend>

            {/* 1. 站内收件箱（必选常驻基线） */}
            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <input
                    id={inAppId}
                    name="channel_in_app"
                    type="checkbox"
                    checked
                    disabled
                    data-channel-toggle="in_app"
                    className="mt-1 size-4 shrink-0 accent-brand"
                  />
                  <label htmlFor={inAppId} className="min-h-11 min-w-0 flex-1 space-y-1">
                    <span className="block text-sm font-semibold text-ink">{copy.channels.inAppTitle}</span>
                    <span className="block text-xs text-ink-muted">{copy.channels.inAppDescription}</span>
                  </label>
                </div>
                <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-1 text-xs font-medium text-ok">
                  {copy.channels.inAppLockedBadge}
                </span>
              </div>
            </div>

            {/* 2. 商务邮件通知（即时 / 摘要） */}
            <div className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-4">
              <div className="flex min-w-0 items-start gap-3">
                <input
                  id={emailId}
                  name="channel_email"
                  type="checkbox"
                  checked={emailSelected}
                  onChange={(e) => onToggleEmail(e.currentTarget.checked)}
                  data-channel-toggle="email"
                  className="mt-1 size-4 shrink-0 accent-brand"
                />
                <label htmlFor={emailId} className="min-h-11 min-w-0 flex-1 cursor-pointer space-y-1">
                  <span className="block text-sm font-semibold text-ink">{copy.channels.emailTitle}</span>
                  <span className="block text-xs text-ink-muted">{copy.channels.emailDescription}</span>
                </label>
              </div>

              <fieldset className="ml-7 space-y-2 border-t border-line pt-3">
                <legend className="text-xs font-medium text-ink-muted">{copy.channels.emailModeLegend}</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex items-center gap-2.5 rounded-[var(--radius-control)] border border-line px-3">
                    <input
                      id={instantId}
                      name="email_delivery_mode"
                      type="radio"
                      value="instant"
                      checked={emailMode === 'instant'}
                      disabled={!emailSelected}
                      onChange={() => onChangeEmailMode('instant')}
                      data-channel-email-mode="instant"
                      className="size-4 shrink-0 accent-brand"
                    />
                    <label htmlFor={instantId} className="flex min-h-11 flex-1 cursor-pointer items-center text-sm text-ink">
                      {copy.channels.emailModeInstant}
                    </label>
                  </div>

                  <div className="flex items-center gap-2.5 rounded-[var(--radius-control)] border border-line px-3">
                    <input
                      id={digestId}
                      name="email_delivery_mode"
                      type="radio"
                      value="digest"
                      checked={emailMode === 'digest'}
                      disabled={!emailSelected}
                      onChange={() => onChangeEmailMode('digest')}
                      data-channel-email-mode="digest"
                      className="size-4 shrink-0 accent-brand"
                    />
                    <label htmlFor={digestId} className="flex min-h-11 flex-1 cursor-pointer items-center text-sm text-ink">
                      {copy.channels.emailModeDigest}
                    </label>
                  </div>
                </div>
              </fieldset>
            </div>

            {/* 3. 移动与桌面浏览器推送（Web Push） */}
            <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-4">
              <div className="flex min-w-0 items-start gap-3">
                <input
                  id={pushId}
                  name="channel_web_push"
                  type="checkbox"
                  checked={webPushSelected}
                  onChange={(e) => onToggleWebPush(e.currentTarget.checked)}
                  data-channel-toggle="web_push"
                  className="mt-1 size-4 shrink-0 accent-brand"
                />
                <label htmlFor={pushId} className="min-h-11 min-w-0 flex-1 cursor-pointer space-y-1">
                  <span className="block text-sm font-semibold text-ink">{copy.channels.webPushTitle}</span>
                  <span className="block text-xs text-ink-muted">{copy.channels.webPushDescription}</span>
                </label>
              </div>
              <div className="ml-7 text-xs text-ink-muted">
                <span>
                  {copy.channels.activeDevicesCountLabel} <strong className="text-ink">{activePushDeviceCount}</strong>
                </span>
                {activePushDeviceCount === 0 ? <p className="mt-1 text-ink-muted">{copy.channels.noActivePushDeviceHint}</p> : null}
              </div>
            </div>
          </fieldset>

          {/* 外部邮件与推送网关沙箱/未接通诚实状态告知 */}
          {mailConfigured ? null : (
            <div
              data-channel-gateway-notice="sandbox-unconfigured"
              className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
            >
              <p className="text-sm font-semibold text-warn">{copy.channels.gatewayNoticeTitle}</p>
              <p className="text-xs leading-relaxed text-ink">{copy.channels.gatewayNoticeBody}</p>
            </div>
          )}

          {/* 未读提醒与主管升级阈值 */}
          <fieldset className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
            <legend className="px-1 text-sm font-semibold text-ink">{copy.channels.escalationLegend}</legend>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor={remindSelectId} className="block text-xs font-medium text-ink">
                  {copy.channels.remindLabel}
                </label>
                <select
                  id={remindSelectId}
                  name="remind_minutes"
                  data-escalation-select="remind"
                  value={remindMinutes}
                  onChange={(e) => {
                    setOrderInvalid(false)
                    onChangeRemindMinutes(Number(e.currentTarget.value))
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                >
                  {remindOptions.map((mins) => (
                    <option key={mins} value={mins}>
                      {mins} {copy.channels.minutesUnit}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={escalateSelectId} className="block text-xs font-medium text-ink">
                  {copy.channels.escalateLabel}
                </label>
                <select
                  id={escalateSelectId}
                  name="escalate_minutes"
                  data-escalation-select="escalate"
                  value={escalateMinutes}
                  onChange={(e) => {
                    setOrderInvalid(false)
                    onChangeEscalateMinutes(Number(e.currentTarget.value))
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                >
                  {escalateOptions.map((mins) => (
                    <option key={mins} value={mins}>
                      {mins} {copy.channels.minutesUnit}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </fieldset>

          {orderInvalid ? (
            <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
              {copy.channels.escalationOrderError}
            </div>
          ) : null}

          {confirmState === 'unconfirmed' ? (
            <div
              data-channel-confirm-error="save_failed"
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-sm text-danger"
            >
              {copy.channels.unconfirmedError}
            </div>
          ) : null}

          {channelsUnsaved ? (
            <div
              data-channel-preference-error=""
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-sm text-danger"
            >
              {copy.channels.channelsUnsavedError}
            </div>
          ) : null}

          {confirmState === 'confirmed' ? (
            <div
              data-channel-confirm-receipt="saved"
              role="status"
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3 text-sm text-ok"
            >
              {channelsUnsaved ? copy.channels.timersOnlyReceipt : copy.channels.confirmedReceipt}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <Button type="submit" variant="default" data-channel-action="confirm" disabled={confirmState === 'saving'} className="ui-press-primary min-h-11">
              {confirmState === 'saving' ? copy.channels.confirmingButton : copy.channels.confirmButton}
            </Button>

            <Link
              href="/settings/notifications"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.channels.openNotificationSettings}
            </Link>
          </div>
        </form>
      ) : null}
    </section>
  )
}
